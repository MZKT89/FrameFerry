import { handles, subSource } from './source'
import { shiftedKeys, splitFades } from './animation'
import {
  type Asset,
  type Clip,
  type Project,
  type Track,
  assetById,
  endOf,
  findClip,
  id,
  trackById,
  trackEnd,
  newClip,
  mainTrack,
} from './project'
import { type Tick, type Range, T, clamp, frame, nearest, scaleTime, up } from './time'

export function writable(track?: Track): asserts track is Track {
  if (!track) throw Error('请选择目标轨道')
  if (track.locked) throw Error('「' + track.name + '」已锁定，请先解锁')
}
export function accepts(track: Track, asset: Asset) {
  return track.kind === 'audio' ? asset.channels > 0 : track.kind === 'video' && asset.kind !== 'audio'
}
export function defaultTrack(p: Project, asset: Asset, desired?: string) {
  const target = trackById(p, desired)
  if (target && accepts(target, asset)) return target
  return asset.kind === 'audio' ? p.tracks.find((t) => t.kind === 'audio') : mainTrack(p)
}
export function canPlace(t: Track, c: Pick<Clip, 'start' | 'duration'>, ignore = new Set<string>()) {
  return (
    c.start >= 0 &&
    c.duration > 0 &&
    !t.clips.some((v) => !ignore.has(v.id) && v.start < c.start + c.duration && c.start < endOf(v))
  )
}
export function place(t: Track, c: Clip) {
  writable(t)
  if (!canPlace(t, c)) throw Error('这里已有片段，请移至空白处或另一条轨道')
  const index = t.clips.findIndex((v) => v.start > c.start)
  t.clips.splice(index < 0 ? t.clips.length : index, 0, c)
}
export function insertMedia(p: Project, asset: Asset, target?: string, time?: Tick, range?: Range) {
  const t = target ? trackById(p, target) : defaultTrack(p, asset)
  writable(t)
  if (!accepts(t, asset)) throw Error('素材与目标轨道类型不匹配')
  const fps = p.sequence.fps[0],
    step = frame(fps)
  const start = nearest(time ?? trackEnd(t), step)
  if (range && (range.start < 0 || range.end > up(asset.duration, step) || range.start >= range.end))
    throw Error('请重新设置入点与出点')
  const c = newClip(asset, start, fps, range?.start, range && range.end - range.start)
  place(t, c)
  return { trackId: t.id, clipId: c.id, start: c.start }
}
export function linked(p: Project, keys: string[]) {
  const selected = new Set(keys),
    groups = new Set<string>()
  for (const t of p.tracks) for (const c of t.clips) if (selected.has(c.id) && c.linkId) groups.add(c.linkId)
  if (groups.size)
    for (const t of p.tracks)
      for (const c of t.clips) if (c.linkId && groups.has(c.linkId)) selected.add(c.id)
  return [...selected]
}
export function split(p: Project, targets: string[], target: string, at: Tick) {
  if (!targets.length)
    targets =
      trackById(p, target)
        ?.clips.filter((c) => c.start < at && endOf(c) > at)
        .map((c) => c.id) ?? []
  targets = linked(p, targets)
  const nextLinks = new Map<string, string>()
  const rightIds: string[] = []
  for (const track of p.tracks) {
    if (!targets.length && track.id !== target) continue
    for (let i = track.clips.length - 1; i >= 0; i--) {
      const c = track.clips[i]
      if (targets.length && !targets.includes(c.id)) continue
      if (c.start >= at || endOf(c) <= at) continue
      writable(track)
      const dt = at - c.start
      const right: Clip = { ...c, id: id(), start: at, duration: c.duration - dt }
      const asset = assetById(p, c.assetId)
      if (asset && asset.kind !== 'image' && c.freezeAt == null) {
        Object.assign(right, subSource(c, dt, c.duration, asset.duration))
        Object.assign(c, subSource(c, 0, dt, asset.duration))
      }
      if (c.keys) right.keys = shiftedKeys(c, dt)
      splitFades(c, right, dt)
      if (c.linkId) {
        if (!nextLinks.has(c.linkId)) nextLinks.set(c.linkId, id())
        right.linkId = nextLinks.get(c.linkId)
      }
      delete c.outgoing
      c.duration = dt
      track.clips.splice(i + 1, 0, right)
      rightIds.push(right.id)
    }
  }
  if (!rightIds.length) throw Error('请将播放头移到待分割的片段中间')
  return rightIds
}
export type Edge = 'left' | 'right'
/** Constrain against the source and neighbours; a drag commits this exact preview. */
export function trimmed(p: Project, key: string, edge: Edge, at: Tick): Clip {
  const found = findClip(p, key)
  if (!found) throw Error('片段已移除')
  const { clip: c, track, index } = found
  writable(track)
  const asset = assetById(p, c.assetId)
  const step = frame(p.sequence.fps[0]),
    to = nearest(at, step)
  const bounded = asset && asset.kind !== 'image' && c.freezeAt == null
  const { head, tail } = bounded
    ? handles(c, asset.duration)
    : { head: c.start, tail: 100 * 3600 * T - endOf(c) }
  if (edge === 'left') {
    const prev = track.clips[index - 1]
    const limit = bounded ? up(c.start - head, step) : 0
    const start = clamp(to, Math.max(prev ? endOf(prev) : 0, limit), endOf(c) - step)
    return {
      ...c,
      ...(c.keys ? { keys: shiftedKeys(c, start - c.start) } : {}),
      ...(bounded ? subSource(c, start - c.start, c.duration, asset.duration) : {}),
      start,
      duration: endOf(c) - start,
    }
  }
  const next = track.clips[index + 1]
  const max = bounded ? up(endOf(c) + tail, step) : 100 * 3600 * T
  const end = clamp(to, c.start + step, Math.min(next?.start ?? max, max))
  return { ...c, ...(bounded ? subSource(c, 0, end - c.start, asset.duration) : {}), duration: end - c.start }
}
export function trim(p: Project, key: string, edge: Edge, at: Tick) {
  const copy = trimmed(p, key, edge, at)
  const { clip } = findClip(p, key)!
  if (copy.start !== clip.start || copy.duration !== clip.duration) Object.assign(clip, copy)
}
export function move(p: Project, key: string, trackId: string, start: Tick) {
  const found = findClip(p, key)
  if (!found) throw Error('片段已移除')
  const { clip, track, index } = found
  const target = trackById(p, trackId)
  writable(track)
  writable(target)
  if (track.kind !== target.kind) throw Error('请在同类型轨道间移动')
  const position = nearest(start, frame(p.sequence.fps[0]))
  if (target.id === track.id && position === clip.start) return
  const next = { ...clip, start: position }
  if (!canPlace(target, next, new Set([key]))) throw Error('落点与其他片段重叠，已取消移动')
  track.clips.splice(index, 1)
  place(target, next)
}
export function erase(p: Project, keys: string[], ripple = false) {
  if (!keys.length) throw Error('请先选择片段')
  keys = linked(p, keys)
  const removed: Range[] = []
  for (const track of p.tracks) {
    for (let i = track.clips.length - 1; i >= 0; i--) {
      const c = track.clips[i]
      if (!keys.includes(c.id)) continue
      writable(track)
      removed.push({ start: c.start, end: endOf(c) })
      track.clips.splice(i, 1)
    }
  }
  if (!ripple) return
  const intervals: Range[] = []
  for (const r of removed.sort((a, b) => a.start - b.start)) {
    const prev = intervals.at(-1)
    if (prev && prev.end >= r.start) prev.end = Math.max(prev.end, r.end)
    else intervals.push({ ...r })
  }
  for (const span of intervals.reverse()) {
    for (const track of p.tracks) {
      for (const c of track.clips) {
        if (endOf(c) <= span.start) continue
        writable(track)
        if (c.start < span.end) throw Error('其他片段跨过删除区间，请联选相关片段或使用普通删除')
        c.start -= span.end - span.start
      }
    }
  }
}
export function snapPoint(
  points: Tick[],
  start: Tick,
  duration: Tick,
  scale: number,
  step: Tick,
  enabled = true,
) {
  let nearestDelta = Infinity,
    snap: Tick | undefined
  if (enabled)
    for (const p of points) {
      for (const edge of [start, start + duration]) {
        const delta = p - edge
        if (
          Math.abs(delta) < Math.abs(nearestDelta) &&
          (Math.abs(delta) * scale) / T <= 7 &&
          start + delta >= 0
        ) {
          nearestDelta = delta
          snap = p
        }
      }
    }
  return { time: Math.max(0, nearest(start + (snap === undefined ? 0 : nearestDelta), step)), snap }
}
