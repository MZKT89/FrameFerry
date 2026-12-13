import { assetById, findClip, endOf, type Project, type Clip } from './project'
import { writable } from './edit'
import { clamp, down, frame, nearest, type Tick } from './time'
import { handles } from './source'

export type Transition = NonNullable<Clip['outgoing']>
export type TransitionKind = Transition['kind']
export const transitionLabels = { dissolve: '交叉溶解', black: '淡黑', push: '推移' } as const

/** A transition is centred on the original cut. Handles are extra media
 * outside the trimmed clips. Reserve at most half of each clip on either end. */
export function capacity(p: Project, left: Clip, right?: Clip) {
  const step = frame(p.sequence.fps[0])
  if (!right || endOf(left) !== right.start) return { tail: 0, head: 0, max: 0, step }
  const a = assetById(p, left.assetId),
    b = assetById(p, right.assetId)
  const tail = !a ? 0 : a.kind === 'image' ? Infinity : down(handles(left, a.duration).tail, step)
  const head = !b ? 0 : b.kind === 'image' ? Infinity : down(handles(right, b.duration).head, step)
  const limit = Math.min(tail, head, left.duration / 2, right.duration / 2)
  return { tail, head, max: 2 * down(limit, step), step }
}
export function setTransition(p: Project, key: string, kind: TransitionKind | undefined, duration = 0) {
  const item = findClip(p, key)
  if (!item || item.track.kind !== 'video') throw Error('请在画面轨选择一个切点')
  const { clip, track, index } = item
  writable(track)
  if (!kind) {
    delete clip.outgoing
    return 0
  }
  const right = track.clips[index + 1]
  if (!right || endOf(clip) !== right.start) throw Error('请先让前后两个片段首尾相接')
  const { step, max } = capacity(p, clip, right)
  if (!max) throw Error('素材余量不足，请先修剪前段尾部、后段头部，并保留至少两帧片段')
  const length = clamp(nearest(duration, step * 2), step * 2, max)
  if (clip.outgoing?.next !== right.id || clip.outgoing.kind !== kind || clip.outgoing.duration !== length) {
    clip.outgoing = { next: right.id, kind, duration: length }
  }
  return length
}
/** Repair only as part of the same undoable edit. A broken cut never
 * silently acquires a transition with a different adjacent clip. */
export function reconcileTransitions(p: Project, verify = false) {
  for (const t of p.tracks) {
    if (t.kind !== 'video' && !verify) continue
    for (let i = 0; i < t.clips.length; i++) {
      const c = t.clips[i],
        tx = c.outgoing
      if (!tx) continue
      const right = t.clips[i + 1]
      const cap = capacity(p, c, right)
      if (
        t.kind !== 'video' ||
        right?.id !== tx.next ||
        !cap.max ||
        tx.duration <= 0 ||
        tx.duration % (2 * cap.step) !== 0
      ) {
        if (verify) throw Error('转场不在相邻切点或帧数无效')
        delete c.outgoing
      } else if (tx.duration > cap.max) {
        if (verify) throw Error('转场超出可用素材余量')
        c.outgoing = { ...tx, duration: cap.max }
      }
    }
  }
}
export function transitionAt(clips: Clip[], index: number, t: Tick) {
  for (let i = index - 1; i <= index; i++) {
    const left = clips[i],
      tx = left?.outgoing
    if (!tx) continue
    const right = clips[i + 1]
    if (right?.id !== tx.next) continue
    const start = right.start - tx.duration / 2
    if (t >= start && t < start + tx.duration) {
      return { left, right, kind: tx.kind, progress: (t - start) / tx.duration }
    }
  }
}
