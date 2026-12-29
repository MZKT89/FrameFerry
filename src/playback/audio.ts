import { invoke } from '@tauri-apps/api/core'
import { gainAt } from '../core/animation'
import { audioRange } from '../core/source'
import { hasSound } from '../core/tracks'
import { desktop, resources } from '../adapters/media'
import { webAudio } from '../adapters/webAudio'
import type { Asset, Project, Clip } from '../core/project'
import { assetById, endOf } from '../core/project'
import { type Tick, seconds, ticks, T } from '../core/time'
import { processTempo } from './stretch'

interface Cue {
  clip?: Clip
  asset: Asset
  start: Tick
  end: Tick
}
export type Audition = Required<Cue>
interface Block extends Cue {
  from: Tick
  duration: Tick
}
interface Ready {
  buffer: AudioBuffer
  offset: number
  rate: number
}
function cues(p: Project, at: Tick, source?: Asset): Cue[] {
  if (source) return source.channels ? [{ asset: source, start: 0, end: source.duration }] : []
  const list: Cue[] = []
  const solo = p.tracks.some((t) => t.solo)
  for (const track of p.tracks) {
    if (track.mute || (solo && !track.solo)) continue
    for (const clip of track.clips) {
      if (!hasSound(track, clip) || endOf(clip) <= at) continue
      const asset = assetById(p, clip.assetId)
      if (!asset?.channels || !resources.get(asset.id)?.url) continue
      list.push({ asset, clip, start: clip.start, end: endOf(clip) })
    }
  }
  return list.sort((a, b) => a.start - b.start)
}
const chunk = T * 4
export class Sound {
  private context?: AudioContext
  private nodes = new Map<AudioBufferSourceNode, GainNode>()
  private buffers = new Map<string, Promise<AudioBuffer>>()
  private epoch = 0
  private timer = 0
  private master?: GainNode
  private meters?: AnalyserNode[]
  private samples = new Float32Array(2048)
  peaks() {
    if (!this.meters) return [0, 0]
    return this.meters.map((node) => {
      node.getFloatTimeDomainData(this.samples)
      let peak = 0
      for (let i = 0; i < this.samples.length; i++) peak = Math.max(peak, Math.abs(this.samples[i]))
      return peak
    })
  }
  get time() {
    return this.context?.currentTime ?? performance.now() / 1000
  }
  private cache(key: string, load: () => Promise<AudioBuffer>) {
    let value = this.buffers.get(key)
    if (value) this.buffers.delete(key)
    else {
      value = load()
      value.catch(() => {
        if (this.buffers.get(key) === value) this.buffers.delete(key)
      })
    }
    this.buffers.set(key, value)
    while (this.buffers.size > 16) this.buffers.delete(this.buffers.keys().next().value!)
    return value
  }
  private setup = false
  private device() {
    return (this.context ??= new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }))
  }
  /** Cold audio service startup can leave an otherwise running context at
   * time zero for hundreds of milliseconds. Prepare it when opening sound
   * after user activation, without routing or scheduling any audio. */
  prepareClock() {
    if (this.context || this.setup) return
    if (!desktop && !globalThis.navigator?.userActivation?.hasBeenActive) return
    this.setup = true
    try {
      void this.device()
        .suspend()
        .catch(() => {})
    } catch {
      // Opening media must still work with no available audio device.
      // A user-initiated play will retry and can report a device error.
    }
  }
  private preparing = 0
  /** Use the same source window and cache key as start(). No audio context is
   * started and no sound is scheduled by this speculative read. */
  prepare(p: Project, at: Tick, source?: Asset) {
    if (!desktop || this.preparing) return
    const first = cues(p, at, source)
      .filter((c) => c.start < at + T / 3)
      .slice(0, 2)
    for (const cue of first) {
      const from = Math.max(at, cue.start),
        duration = Math.min(cue.end - from, chunk)
      if (duration <= 0) continue
      this.preparing++
      void this.load({ ...cue, from, duration })
        .catch(() => {})
        .finally(() => {
          this.preparing--
        })
    }
  }
  private async load(block: Block): Promise<Ready> {
    const { asset: a, clip, from, duration } = block
    const ctx = this.context!,
      item = resources.get(a.id)
    if (!item?.url) throw Error('找不到素材 ' + a.name)
    const { sourceIn, tempo } = clip
      ? audioRange(clip, from - block.start, duration, a.duration)
      : { sourceIn: from, tempo: undefined }
    if (desktop) {
      const key = JSON.stringify([a.uri, a.fingerprint, a.modified, sourceIn, duration, tempo])
      const buffer = await this.cache(key, async () => {
        const bytes = await invoke<ArrayBuffer>('audio_window', {
          request: { path: a.uri, sourceIn, duration, tempo },
        })
        if (!bytes.byteLength || bytes.byteLength % 8) throw Error('未收到完整的立体声数据')
        const data = new Float32Array(bytes)
        const sound = ctx
          ? ctx.createBuffer(2, data.length / 2, 48000)
          : new AudioBuffer({ numberOfChannels: 2, length: data.length / 2, sampleRate: 48000 })
        const left = sound.getChannelData(0),
          right = sound.getChannelData(1)
        for (let i = 0; i < left.length; i++) {
          left[i] = data[i * 2]
          right[i] = data[i * 2 + 1]
        }
        return sound
      })
      return { buffer, offset: 0, rate: 1 }
    }
    const input = item.file
      ? await webAudio(item.file)
      : await this.cache(a.id + ':' + a.fingerprint, async () =>
          ctx.decodeAudioData(await fetch(item.url).then((r) => r.arrayBuffer())),
        )
    return processTempo(ctx, input, sourceIn, duration, tempo)
  }
  private schedule(block: Block, ready: Ready, origin: number, at: Tick) {
    const ctx = this.context!
    const planned = origin + seconds(block.from - at)
    const late = Math.max(0, this.time - planned)
    const offset = ready.offset + late * ready.rate
    const length = seconds(block.duration) - late
    if (offset >= ready.buffer.duration || length <= 0) return
    const node = ctx.createBufferSource()
    node.buffer = ready.buffer
    node.playbackRate.value = ready.rate
    const start = planned + late
    const v = ctx.createGain(),
      c = block.clip
    const mono = ready.buffer.numberOfChannels === 1 ? Math.SQRT1_2 : 1
    const local = block.from - block.start + ticks(late)
    if (c && (c.fadeIn || c.fadeOut || c.keys?.gain?.length)) {
      const steps = Math.max(1, Math.ceil(length * 200))
      const values = new Float32Array(steps + 1)
      for (let j = 0; j <= steps; j++) values[j] = gainAt(c, local + (length * T * j) / steps) * mono
      v.gain.setValueCurveAtTime(values, start, length)
    } else v.gain.value = mono * (c ? gainAt(c, local) : 1)
    node.connect(v)
    v.connect(this.master!)
    this.nodes.set(node, v)
    node.onended = () => this.release(node)
    try {
      node.start(start, offset)
      node.stop(start + length)
    } catch (error) {
      this.release(node)
      throw error
    }
  }
  private release(node: AudioBufferSourceNode) {
    const gain = this.nodes.get(node)
    if (!gain) return
    this.nodes.delete(node)
    // A scheduled source disconnected before its first render quantum may
    // never get an ended callback in WebKit. Release both sides immediately
    // and detach the PCM even when this source has not started yet.
    node.onended = null
    node.disconnect()
    gain.disconnect()
    node.buffer = null
  }
  async start(
    p: Project,
    at: Tick,
    source?: Asset,
    picture?: Promise<void>,
    error?: (reason: unknown) => void,
    audition?: Audition,
  ) {
    this.stop()
    const epoch = this.epoch
    // Limit the scheduled samples as well as the playhead. A late UI wake
    // cannot play audio past the end of a rough-cut audition.
    const inputs = audition ? [{ ...audition, start: audition.clip.start }] : cues(p, at, source)
    const queue = inputs.map((c) => ({ ...c, from: Math.max(at, c.start) }))
    const ctx = this.device()
    if (!this.master) {
      const bus = (this.master = ctx.createGain())
      bus.channelCount = 2
      bus.channelCountMode = 'explicit'
      bus.connect(ctx.destination)
      const splitter = ctx.createChannelSplitter(2)
      bus.connect(splitter)
      this.meters = [0, 1].map((side) => {
        const node = ctx.createAnalyser()
        node.fftSize = this.samples.length
        splitter.connect(node, side)
        return node
      })
    }
    const pending = new Set(queue)
    const fill = async (until: Tick) => {
      const parts: Block[] = []
      for (const cue of pending) {
        if (cue.start > until) break
        if (cue.from >= until) continue
        const duration = Math.min(cue.end - cue.from, chunk)
        if (duration > 0) parts.push({ ...cue, duration })
        cue.from += duration
        if (cue.from >= cue.end) pending.delete(cue)
      }
      const results: Array<[Block, Ready]> = []
      let cursor = 0
      const next = async () => {
        while (cursor < parts.length && epoch === this.epoch) {
          const block = parts[cursor++]
          results.push([block, await this.load(block)])
        }
      }
      await Promise.all(Array.from({ length: Math.min(parts.length, 3) }, next))
      return results
    }
    const loading = fill(at + T / 3),
      running = ctx.resume()
    const [initial] = await Promise.all([loading, running, picture])
    const origin = this.time + 0.055
    if (epoch !== this.epoch) return origin
    for (const [block, sound] of initial) this.schedule(block, sound, origin, at)
    const more = async () => {
      if (epoch !== this.epoch) return
      try {
        const ready = await fill(at + ticks(this.time - origin) + T * 2.5)
        if (epoch !== this.epoch) return
        for (const [block, sound] of ready) this.schedule(block, sound, origin, at)
        if (pending.size) this.timer = window.setTimeout(more, 150)
      } catch (e) {
        if (epoch === this.epoch) error?.(e)
      }
    }
    if (pending.size) void more()
    return origin
  }
  stop() {
    this.epoch++
    clearTimeout(this.timer)
    for (const node of this.nodes.keys()) {
      node.stop()
      this.release(node)
    }
  }
  reset() {
    this.stop()
    this.buffers.clear()
  }
}
