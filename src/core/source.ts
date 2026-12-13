import type { Clip } from './project'
import { type Tick, clamp, scaleTime } from './time'

/** sourceIn always denotes the lower bound, even on a reversed interval.
 * For fractional rates a split carries the remainder to the next segment. */
export function timedOffset(c: Clip, t: Tick) {
  const [n, d] = c.speed
  return Math.round((t * n + (c.phase ?? 0)) / d)
}
export const spanOf = (c: Clip) => c.sourceDuration ?? scaleTime(c.duration, c.speed)
export const sourceEnd = (c: Clip) => c.sourceIn + spanOf(c)
export const playbackRate = (c: Clip) =>
  c.freezeAt != null ? 0 : ((c.reverse ? -1 : 1) * c.speed[0]) / c.speed[1]
export function sourceAt(c: Clip, t: Tick, max: Tick) {
  if (c.freezeAt != null) return clamp(c.freezeAt, 0, max - 1)
  const offset = t >= c.duration ? spanOf(c) + scaleTime(t - c.duration, c.speed) : timedOffset(c, t)
  const sample = c.reverse ? sourceEnd(c) - 1 - offset : c.sourceIn + offset
  return clamp(sample, 0, max - 1)
}
/** Time limits are in the edited timeline's units. */
export function handles(c: Clip, assetDuration: Tick) {
  if (c.freezeAt != null) return { head: Infinity, tail: Infinity }
  const factor = c.speed[1] / c.speed[0]
  const lo = c.sourceIn,
    hi = Math.max(0, assetDuration - sourceEnd(c))
  return {
    head: Math.floor((c.reverse ? hi : lo) * factor),
    tail: Math.floor((c.reverse ? lo : hi) * factor),
  }
}
export function subSource(c: Clip, from: Tick, to: Tick, max: Tick) {
  if (c.freezeAt != null) return {}
  const [n, d] = c.speed
  const offset = timedOffset(c, from)
  const end = to === c.duration ? spanOf(c) : timedOffset(c, to)
  const low = c.reverse ? sourceEnd(c) - end : c.sourceIn + offset
  const high = c.reverse ? sourceEnd(c) - offset : c.sourceIn + end
  const sourceIn = clamp(low, 0, Math.max(0, max - 1))
  const sourceDuration = clamp(high, sourceIn + 1, max) - sourceIn
  if (!c.reverse && n === d && c.sourceDuration == null && sourceDuration === to - from) return { sourceIn }
  return { sourceIn, sourceDuration, phase: (c.phase ?? 0) + from * n - offset * d }
}
export interface Tempo {
  speed: [number, number]
  reverse: boolean
  preservePitch: boolean
  input: Tick
}
export function audioRange(
  c: Clip,
  from: Tick,
  duration: Tick,
  max: Tick,
): { sourceIn: Tick; tempo?: Tempo } {
  const window = subSource(c, from, from + duration, max)
  const sourceIn = window.sourceIn ?? c.sourceIn
  if (!c.reverse && c.speed[0] === c.speed[1]) return { sourceIn }
  const input = window.sourceDuration ?? scaleTime(duration, c.speed)
  return {
    sourceIn,
    tempo: { speed: c.speed, reverse: !!c.reverse, preservePitch: c.preservePitch !== false, input },
  }
}
