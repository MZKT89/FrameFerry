import { invoke } from '@tauri-apps/api/core'
import { movieIndex } from '../adapters/movieIndex'
import { T } from '../core/time'

type Sample = { tick: number; offset: number; size: number; key: boolean }
type Point = { tick: number; group: number; sample: number }
type Index = {
  samples: Sample[]
  order: Point[]
  groups: number[]
  config: VideoDecoderConfig
  budget: number
  windowFrames: number
  linearPreview: boolean
}
type Video = { path: string; bytes: number; width: number; height: number; exportFPS?: number }

/** Check the entire presentation order before selecting WebCodecs for output.
 * The binary search still uses actual composition timestamps, not frame math. */
export function matchesCadence(order: readonly { tick: number }[], fps: number) {
  return (
    order.length > 0 &&
    Number.isFinite(fps) &&
    fps > 0 &&
    fps <= 240 &&
    order.every(({ tick }, i) => tick === Math.round((i * T) / fps))
  )
}
const limit = 16 * 1024 * 1024
function read(path: string, offset: number, length: number) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > limit
  )
    throw Error('视频索引范围无效')
  return invoke<ArrayBuffer>('video_chunk', { path, offset, length })
}
async function indexVideo({ path, bytes, width, height, exportFPS }: Video): Promise<Index> {
  if (typeof VideoDecoder !== 'function' || typeof VideoFrame !== 'function')
    throw Error('系统未开放视频解码接口')
  const { reader, movie, header } = await movieIndex(bytes, (offset, length) => read(path, offset, length))
  const track = movie.videoTracks[0]
  if (!track || !track.codec.startsWith('avc1') || track.nb_samples > 600000) throw Error('需使用通用解码器')
  const edits = reader.getTrackById(track.id).edts?.elst?.entries
  if (edits && (edits.length !== 1 || edits[0].media_rate_integer !== 1 || edits[0].media_time < 0))
    throw Error('视频含偏移剪辑列表')
  const initial = edits?.[0].media_time ?? 0
  const rows = reader.getTrackSamplesInfo(track.id)
  const box = (
    rows[0]?.description as unknown as { avcC?: { start: number; size: number; hdr_size: number } }
  )?.avcC
  if (!box || rows.length !== track.nb_samples) throw Error('缺少 AVC 样本描述')
  if (
    exportFPS != null &&
    (movie?.videoTracks.length !== 1 ||
      track.video?.width !== width ||
      track.video.height !== height ||
      rows.some(
        (r, i) =>
          r.description_index !== rows[0].description_index ||
          (i > 0 && r.offset < rows[i - 1].offset + rows[i - 1].size) ||
          r.size < 1 ||
          r.offset + r.size > bytes,
      ))
  )
    throw Error('视频样本排列需要通用解码器')
  if (box.start + box.size > header.byteLength || box.size <= box.hdr_size) throw Error('视频配置不完整')
  const description = header.slice(box.start + box.hdr_size, box.start + box.size)
  const config: VideoDecoderConfig = {
    codec: track.codec,
    codedWidth: width,
    codedHeight: height,
    description,
  }
  if (!(await VideoDecoder.isConfigSupported(config)).supported) throw Error('设备未支持此编码')
  const samples: Sample[] = [],
    groups: number[] = [],
    order: Point[] = []
  let longest = 0
  for (const [i, r] of rows.entries()) {
    if (r.is_sync) groups.push(i)
    if (!groups.length) throw Error('找不到起始关键帧')
    const tick = Math.round(((r.cts - initial) * T) / track.timescale)
    samples.push({ tick, offset: r.offset, size: r.size, key: r.is_sync })
    longest = Math.max(longest, i - groups[groups.length - 1] + 1)
    order.push({ tick, group: groups.length - 1, sample: i })
  }
  // Use a sliding window when two full GOPs would exceed the per-input budget.
  const bytesPerGroup = longest * width * height * 1.5
  if (longest > 900) throw Error('关键帧间隔超过实时解码窗口')
  const budget =
    bytesPerGroup > 36 * 1024 * 1024 || longest > 100
      ? 0
      : Math.min(4, Math.floor((72 * 1024 * 1024) / bytesPerGroup))
  order.sort((a, b) => a.tick - b.tick)
  if (exportFPS != null && !matchesCadence(order, exportFPS)) throw Error('视频时间戳需要逐帧核对')
  const linearPreview = exportFPS == null && order.every((p, i) => p.sample === i)
  const windowFrames = decodeWindow(width, height, linearPreview)
  return { samples, groups, order, config, budget, windowFrames, linearPreview }
}

// A linear preview has no reordered frames to hold for presentation. Bound
// its initial burst and the live surface set, while keeping the full input
// window for B frames, reverse fallbacks and offline work.
export function decodeWindow(width: number, height: number, linearPreview: boolean) {
  const bytes = (linearPreview ? 24 : 48) * 1024 * 1024
  return Math.min(20, Math.max(5, Math.floor(bytes / (width * height * 1.5))))
}

function atTick({ order }: Index, tick: number) {
  let lo = 0,
    hi = order.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (order[mid].tick <= tick) lo = mid + 1
    else hi = mid
  }
  return order[Math.max(0, lo - 1)]
}

function stamp(tick: number) {
  return Math.round((tick * 1e6) / T)
}

/** Long GOPs cannot be held as a decoded block. A running decoder only
 * keeps a short presentation window ahead of the requested sample. */
class PlaybackWindow {
  private decoder: VideoDecoder
  private cursor: number
  private stop = 0
  private keep = 0
  private capacity: number
  private frames = new Map<number, VideoFrame>()
  private feeding = false
  private finished = false
  private closed = false
  private failure?: unknown
  private listeners = new Set<() => void>()
  constructor(
    private file: Video,
    private index: Index,
    point: Point,
  ) {
    this.cursor = index.groups[point.group]
    this.capacity = index.windowFrames
    this.decoder = new VideoDecoder({
      output: (frame) => {
        if (this.closed || frame.timestamp < this.keep) {
          frame.close()
          return
        }
        this.frames.get(frame.timestamp)?.close()
        this.frames.set(frame.timestamp, frame)
        this.wake()
      },
      error: (e) => {
        this.failure = e
        this.wake()
      },
    })
    this.decoder.configure(index.config)
  }
  usable(point: Point) {
    const time = stamp(point.tick)
    return !this.closed && time >= this.keep && point.sample <= this.cursor + this.capacity * 2
  }
  private wake() {
    for (const notify of [...this.listeners]) notify()
  }
  private async feed() {
    if (this.feeding || this.closed || this.failure || this.finished) return
    this.feeding = true
    const { samples } = this.index
    try {
      while (!this.closed && this.cursor < this.stop) {
        const begin = this.cursor
        let end = Math.min(this.stop, begin + 24)
        const offset = samples[begin].offset
        const length = () => samples[end - 1].offset + samples[end - 1].size - offset
        while (end > begin + 1 && length() > limit) end--
        const buffer = await read(this.file.path, offset, length())
        if (this.closed) return
        for (let i = begin; i < end; i++) {
          const s = samples[i]
          this.decoder.decode(
            new EncodedVideoChunk({
              type: s.key ? 'key' : 'delta',
              timestamp: stamp(s.tick),
              data: new Uint8Array(buffer, s.offset - offset, s.size),
            }),
          )
        }
        this.cursor = end
      }
      if (!this.closed && this.cursor >= samples.length) {
        await this.decoder.flush()
        this.finished = true
        this.wake()
      }
    } catch (err) {
      if (!this.closed) {
        this.failure = err
        this.wake()
      }
    } finally {
      this.feeding = false
    }
  }
  private extend(to: number) {
    this.stop = Math.min(this.index.samples.length, Math.max(to, this.stop))
    void this.feed()
  }
  private waitFor(time: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      let attempts = 0
      const notify = () => {
        if (
          this.frames.has(time) ||
          this.failure ||
          this.finished ||
          signal.aborted ||
          this.closed ||
          time < this.keep ||
          attempts >= 45
        ) {
          this.listeners.delete(notify)
          clearInterval(timer)
          signal.removeEventListener('abort', notify)
          if (signal.aborted || this.closed || time < this.keep)
            reject(new DOMException('已停止播放', 'AbortError'))
          else if (this.frames.has(time)) resolve()
          else reject(this.failure ?? Error('视频解码未返回目标帧'))
        }
      }
      // Reordered B frames can require additional compressed input. Never
      // submit the entire movie when the decoder stops responding.
      const timer = window.setInterval(() => {
        attempts++
        if (attempts <= 3 && !this.feeding && !this.finished) this.extend(this.cursor + 4)
        notify()
      }, 80)
      this.listeners.add(notify)
      signal.addEventListener('abort', notify, { once: true })
      notify()
    })
  }
  prime(point: Point) {
    this.keep = stamp(point.tick)
    // Keep just the first three surfaces on standby. Discard preroll.
    this.extend(point.sample + 3)
  }
  ready(point: Point) {
    return !this.failure && !this.closed && this.frames.has(stamp(point.tick))
  }
  async get(point: Point, signal: AbortSignal) {
    const time = stamp(point.tick)
    this.keep = time
    for (const [key, frame] of this.frames)
      if (key < time) {
        frame.close()
        this.frames.delete(key)
      }
    if (this.stop - point.sample < this.capacity * 0.6 || !this.frames.has(time)) {
      this.extend(point.sample + this.capacity + 1)
    }
    if (!this.frames.has(time)) await this.waitFor(time, signal)
    signal.throwIfAborted()
    const frame = this.frames.get(time)
    if (!frame) throw Error('原片已切换到其他帧')
    return frame.clone()
  }
  close() {
    this.closed = true
    if (this.decoder.state !== 'closed') this.decoder.close()
    for (const frame of this.frames.values()) frame.close()
    this.frames.clear()
    this.wake()
  }
}

type Group = { frames: Map<number, VideoFrame>; ready: Promise<void>; discarded: boolean }
function drop(group: Group) {
  group.discarded = true
  for (const frame of group.frames.values()) frame.close()
  group.frames.clear()
}
/** Decode closed GOPs in bounded batches. Compressed data crosses IPC once per
 * batch. During playback the following GOP is decoded ahead of the clock. */
export class AvcReader {
  private index: Promise<Index>
  private parsed?: Index
  private standby?: { id: string; target: Point; reader: PlaybackWindow }
  private cache = new Map<number, Group>()
  private windows = new Map<string, PlaybackWindow>()
  private disposed = false
  constructor(private file: Video) {
    this.index = indexVideo(file)
  }
  private async decode(batch: Group, data: Index, g: number) {
    const begin = data.groups[g],
      end = data.groups[g + 1] ?? data.samples.length
    const first = data.samples[begin],
      last = data.samples[end - 1]
    const buffer = await read(this.file.path, first.offset, last.offset + last.size - first.offset)
    if (this.disposed || batch.discarded) return
    let failure: DOMException | undefined
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (batch.discarded || this.disposed) {
          frame.close()
          return
        }
        batch.frames.get(frame.timestamp)?.close()
        batch.frames.set(frame.timestamp, frame)
      },
      error: (e) => {
        failure = e
      },
    })
    let alarm = 0
    try {
      decoder.configure(data.config)
      for (let i = begin; i < end; i++) {
        const s = data.samples[i]
        decoder.decode(
          new EncodedVideoChunk({
            type: s.key ? 'key' : 'delta',
            timestamp: Math.round((s.tick * 1e6) / T),
            data: new Uint8Array(buffer, s.offset - first.offset, s.size),
          }),
        )
      }
      await Promise.race([
        decoder.flush(),
        new Promise<never>((_, reject) => {
          alarm = window.setTimeout(() => reject(Error('视频解码器未响应')), 2500)
        }),
      ])
      if (failure) throw failure
      if (!batch.discarded && batch.frames.size !== end - begin) throw Error('解码帧数不完整')
    } finally {
      clearTimeout(alarm)
      if (decoder.state !== 'closed') decoder.close()
    }
  }
  private getGroup(data: Index, g: number) {
    let batch = this.cache.get(g)
    if (batch) this.cache.delete(g)
    else {
      const group: Group = { frames: new Map(), ready: Promise.resolve(), discarded: false }
      group.ready = this.decode(group, data, g).catch((err) => {
        drop(group)
        if (this.cache.get(g) === group) this.cache.delete(g)
        throw err
      })
      batch = group
    }
    this.cache.set(g, batch)
    while (this.cache.size > data.budget) {
      const [key, old] = this.cache.entries().next().value!
      this.cache.delete(key)
      drop(old)
    }
    return batch
  }
  // Same-source jump cuts retain the current decoder until the last
  // outgoing frame. A speculative read never changes its position.
  primeCut(id: string, tick: number) {
    const data = this.parsed
    const active = this.windows.get(id)
    if (!active || !data?.linearPreview || data.budget || this.disposed) return false
    const target = atTick(data, tick)
    if (active.usable(target) || target.sample - data.groups[target.group] > 60) return false
    this.cancelCut()
    try {
      const reader = new PlaybackWindow(this.file, data, target)
      this.standby = { id, target, reader }
      reader.prime(target)
      return true
    } catch {
      this.cancelCut()
      return false
    }
  }
  cancelCut() {
    this.standby?.reader.close()
    this.standby = undefined
  }
  releaseInactive(active: Set<string>) {
    if (this.standby && !active.has(this.standby.id)) this.cancelCut()
    for (const [id, w] of this.windows)
      if (!active.has(id)) {
        w.close()
        this.windows.delete(id)
      }
  }
  async frame(tick: number, playing: boolean, backward: boolean, signal: AbortSignal, id: string) {
    const data = await this.index
    signal.throwIfAborted()
    if (this.disposed) throw new DOMException('已关闭', 'AbortError')
    this.parsed = data
    const position = atTick(data, tick)
    if (!data.budget) {
      if (backward) throw Error('倒放使用逐帧解码')
      let reader = this.windows.get(id)
      if (!reader?.usable(position)) {
        reader?.close()
        const cut = this.standby
        if (playing && cut?.id === id && cut.target === position && cut.reader.ready(position)) {
          reader = cut.reader
          this.standby = undefined
        } else {
          if (cut?.id === id) this.cancelCut()
          reader = new PlaybackWindow(this.file, data, position)
        }
        this.windows.set(id, reader)
      }
      return reader.get(position, signal)
    }
    const g = position.group
    const batch = this.getGroup(data, g)
    await batch.ready
    signal.throwIfAborted()
    const item = batch.frames.get(Math.round((position.tick * 1e6) / T))
    if (!item) throw Error('解码帧已过期')
    const next = g + (backward ? -1 : 1)
    if (playing && data.budget > 1 && next >= 0 && next < data.groups.length && !this.cache.has(next)) {
      void this.getGroup(data, next).ready.catch(() => {})
    }
    // A later request can evict the cached group while a second layer is reading.
    return item.clone()
  }
  close() {
    this.disposed = true
    this.releaseInactive(new Set())
    for (const item of this.cache.values()) drop(item)
    this.cache.clear()
  }
}
