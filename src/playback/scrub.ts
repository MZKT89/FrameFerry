import type { Tick } from '../core/time'

// Pointer traffic can outpace even a cached seek. Paint the latest cursor once
// per refresh and keep one in-flight decode plus just the newest requested time.
// The owner closes this queue before starting an exact seek on release.
export class ScrubQueue {
  private current?: Tick
  private published?: Tick
  private queued?: Tick
  private busy = false
  private frame?: number
  private timer?: number
  private closed = false
  constructor(
    private cursor: (time: Tick) => void,
    private draw: (time: Tick) => Promise<void>,
  ) {}
  move(time: Tick) {
    if (this.closed || this.current === time) return
    this.current = time
    if (this.published == null) this.publish(time)
    if (this.frame == null) {
      this.frame = requestAnimationFrame(this.flush)
      this.timer = window.setTimeout(this.flush, 24)
    }
  }
  private publish(time: Tick) {
    this.published = time
    this.cursor(time)
  }
  private cancelWake() {
    if (this.frame != null) cancelAnimationFrame(this.frame)
    if (this.timer != null) clearTimeout(this.timer)
    this.frame = this.timer = undefined
  }
  private flush = () => {
    this.cancelWake()
    if (this.closed || this.current == null) return
    if (this.published !== this.current) this.publish(this.current)
    this.queued = this.current
    this.pump()
  }
  private pump() {
    if (this.closed || this.busy || this.queued == null) return
    const time = this.queued
    this.queued = undefined
    if (time !== this.current) return
    this.busy = true
    void this.draw(time).finally(() => {
      this.busy = false
      this.pump()
    })
  }
  close() {
    this.closed = true
    this.cancelWake()
    this.queued = undefined
  }
}
