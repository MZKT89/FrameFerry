import { type Project, type Clip, type Track, assetById, endOf, findClip, id } from './project'
import { frame, nearest, parseRate, up, type Tick } from './time'
import { props, valueAt } from './animation'
import { linked, place, split, writable } from './edit'
import { sourceAt, spanOf } from './source'

function movable(p: Project, key: string) {
  const item = findClip(p, key)
  const asset = assetById(p, item?.clip.assetId)
  if (!item || !asset || asset.kind === 'image' || item.clip.freezeAt != null)
    throw Error('请先选择一段动态视频或音频')
  writable(item.track)
  const { clip } = item
  const members = [item]
  // A detached original sound keeps its timing only while linked to its own picture.
  if (clip.linkId && clip.pairId) {
    for (const other of linked(p, [key])) {
      if (other === key) continue
      const peer = findClip(p, other)!
      if (peer.clip.pairId !== clip.pairId) continue
      writable(peer.track)
      if (peer.clip.start !== clip.start || peer.clip.duration !== clip.duration)
        throw Error('原声和画面已错开，请先解除联动')
      members.push(peer)
    }
  }
  return members
}
function shiftFollowing(p: Project, tracks: Track[], at: Tick, delta: Tick) {
  if (!delta) return
  const keys = tracks.flatMap((t) => t.clips.filter((c) => c.start >= at).map((c) => c.id))
  const moving = new Set(linked(p, keys))
  for (const t of p.tracks)
    for (const c of t.clips) {
      if (!moving.has(c.id)) continue
      writable(t)
      if (c.start < at) throw Error('后续片段和前段存在跨区间联动，请先解除联动')
      c.start += delta
    }
}
function retimeAnimation(c: Clip, duration: Tick, step: Tick) {
  const ratio = duration / c.duration
  const scaled = (n: number) => (n === c.duration ? duration : nearest(n * ratio, step))
  if (c.keys)
    for (const k of props) {
      const curve = c.keys[k]
      if (!curve) continue
      const adjusted = curve.map((v) => ({ ...v, at: scaled(v.at) }))
      // Preserve distinct points when a short clip compresses many keys into one frame.
      for (let i = 1; i < adjusted.length; i++) {
        if (adjusted[i].at <= adjusted[i - 1].at) {
          for (const [j, v] of adjusted.entries()) v.at = Math.round(curve[j].at * ratio)
          break
        }
      }
      if (adjusted.some((v, i) => i > 0 && v.at <= adjusted[i - 1].at))
        throw Error('变速后关键帧太密，请先调整关键帧')
      c.keys[k] = adjusted
    }
  for (const key of ['fadeIn', 'fadeOut', 'fadeInOffset', 'fadeOutOffset'] as const)
    if (c[key]) c[key] = Math.round(c[key]! * ratio)
}
export function setSpeed(p: Project, key: string, rate: number, ripple = true) {
  if (!Number.isFinite(rate) || rate < 0.25 || rate > 4) throw Error('倍速范围是 0.25 到 4')
  const members = movable(p, key)
  const [n, d] = parseRate(rate)
  const clip = members[0].clip
  if (n * clip.speed[1] === d * clip.speed[0]) return
  const step = frame(p.sequence.fps[0])
  const span = Math.min(assetById(p, clip.assetId)!.duration - clip.sourceIn, spanOf(clip))
  const duration = Math.max(step, up((span * d) / n, step))
  const delta = duration - clip.duration
  if (ripple)
    shiftFollowing(
      p,
      members.map((m) => m.track),
      endOf(clip),
      delta,
    )
  for (const { clip: c, track, index } of members) {
    if (track.clips[index + 1]?.start < c.start + duration)
      throw Error('变速会与后续片段重叠，请开启后续联动或留出空位')
    retimeAnimation(c, duration, step)
    c.sourceDuration = Math.min(assetById(p, c.assetId)!.duration - c.sourceIn, spanOf(c))
    c.phase = 0
    c.speed = [n, d]
    c.duration = duration
  }
}
export function reverseClip(p: Project, key: string) {
  for (const { clip: c } of movable(p, key)) {
    if (c.reverse) {
      delete c.reverse
      c.mute = c.muteBeforeReverse ?? false
      delete c.muteBeforeReverse
    } else {
      c.muteBeforeReverse = c.mute
      c.reverse = true
      c.mute = true
      c.sourceDuration = Math.min(assetById(p, c.assetId)!.duration - c.sourceIn, spanOf(c))
    }
  }
}
export function setPreservePitch(p: Project, key: string, enabled: boolean) {
  for (const { clip } of movable(p, key)) clip.preservePitch = enabled
}
export function freezeFrame(p: Project, key: string, at: Tick, duration: Tick) {
  const members = movable(p, key)
  const { track, clip: c } = members[0]
  const asset = assetById(p, c.assetId)!
  if (track.kind !== 'video' || asset.kind !== 'video') throw Error('只能对视频进行定格')
  if (at < c.start || at >= endOf(c)) throw Error('请把播放头放在选中的视频中')
  const step = frame(p.sequence.fps[0])
  const length = nearest(duration, step)
  if (length < step) throw Error('定格至少一帧')
  if (linked(p, [c.id]).length > members.length) throw Error('此片段与其他素材联动，请先解除联动再定格')
  const source = sourceAt(c, at - c.start, asset.duration)
  const still: Clip = {
    id: id(),
    assetId: c.assetId,
    start: at,
    duration: length,
    sourceIn: source,
    freezeAt: source,
    speed: [1, 1],
    mute: true,
  }
  if (c.spatial) still.spatial = { ...c.spatial }
  if (c.effects) still.effects = c.effects.map((e) => ({ ...e }))
  if (c.bypass) still.bypass = true
  for (const k of props) {
    if (k !== 'gain' && (c.values?.[k] != null || c.keys?.[k]?.length)) {
      ;(still.values ??= {})[k] = valueAt(c, k, at - c.start)
    }
  }
  if (c.start < at) split(p, [c.id], track.id, at)
  shiftFollowing(
    p,
    members.map((m) => m.track),
    at,
    length,
  )
  place(track, still)
  return still.id
}
