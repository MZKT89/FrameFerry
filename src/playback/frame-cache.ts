import type { RawFrame } from '../render/compositor'

// Keep exact, uncomposited frames so changing a transform never reuses the
// previous composite. Entries evicted here have no decoder resources to close.
export class FrameCache {
  private entries = new Map<string, { stamp: string; frame: RawFrame }>()
  private bytes = 0
  constructor(
    private readonly limit: number,
    private readonly capacity: number,
  ) {}
  get size() {
    return this.entries.size
  }
  get byteLength() {
    return this.bytes
  }
  get(key: string, stamp: string) {
    const hit = this.entries.get(key)
    if (!hit || hit.stamp !== stamp) return
    this.entries.delete(key)
    this.entries.set(key, hit)
    return hit.frame
  }
  private remove(key: string) {
    const old = this.entries.get(key)
    if (old) {
      this.entries.delete(key)
      this.bytes -= old.frame.pixels.buffer.byteLength
    }
  }
  set(key: string, stamp: string, frame: RawFrame) {
    this.remove(key)
    const size = frame.pixels.buffer.byteLength
    if (size > this.limit || this.capacity < 1) return
    while (this.entries.size >= this.capacity || this.bytes + size > this.limit) {
      this.remove(this.entries.keys().next().value!)
    }
    this.entries.set(key, { stamp, frame })
    this.bytes += size
  }
  clear() {
    this.entries.clear()
    this.bytes = 0
  }
}
