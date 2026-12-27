import { type Clip } from './project'
import { T } from './time'

// checkProject enforces sorted non-overlapping clips. Binary search touches
// only the visible interval. Include a neighbour for transitions across a cut.
export function clipWindow(clips: Clip[], zoom: number, left: number, right: number, neighbours = 0) {
  let from = 0,
    to = clips.length
  while (from < to) {
    const mid = (from + to) >>> 1
    const c = clips[mid]
    const end = (c.start / T) * zoom + Math.max(2, (c.duration / T) * zoom)
    if (end < left) from = mid + 1
    else to = mid
  }
  let last = from
  to = clips.length
  while (last < to) {
    const mid = (last + to) >>> 1
    if ((clips[mid].start / T) * zoom <= right) last = mid + 1
    else to = mid
  }
  return clips.slice(Math.max(0, from - neighbours), last + neighbours)
}
