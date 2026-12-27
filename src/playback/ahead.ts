import type { Layer } from '../render/evaluate'
import type { YuvImage } from '../render/yuv'

interface Entry {
  layer: Layer
  proxy?: string
  cancel: AbortController
  result: Promise<YuvImage | undefined>
}
function matches(entry: Entry, layer: Layer) {
  return entry.layer.asset === layer.asset && entry.layer.sourceTime === layer.sourceTime
}

// Keep two output ticks for each of at most two HD streams. Never advance a
// decoder's sliding window until its previous read has produced a private copy.
export class NextFrames {
  private entries = new Map<string, Entry[]>()
  private busy = 0
  constructor(private recycle: (image: YuvImage) => void) {}
  add(
    layer: Layer,
    prepare: (signal: AbortSignal) => Promise<YuvImage | undefined>,
    following = false,
    proxy?: string,
  ) {
    const queue = this.entries.get(layer.id) ?? []
    const previous = queue.at(-1)
    if (following && !previous) return
    if (
      (!previous && this.entries.size >= 2) ||
      this.busy >= 4 ||
      queue.length >= 2 ||
      (previous && matches(previous, layer))
    )
      return
    const cancel = new AbortController()
    this.busy++
    const read = () => (cancel.signal.aborted ? undefined : prepare(cancel.signal))
    const result = (previous ? previous.result.then(read) : prepare(cancel.signal))
      .catch(() => undefined)
      .finally(() => {
        this.busy--
      })
    queue.push({ layer, proxy, cancel, result })
    this.entries.set(layer.id, queue)
  }
  private discard(entry: Entry) {
    entry.cancel.abort()
    void entry.result.then((image) => {
      if (image) this.recycle(image)
    })
  }
  retain(active: Layer[]) {
    for (const [id, queue] of this.entries) {
      if (active.some((layer) => layer.id === id && matches(queue[0], layer))) continue
      this.entries.delete(id)
      for (const entry of queue) this.discard(entry)
    }
  }
  clear() {
    this.retain([])
  }
  take(layer: Layer, signal: AbortSignal, proxy?: string) {
    const queue = this.entries.get(layer.id)
    if (!queue) return
    // If the event loop missed a tick, return the already prepared latest
    // image, without committing an expired picture or blocking on it.
    let entry = queue.shift()
    // A failed proxy may have been invalidated without changing the
    // project or stream identity. Never return its pixels as an original.
    while (entry && (signal.aborted || entry.proxy !== proxy || !matches(entry, layer))) {
      this.discard(entry)
      entry = queue.shift()
    }
    if (!queue.length) this.entries.delete(layer.id)
    if (!entry) return
    const { cancel, result } = entry
    const abort = () => cancel.abort()
    signal.addEventListener('abort', abort, { once: true })
    return result.finally(() => signal.removeEventListener('abort', abort))
  }
}
