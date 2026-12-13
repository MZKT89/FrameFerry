import {
  type Project,
  type Kind,
  type Clip,
  type Track,
  assetById,
  findClip,
  trackById,
  mainTrack,
  newTrack,
  endOf,
  id,
} from './project'
import { frame, nearest, type Tick } from './time'
import { canPlace, linked, place, writable, trimmed, type Edge } from './edit'

export const kindLabel = { video: '视频', audio: '音频', caption: '字幕' }
export function addTrack(p: Project, kind: Kind) {
  if (p.tracks.length >= 256) throw Error('轨道已达上限')
  let n = p.tracks.filter((t) => t.kind === kind).length + 1
  const label = () => kindLabel[kind] + ' ' + n
  while (p.tracks.some((t) => t.name === label())) n++
  const track = newTrack(kind, label())
  const idx =
    kind === 'caption'
      ? 0
      : kind === 'video'
        ? p.tracks.findIndex((t) => t.kind === 'video')
        : p.tracks.length
  p.tracks.splice(idx, 0, track)
  return track
}
export function toggleTrack(p: Project, key: string, flag: 'mute' | 'hidden' | 'locked' | 'solo') {
  const t = trackById(p, key)
  if (!t) throw Error('轨道已删除')
  if (flag !== 'locked') writable(t)
  if (
    (flag === 'hidden' && t.kind === 'audio') ||
    ((flag === 'mute' || flag === 'solo') && t.kind === 'caption')
  )
    throw Error('此轨道不支持该操作')
  t[flag] = !t[flag]
}
export function duplicateTrack(p: Project, key: string) {
  const original = trackById(p, key)
  if (!original) throw Error('轨道已删除')
  if (p.tracks.length >= 256) throw Error('轨道已达上限')
  const copy = {
    ...original,
    id: id(),
    name: original.name + ' 副本',
    locked: false,
    solo: false,
    // Keep the copy quiet until the user explicitly enables the second mix.
    mute:
      (original.kind !== 'caption' && original.clips.some((c) => assetById(p, c.assetId)?.channels)) ||
      original.mute,
    clips: original.clips.map((c) => {
      const v = { ...c, id: id() }
      delete v.linkId
      if (v.pairId) {
        delete v.pairId
        if (original.kind === 'video') v.mute = true
      }
      return v
    }),
  }
  copy.clips.forEach((c, i) => {
    if (c.outgoing) c.outgoing = { ...c.outgoing, next: copy.clips[i + 1].id }
  })
  p.tracks.splice(
    p.tracks.findIndex((t) => t.id === key),
    0,
    copy,
  )
  return copy
}
export function deleteTrack(p: Project, key: string) {
  const t = trackById(p, key)
  writable(t)
  if (t === mainTrack(p)) throw Error('主视频轨不能删除')
  p.tracks.splice(
    p.tracks.findIndex((t) => t.id === key),
    1,
  )
}
export function changeLayerOrder(p: Project, key: string, delta: -1 | 1) {
  const i = p.tracks.findIndex((t) => t.id === key),
    t = p.tracks[i],
    other = p.tracks[i + delta]
  writable(t)
  writable(other)
  if (other.kind !== t.kind || t === mainTrack(p) || other === mainTrack(p))
    throw Error('只能在同类副轨之间排序')
  p.tracks[i] = other
  p.tracks[i + delta] = t
}
export function hasSound(track: Track, c: Clip) {
  return c.freezeAt == null && !c.mute && !track.mute && !(c.pairId && track.kind === 'video')
}
type Located = NonNullable<ReturnType<typeof findClip>>
function locate(p: Project, keys: string[]) {
  const ids = new Set(keys)
  const items: Located[] = []
  for (const track of p.tracks)
    track.clips.forEach((clip, index) => {
      if (ids.has(clip.id)) items.push({ track, clip, index })
    })
  return items
}
export function setLinked(p: Project, keys: string[], enabled: boolean) {
  const items = locate(p, linked(p, keys))
  if (enabled && items.length < 2) throw Error('选择两个或更多片段即可联动')
  const link = id()
  for (const { track, clip } of items) {
    writable(track)
    if (enabled) clip.linkId = link
    else delete clip.linkId
  }
}
export function detachAudio(p: Project, key: string) {
  const item = findClip(p, key)
  if (!item || item.track.kind !== 'video' || !assetById(p, item.clip.assetId)?.channels)
    throw Error('当前画面没有原声')
  writable(item.track)
  const video = item.clip
  if (video.freezeAt != null) throw Error('定格画面没有原声')
  if (video.pairId) throw Error('原声已分离')
  const dest =
    p.tracks.find((t) => t.kind === 'audio' && !t.locked && !t.mute && canPlace(t, video)) ??
    addTrack(p, 'audio')
  video.linkId ??= id()
  video.pairId = id()
  const audio: Clip = { ...video, id: id() }
  delete audio.outgoing
  delete audio.effects
  delete audio.bypass
  delete audio.spatial
  delete audio.keys
  delete audio.values
  if (video.keys?.gain) audio.keys = { gain: video.keys.gain }
  if (video.values?.gain != null) audio.values = { gain: video.values.gain }
  place(dest, audio)
  return { trackId: dest.id, clipId: audio.id }
}
export function reattachAudio(p: Project, key: string) {
  const pair = findClip(p, key)?.clip.pairId
  if (!pair) throw Error('此片段没有分离过原声')
  let first = ''
  for (const t of p.tracks) {
    for (let i = t.clips.length - 1; i >= 0; i--) {
      const c = t.clips[i]
      if (c.pairId !== pair) continue
      writable(t)
      if (t.kind === 'audio') t.clips.splice(i, 1)
      else {
        delete c.pairId
        first = c.id
      }
    }
  }
  if (!first) throw Error('关联的画面已移除，可保留当前独立音频')
  for (const t of p.tracks)
    for (const c of t.clips) {
      if (!t.locked && c.linkId && linked(p, [c.id]).length === 1) delete c.linkId
    }
  return first
}

export interface Placement {
  key: string
  target: string
  start: number
  duration: number
}
export function placements(p: Project, keys: string[], anchor: string, destination: string, to: Tick) {
  const current = findClip(p, anchor),
    target = trackById(p, destination)
  if (!current) throw Error('片段不存在')
  writable(target)
  if (target.kind !== current.track.kind) throw Error('只能在同类轨道间移动')
  const delta = nearest(to, frame(p.sequence.fps[0])) - current.clip.start
  const selected = new Set(linked(p, [...keys, anchor]))
  const offset = p.tracks.indexOf(target) - p.tracks.indexOf(current.track)
  const moves: Placement[] = []
  for (const { track, clip } of locate(p, [...selected])) {
    writable(track)
    const lane = track.kind === target.kind ? p.tracks[p.tracks.indexOf(track) + offset] : track
    writable(lane)
    if (lane.kind !== track.kind) throw Error('没有足够的同类轨道')
    const start = clip.start + delta
    if (!canPlace(lane, { start, duration: clip.duration }, selected)) throw Error('落点重叠或超出时间线起点')
    moves.push({ key: clip.id, target: lane.id, start, duration: clip.duration })
  }
  return moves
}
export function moveSelected(p: Project, keys: string[], anchor: string, target: string, to: Tick) {
  const moves = placements(p, keys, anchor, target, to)
  const items = moves.map((m) => ({ m, item: findClip(p, m.key)! }))
  if (items.every(({ m, item }) => m.start === item.clip.start && m.target === item.track.id)) return
  for (const { item } of items)
    item.track.clips.splice(
      item.track.clips.findIndex((c) => c.id === item.clip.id),
      1,
    )
  for (const { m, item } of items) place(trackById(p, m.target)!, { ...item.clip, start: m.start })
}
export function trimLinked(p: Project, key: string, edge: Edge, to: Tick, commit = true) {
  const current = findClip(p, key)
  if (!current) throw Error('片段已移除')
  // Only move a shared edge. Links can also join offset clips with distinct edges.
  const boundary = (c: Clip) => (edge === 'left' ? c.start : endOf(c))
  const from = boundary(current.clip)
  const items = locate(p, linked(p, [key])).filter((item) => boundary(item.clip) === from)
  let limit = from
  for (const { clip } of items) {
    const v = boundary(trimmed(p, clip.id, edge, to))
    if (clip.id === items[0].clip.id) limit = v
    else limit = to < from ? Math.max(limit, v) : Math.min(limit, v)
  }
  const result = items.map(({ clip, track }) => {
    const next = trimmed(p, clip.id, edge, limit)
    if (commit && boundary(next) !== from) Object.assign(clip, next)
    return { key: clip.id, target: track.id, start: next.start, duration: next.duration }
  })
  return result
}
export interface ClipGroup {
  projectId: string
  anchor: string
  from: Tick
  items: { lane: string; kind: Kind; clip: Clip }[]
}
export function copySelection(p: Project, keys: string[], target: string): ClipGroup {
  const items = locate(p, linked(p, keys)).map(({ track, clip }) => ({
    lane: track.id,
    kind: track.kind,
    clip: structuredClone(clip),
  }))
  if (!items.length) throw Error('先选择要复制的片段')
  const anchor = items.find((i) => i.lane === target)?.lane ?? items[0].lane
  return { projectId: p.id, anchor, from: Math.min(...items.map((i) => i.clip.start)), items }
}
export function pasteSelection(p: Project, group: ClipGroup, target: string, time: Tick) {
  if (p.id !== group.projectId) throw Error('请在原工程中粘贴')
  const dest = trackById(p, target),
    anchor = trackById(p, group.anchor)
  writable(dest)
  const rootKind = group.items.find((i) => i.lane === group.anchor)!.kind
  if (dest.kind !== rootKind) throw Error('请点击一个' + kindLabel[rootKind] + '轨道作为粘贴目标')
  const offset = anchor ? p.tracks.indexOf(dest) - p.tracks.indexOf(anchor) : 0
  const ids: string[] = [],
    links = new Map<string, string>(),
    pairs = new Map<string, string>()
  const remap = (map: Map<string, string>, key: string) => {
    if (!map.has(key)) map.set(key, id())
    return map.get(key)!
  }
  const copies = new Map(group.items.map(({ clip }) => [clip.id, id()]))
  for (const item of group.items) {
    const origin = trackById(p, item.lane)
    const lane =
      item.lane === group.anchor
        ? dest
        : origin && origin.kind === rootKind
          ? p.tracks[p.tracks.indexOf(origin) + offset]
          : origin
    writable(lane)
    if (lane.kind !== item.kind) throw Error('没有足够的匹配轨道')
    const c = structuredClone(item.clip)
    c.id = copies.get(c.id)!
    if (c.outgoing) {
      const next = copies.get(c.outgoing.next)
      if (!next) delete c.outgoing
      else c.outgoing.next = next
    }
    c.start += time - group.from
    if (c.linkId) c.linkId = remap(links, c.linkId)
    if (c.pairId) {
      if (group.items.some((i) => i.kind !== item.kind && i.clip.pairId === c.pairId))
        c.pairId = remap(pairs, c.pairId)
      else {
        delete c.pairId
        if (lane.kind === 'video') c.mute = true
      }
    }
    place(lane, c)
    ids.push(c.id)
  }
  return ids
}
