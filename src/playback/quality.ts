import { T, type Tick } from '../core/time'

export const resolutions = [1080, 720, 540, 360] as const
export type Quality = number | 'auto'

// Make one decision per second of played media. Skip isolated jitter, drop
// rapidly under sustained pressure and only spend extra pixels after six
// clean seconds. Never change the saved preference or the project raster.
export class PreviewResolution {
  private levels: number[] = [1080]
  private index = 0
  private last = 0
  private elapsed = 0
  private missed = 0
  private late = 0
  private clean = 0
  start(edge: number, from: Tick) {
    this.levels = [...new Set(resolutions.map((r) => Math.min(r, edge)))]
    this.index = this.elapsed = this.missed = this.late = this.clean = 0
    this.last = from
  }
  get edge() {
    return this.levels[this.index]
  }
  record(time: Tick, step: Tick, lag: Tick) {
    if (time <= this.last) return
    const distance = time - this.last
    this.last = time
    this.elapsed += distance
    this.missed += Math.max(0, Math.round(distance / step) - 1)
    if (lag >= step) this.late++
    if (this.elapsed < T) return
    const windowFrames = this.elapsed / step
    if (this.missed + this.late >= Math.max(2, Math.ceil(windowFrames * 0.05))) {
      this.index = Math.min(this.index + 1, this.levels.length - 1)
      this.clean = 0
    } else if (this.missed || this.late) {
      this.clean = 0
    } else if (++this.clean >= 6) {
      this.index = Math.max(0, this.index - 1)
      this.clean = 0
    }
    this.elapsed = this.missed = this.late = 0
  }
}
