import { type Asset, type Project, lengthOf } from '../core/project'
import { type Tick, ticks, seconds, clamp, down, frame, last, nearest } from '../core/time'
import { reason } from '../adapters/media'
import { Compositor, type DrawLayer } from '../render/compositor'
import { evaluate } from '../render/evaluate'
import { MediaPool } from './pool'
import { Sound } from './audio'

export interface PlaybackState {
  time: Tick
  playing: boolean
  rendered: Tick
  waiting: boolean
  error?: string
}
export class Transport {
  private view?: Compositor
  private pool = new MediaPool(true)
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
  quality = 1080
  async refreshPreview(quality: number) {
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
  get diagnostics() {
    return { ...this.pool.diagnostics }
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
  constructor(project: Project) {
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
  async render(time: Tick, playing = false) {
    if (!this.view) return
    this.pending?.abort()
    const request = (this.pending = new AbortController())
    const signal = request.signal
    const picture = this.source?.width ? this.source : this.project.sequence
    const scale = Math.min(1, this.quality / Math.min(picture.width, picture.height))
    const width = Math.round(picture.width * scale),
      height = Math.round(picture.height * scale)
    const visible = evaluate(this.project, time, this.source).filter((l) => l.visible)
    this.pool.quality = this.quality
    this.pool.pause(new Set(visible.map((l) => l.id)))
    this.busy = true
    const timeout = setTimeout(() => {
      if (!signal.aborted) this.patch({ waiting: true })
    }, 140)
    const borrowed: VideoFrame[] = []
    try {
      const settled = await Promise.allSettled(
        visible.map(async (layer) => {
          const image = await this.pool.get(layer, playing, signal)
          if (typeof VideoFrame === 'function' && image instanceof VideoFrame) borrowed.push(image)
          return { layer, image }
        }),
      )
      const frames = settled.map((result) => {
        if (result.status === 'rejected') throw result.reason
        return result.value
      })
      if (signal.aborted || !this.view) return
      this.view.draw(frames.filter((item) => item.image) as DrawLayer[], width, height, this.picker)
      this.patch({ time, rendered: time, waiting: false, error: undefined })
    } catch (e) {
      if (signal.aborted) return
      this.view?.draw([], width, height)
      this.patch({ time, error: reason(e), waiting: false })
    } finally {
      borrowed.forEach((v) => v.close())
      clearTimeout(timeout)
      if (!signal.aborted) this.busy = false
    }
  }
  pause(exact = true) {
    const was = this.playing
    this.epoch++
    cancelAnimationFrame(this.animation)
    clearTimeout(this.wake)
    this.pool.pause()
    this.sound.stop()
    if (was) {
      this.pending?.abort()
      this.busy = false
      this.patch({ playing: false, waiting: false })
      if (exact) void this.render(this.time)
    }
  }
  seek(value: Tick) {
    this.pause(false)
    const time = clamp(nearest(value, this.step), 0, last(this.length, this.step))
    this.patch({ time, error: undefined })
    return this.render(time)
  }
  stepBy(delta: number) {
    return this.seek(this.time + delta * this.step)
  }
  toggle = () => {
    if (this.playing) this.pause()
    else void this.play()
  }
  async play() {
    if (!this.length || this.playing) return
    const step = this.step
    const duration = this.length
    const from = this.time >= last(duration, step) ? 0 : this.time
    const epoch = ++this.epoch
    this.patch({ playing: true, time: from, error: undefined })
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
      )
      if (epoch !== this.epoch) return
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
        const at = from + Math.max(0, ticks(clock - origin))
        if (at >= duration) {
          void this.seek(last(duration, step))
          return
        }
        const time = down(at, step)
        if (!this.busy && this.time !== time) void this.render(time, true)
        // WKWebView may throttle or suspend display callbacks when the window
        // loses focus. Whichever wakes first checks the same audio clock.
        const due = (origin + seconds(time + step - from) - clock) * 1000
        this.wake = window.setTimeout(loop, Math.max(4, Math.ceil(due)))
        this.animation = requestAnimationFrame(loop)
      }
      loop()
    } catch (e) {
      if (epoch === this.epoch) {
        this.pause(false)
        this.patch({ error: '播放失败 · ' + reason(e) })
      }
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
