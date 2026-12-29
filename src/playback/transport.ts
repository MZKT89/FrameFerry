import { type Asset, type Project, lengthOf } from '../core/project'
import { type Tick, clamp, frame, last, nearest, ticks } from '../core/time'
import { desktop, reason } from '../adapters/media'
import { PlaneBuffers, type YuvImage } from '../render/yuv'
import { jumpCut, jumpFrames, playbackStreams } from './streams'
import { deferAnalysis, limitAnalysis } from '../adapters/analysis'
import { Compositor, type DrawLayer } from '../render/compositor'
import { evaluate } from '../render/evaluate'
import { MediaPool } from './pool'
import { videoBeat, CatchUp } from './clock'
import { PreviewResolution, type Quality } from './quality'
import { ScrubQueue } from './scrub'
import { Sound, type Audition } from './audio'

export interface PlaybackState {
  time: Tick
  playing: boolean
  audition?: boolean
  scrubbing?: boolean
  rendered: Tick
  preview?: { edge: number; source: 'original' | 'mixed' | 'proxy' | 'none' }
  waiting: boolean
  error?: string
}
export class Transport {
  private view?: Compositor
  private planes = new PlaneBuffers()
  private pool = new MediaPool(true, this.planes)
  readonly sound = new Sound()
  private listeners = new Set<() => void>()
  private state: PlaybackState = { time: 0, rendered: -1, playing: false, waiting: false }
  private pending?: AbortController
  private epoch = 0
  private animation = 0
  private wake = 0
  private busy = false
  private project: Project
  private source?: Asset
  private position = 0
  private picker?: { clip: string; effect: string }
  setPicker(picker?: { clip: string; effect: string }) {
    if (this.picker === picker) return
    this.picker = picker
    if (!this.playing) void this.render(this.time)
  }
  sampleColor(u: number, v: number) {
    if (this.busy || !this.view) throw Error('请等待画面准备就绪')
    const { canvas, gl } = this.view
    const pixel = new Uint8Array(4)
    const x = clamp(Math.floor(u * canvas.width), 0, canvas.width - 1)
    const y = clamp(canvas.height - 1 - Math.floor(v * canvas.height), 0, canvas.height - 1)
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
    return '#' + Array.from(pixel.slice(0, 3), (v) => v.toString(16).padStart(2, '0')).join('')
  }
  private resolution = new PreviewResolution()
  private beginResolution(from: Tick) {
    if (this.quality !== 'auto') return
    const picture = this.source?.width ? this.source : this.project.sequence
    this.resolution.start(Math.min(picture.width, picture.height), from)
  }
  // Swap inputs at the next video tick. Keep the audio graph, clock,
  // playhead, and current gesture intact. Size-only changes keep decoders.
  applyPreview(quality: Quality, sourceChanged: boolean) {
    this.quality = quality
    this.beginResolution(this.time)
    this.pending?.abort()
    clearTimeout(this.prepareTimer)
    this.busy = false
    if (sourceChanged) this.pool.close()
    if (!this.playing && !this.scrubbing) void this.render(this.time)
  }
  async refreshPreview(quality: Quality) {
    this.pause(false)
    this.pending?.abort()
    this.pool.close()
    this.quality = quality
    await this.render(this.time)
  }
  private get fps() {
    return this.project.sequence.fps[0]
  }
  get step() {
    return frame(this.fps)
  }
  get length() {
    return this.source?.duration ?? lengthOf(this.project)
  }
  get time() {
    return this.state.time
  }
  get playing() {
    return this.state.playing
  }
  snapshot = () => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private scrubbing?: ScrubQueue
  private prepareTimer = 0
  private resumeAnalysis?: () => void
  constructor(
    project: Project,
    private canPrepare?: () => boolean,
    public quality: Quality = 1080,
  ) {
    this.project = project
  }
  private patch(delta: Partial<PlaybackState>) {
    this.state = { ...this.state, ...delta }
    this.listeners.forEach((fn) => fn())
  }
  attach(canvas: HTMLCanvasElement) {
    try {
      this.view = new Compositor(canvas)
      void this.render(this.time)
    } catch (e) {
      this.patch({ error: reason(e) })
    }
    return () => {
      this.pause(false)
      this.pending?.abort()
      this.busy = false
      this.pool.close()
      this.view?.close()
      this.view = undefined
    }
  }
  sync(project: Project, source?: Asset, seek?: Tick) {
    if (!this.source && source) this.position = this.time
    const target =
      seek ??
      (source ? (source.id === this.source?.id ? this.time : 0) : this.source ? this.position : this.time)
    this.project = project
    this.source = source
    return this.seek(target)
  }
  async render(time: Tick, playing = false, expired?: () => boolean) {
    const scrubbing = !!this.scrubbing
    if (!this.view) return
    clearTimeout(this.prepareTimer)
    this.pending?.abort()
    const request = (this.pending = new AbortController())
    const signal = request.signal
    const picture = this.source?.width ? this.source : this.project.sequence
    const edge = this.quality === 'auto' ? (playing ? this.resolution.edge : 1080) : this.quality
    const originalOnly = this.quality === 'auto' && !playing && !scrubbing
    const scale = Math.min(1, edge / Math.min(picture.width, picture.height))
    const width = Math.round(picture.width * scale),
      height = Math.round(picture.height * scale)
    const visible = evaluate(this.project, time, this.source).filter((l) => l.visible)
    this.pool.quality = edge
    const streams = desktop ? playbackStreams(visible) : visible
    this.pool.pause(new Set(streams.map((l) => l.id)))
    this.busy = true
    const timeout = setTimeout(() => {
      if (!signal.aborted) this.patch({ waiting: true })
    }, 140)
    const borrowed: VideoFrame[] = []
    const yuv: YuvImage[] = []
    try {
      const settled = await Promise.allSettled(
        visible.map(async (layer, i) => {
          const image = await this.pool.get(streams[i], playing, signal, scrubbing, originalOnly)
          if (image && 'planes' in image) yuv.push(image)
          if (typeof VideoFrame === 'function' && image instanceof VideoFrame) borrowed.push(image)
          return { layer, image }
        }),
      )
      const frames = settled.map((result) => {
        if (result.status === 'rejected') throw result.reason
        return result.value
      })
      if (signal.aborted || !this.view) return
      if (expired?.()) return
      const layers = frames.filter((item) => item.image) as DrawLayer[]
      this.view.draw(layers, width, height, this.picker)
      // Give a cold exact seek both decoders until it has reached the canvas.
      // A following seek or immediate playback cancels this speculative work.
      if (desktop && !playing && !scrubbing && this.canPrepare && streams.length) {
        this.prepareTimer = window.setTimeout(() => {
          if (signal.aborted || !this.view || this.playing || this.time !== time || !this.canPrepare?.())
            return
          this.pool.prepare(streams)
          this.sound.prepare(this.project, time, this.source)
          this.prepareTimer = window.setTimeout(() => {
            if (!signal.aborted && !this.playing) this.pool.pause()
          }, 3500)
        }, 55)
      }
      if (playing && desktop && this.playing && time + this.step < this.length) {
        const forecast = (at: Tick) =>
          playbackStreams(evaluate(this.project, at, this.source).filter((l) => l.visible))
        const later = time + 2 * this.step
        this.pool.prepare(forecast(time + this.step), true, later < this.length ? forecast(later) : [])
        const ahead = time + jumpFrames * this.step
        this.pool.anticipate(
          time,
          ahead,
          ahead < this.length ? jumpCut(streams, ahead, this.step, forecast) : undefined,
        )
      }
      let proxies = 0,
        videos = 0
      for (const item of layers)
        if (item.layer.asset.kind === 'video') {
          videos++
          if (this.pool.isProxy(item.image)) proxies++
        }
      const source = !videos ? 'none' : !proxies ? 'original' : proxies === videos ? 'proxy' : 'mixed'
      const actual = Math.min(width, height)
      const previous = this.state.preview
      const preview: PlaybackState['preview'] =
        previous?.edge === actual && previous.source === source ? previous : { edge: actual, source }
      this.patch({
        time: scrubbing ? this.time : time,
        rendered: time,
        preview,
        waiting: false,
        error: undefined,
      })
    } catch (e) {
      if (signal.aborted || scrubbing) return
      clearTimeout(this.prepareTimer)
      this.view?.draw([], width, height)
      this.patch({ time, preview: undefined, error: reason(e), waiting: false })
    } finally {
      borrowed.forEach((v) => v.close())
      for (const image of yuv) this.planes.recycle(image)
      clearTimeout(timeout)
      if (!signal.aborted) this.busy = false
    }
  }
  // A gesture owns one queue. A new gesture, edit, play or seek revokes the
  // old closures as well as any still-pending image.
  beginScrub(sequence?: Project) {
    this.pause(false)
    if (desktop) this.resumeAnalysis = limitAnalysis()
    this.pending?.abort()
    this.busy = false
    if (sequence) {
      this.source = undefined
      this.project = sequence
    }
    const session = (this.scrubbing = new ScrubQueue(
      (time) => this.patch({ time, waiting: false, scrubbing: true, error: undefined }),
      (time) => this.render(time),
    ))
    return {
      move: (target: Tick) => {
        if (this.scrubbing === session) session.move(this.bounded(target))
      },
      finish: (target: Tick) => {
        if (this.scrubbing === session) void this.seek(target)
      },
    }
  }
  private bounded(value: Tick) {
    return clamp(nearest(value, this.step), 0, last(this.length, this.step))
  }
  pause(exact = true) {
    clearTimeout(this.prepareTimer)
    const was = this.playing || !!this.scrubbing
    this.scrubbing?.close()
    this.scrubbing = undefined
    this.epoch++
    cancelAnimationFrame(this.animation)
    clearTimeout(this.wake)
    this.pool.pause()
    this.sound.stop()
    this.resumeAnalysis?.()
    this.resumeAnalysis = undefined
    if (was) {
      this.pending?.abort()
      this.busy = false
      this.patch({ playing: false, audition: false, scrubbing: false, waiting: false })
      if (exact) void this.render(this.time)
    }
  }
  seek(value: Tick) {
    const resume = desktop ? limitAnalysis() : undefined
    this.pause(false)
    const time = this.bounded(value)
    this.patch({ time, error: undefined })
    return this.render(time).finally(resume)
  }
  stepBy(delta: number) {
    return this.seek(this.time + delta * this.step)
  }
  toggle = () => {
    if (this.playing) this.pause()
    else void this.play()
  }
  async play(audition?: Audition) {
    if (this.scrubbing || audition) this.pause(false)
    if (!this.length || this.playing) return
    const step = this.step
    const duration = audition?.end ?? this.length
    const from = audition?.start ?? (this.time >= last(duration, step) ? 0 : this.time)
    const epoch = ++this.epoch
    this.beginResolution(from)
    this.patch({ playing: true, audition: !!audition, time: from, error: undefined })
    const resume = deferAnalysis()
    try {
      const origin = await this.sound.start(
        this.project,
        from,
        this.source,
        this.render(from, true),
        (err) => {
          if (epoch === this.epoch) {
            this.pause(false)
            this.patch({ error: '声音读取失败 · ' + reason(err) })
          }
        },
        audition,
      )
      if (epoch !== this.epoch) return
      if (desktop) this.resumeAnalysis = limitAnalysis()
      const catchUp = new CatchUp(from, step)
      let lastClock = this.sound.time,
        advanced = performance.now()
      const loop = () => {
        if (epoch !== this.epoch) return
        cancelAnimationFrame(this.animation)
        clearTimeout(this.wake)
        const clock = this.sound.time
        if (lastClock !== clock) {
          lastClock = clock
          advanced = performance.now()
        } else if (performance.now() - advanced > 3500) {
          this.pause()
          this.patch({ error: '系统音频时钟已暂停，请检查输出设备后重新播放' })
          return
        }
        const beat = videoBeat(from, step, duration, clock - origin, desktop, this.time)
        if (!beat) {
          void this.seek(last(duration, step))
          return
        }
        if (!this.busy && this.time !== beat.time) {
          const expired = desktop ? () => catchUp.expired(beat.time, this.sound.time - origin) : undefined
          void this.render(beat.time, true, expired).then(() => {
            if (epoch !== this.epoch || this.busy) return
            if (this.quality === 'auto' && this.time === beat.time)
              this.resolution.record(beat.time, step, from + ticks(this.sound.time - origin) - beat.time)
            // If a wake landed during decode, promptly catch up instead of
            // waiting for yet another display interval.
            const due = videoBeat(from, step, duration, this.sound.time - origin, desktop, this.time)
            if (due?.time !== beat.time) loop()
          })
        }
        // WKWebView may throttle or suspend display callbacks when the window
        // loses focus. Whichever wakes first checks the same audio clock.
        this.wake = window.setTimeout(loop, beat.wait)
        this.animation = requestAnimationFrame(loop)
      }
      loop()
    } catch (e) {
      if (epoch === this.epoch) {
        this.pause(false)
        this.patch({ error: '播放失败 · ' + reason(e) })
      }
    } finally {
      resume()
    }
  }
  reset() {
    this.pause(false)
    this.pool.close()
    this.sound.reset()
    this.pending?.abort()
    this.position = 0
    this.source = undefined
  }
}
