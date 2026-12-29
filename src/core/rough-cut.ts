import { type Clip, type Project, type Asset, endOf, findClip, id, trackEnd, checkProject } from './project'
import { type Range, type Tick, frame } from './time'
import { linked } from './edit'
import { props, type Key, setFade } from './animation'
import { subSource } from './source'
import { maxCandidates } from './silence'

export function firstAfter(cuts: readonly Range[], t: Tick) {
  let lo = 0,
    hi = cuts.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (cuts[mid].end <= t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Immutable plan over the original timeline. Downstream motion uses the sum
 * of distinct preceding cuts once, regardless of linked group size. */
export function inspectRoughCut(p: Project, key: string, cuts: Range[]) {
  const chosen = findClip(p, key)
  if (!chosen || !chosen.clip.assetId) throw Error('原片段已更改，请重新分析')
  const target = chosen.clip
  const step = frame(p.sequence.fps[0])
  if (!cuts.length || cuts.length > maxCandidates || target.freezeAt != null) throw Error('请先选择有效停顿')
  const tail = endOf(target)
  const keep: Range[] = []
  const prefix = [0]
  let at = target.start
  for (const { start, end } of cuts) {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start % step ||
      end % step ||
      start < at ||
      end <= start ||
      end > tail
    )
      throw Error('停顿越界、重叠或没有对齐整帧，请重新分析')
    if (start > at) keep.push({ start: at, end: start })
    prefix.push(prefix.at(-1)! + end - start)
    at = end
  }
  if (at < tail) keep.push({ start: at, end: tail })
  const duration = prefix.at(-1)!
  if (target.duration - duration < step) throw Error('请至少保留一帧')
  const remap = (time: Tick) => {
    const i = firstAfter(cuts, time)
    return Math.min(time, cuts[i]?.start ?? time) - prefix[i]
  }
  const members = new Set(linked(p, [key]))
  const tracks: string[] = []
  const blocked = new Set<Range>()
  let conflict = '',
    moved = 0
  function block(start: Tick, end: Tick, why: string) {
    for (let i = firstAfter(cuts, start); i < cuts.length && cuts[i].start < end; i++) {
      conflict ||= why
      blocked.add(cuts[i])
    }
  }
  const groups = new Map<string, Range>()
  // Check locks first. A subtitle conflict above a locked track should not
  // hide the reason the whole edit is blocked.
  for (const track of p.tracks) {
    if (track.locked) block(0, trackEnd(track), '「' + track.name + '」已锁定，无法合拢后续片段')
  }
  for (const track of p.tracks) {
    let affected = false
    for (const [i, c] of track.clips.entries()) {
      if (members.has(c.id)) {
        if (c.text || c.start !== target.start || c.duration !== target.duration)
          throw Error('联动片段没有对齐或包含字幕，请先解除联动')
        if (track.clips.length + keep.length - 1 > 50000)
          throw Error('「' + track.name + '」片段过多，请减少勾选')
        const incoming = track.clips[i - 1]?.outgoing
        if (incoming)
          block(c.start, c.start + incoming.duration, '「' + track.name + '」的片头转场需要更多余量')
        if (c.outgoing)
          block(tail - c.outgoing.duration, tail, '「' + track.name + '」的片尾转场需要更多余量')
        affected = true
        continue
      }
      if (c.linkId) {
        const bounds = groups.get(c.linkId)
        if (bounds) {
          bounds.start = Math.min(bounds.start, c.start)
          bounds.end = Math.max(bounds.end, endOf(c))
        } else groups.set(c.linkId, { start: c.start, end: endOf(c) })
      }
      if (endOf(c) <= cuts[0].start) continue
      if (c.start < cuts.at(-1)!.end)
        block(c.start, endOf(c), '「' + track.name + '」有' + (c.text ? '字幕' : '其他片段') + '占用待删区间')
      if (remap(c.start) !== c.start) {
        moved++
        affected = true
      }
    }
    if (affected) tracks.push(track.name)
  }
  for (const range of groups.values()) block(range.start, range.end, '合拢会改变其他联动片段的相对位置')
  return { project: p, key, cuts, keep, members, duration, remap, tracks, moved, conflict, blocked }
}
export type RoughPlan = ReturnType<typeof inspectRoughCut>

// Retain the neighboring control points on each side, including their original
// easing. Duplicating the entire animation on every retained piece is quadratic.
function segmentKeys(list: Key[], from: Tick, to: Tick) {
  const lower = (t: Tick) => {
    let lo = 0,
      hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (list[mid].at < t) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return list.slice(Math.max(0, lower(from) - 1), lower(to) + 1).map((k) => ({ ...k, at: k.at - from }))
}
function piece(c: Clip, asset: Asset, range: Range, plan: RoughPlan, i: number, link?: string): Clip {
  const from = range.start - c.start,
    to = range.end - c.start
  const next: Clip = { ...c, id: i ? id() : c.id, start: plan.remap(range.start), duration: to - from }
  if (link) next.linkId = link
  if (i < plan.keep.length - 1) delete next.outgoing
  if (asset.kind !== 'image' && c.freezeAt == null)
    Object.assign(next, subSource(c, from, to, asset.duration))
  if (c.keys) {
    next.keys = {}
    for (const prop of props) {
      const list = c.keys[prop]
      if (list?.length) next.keys[prop] = segmentKeys(list, from, to)
    }
  }
  if (c.fadeIn) {
    const offset = (c.fadeInOffset ?? 0) + from
    if (offset >= c.fadeIn) setFade(next, 'fadeIn', 0)
    else next.fadeInOffset = offset
  }
  if (c.fadeOut) {
    const offset = (c.fadeOutOffset ?? 0) + c.duration - to
    if (offset >= c.fadeOut) setFade(next, 'fadeOut', 0)
    else next.fadeOutOffset = offset
  }
  return next
}

/** Build and validate all new tracks before publishing any part to history. */
export function applyRoughCut(p: Project, plan: RoughPlan): Project {
  if (plan.project !== p) throw Error('时间线已改变，请重新分析')
  if (plan.conflict) throw Error(plan.conflict)
  const links = plan.keep.map((_, i) => (i && plan.members.size > 1 ? id() : undefined))
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const tracks = p.tracks.map((track) => {
    if (trackEnd(track) <= plan.cuts[0].start) return track
    const clips: Clip[] = []
    for (const c of track.clips) {
      if (plan.members.has(c.id)) {
        const asset = assets.get(c.assetId!)
        if (!asset) throw Error('联动片段缺少原片')
        for (const [i, r] of plan.keep.entries()) clips.push(piece(c, asset, r, plan, i, links[i]))
      } else {
        const start = plan.remap(c.start)
        clips.push(start === c.start ? c : { ...c, start })
      }
    }
    return { ...track, clips }
  })
  const next = { ...p, tracks }
  checkProject(next)
  return next
}
