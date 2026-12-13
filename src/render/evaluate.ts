import { transitionAt, type TransitionKind } from '../core/transitions'
import { sourceAt, playbackRate } from '../core/source'
import { geometry, type Geometry, type Size } from './geometry'
import { gainAt } from '../core/animation'
import { hasSound } from '../core/tracks'
import { type Project, type Clip, type Asset, assetById, endOf } from '../core/project'
import { type Tick, clamp } from '../core/time'

export interface TextPlane extends Size {
  id: string
  kind: 'text'
  name: string
  text: NonNullable<Clip['text']>
}
export interface Layer {
  transition?: { kind: TransitionKind; progress: number; side: 0 | 1; cut: string }
  id: string
  asset: Asset | TextPlane
  clip?: Clip
  sourceTime: Tick
  local: Tick
  rate: number
  gain: number
  visible: boolean
  canvas: Size
  box?: Geometry
}
function indexAt(clips: Clip[], t: Tick) {
  let lo = 0,
    hi = clips.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (clips[mid].start <= t) lo = mid + 1
    else hi = mid
  }
  const c = clips[lo - 1]
  return c && endOf(c) > t ? lo - 1 : -1
}
export function clipAt(clips: Clip[], t: Tick): Clip | undefined {
  return clips[indexAt(clips, t)]
}
export function evaluate(p: Project, t: Tick, source?: Asset): Layer[] {
  if (source)
    return [
      {
        id: source.id,
        asset: source,
        canvas: source,
        box: source.width ? geometry(source, source, undefined, t) : undefined,
        sourceTime: t,
        local: t,
        rate: 1,
        gain: source.channels ? 1 : 0,
        visible: source.kind !== 'audio',
      },
    ]
  const result: Layer[] = []
  const solo = p.tracks.some((track) => track.solo)
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i],
      index = indexAt(track.clips, t),
      clip = track.clips[index]
    if (!clip) continue
    const local = t - clip.start
    if (clip.text) {
      if (!track.hidden) {
        const asset: TextPlane = {
          id: clip.id,
          kind: 'text',
          name: clip.text.content,
          text: clip.text,
          width: p.sequence.width,
          height: p.sequence.height,
        }
        result.push({
          canvas: p.sequence,
          box: geometry(p.sequence, asset, clip, local),
          id: clip.id,
          asset,
          clip,
          local,
          visible: true,
          rate: 1,
          sourceTime: local,
          gain: 0,
        })
      }
      continue
    }
    const tx = track.kind === 'video' && !track.hidden ? transitionAt(track.clips, index, t) : undefined
    if (tx) {
      for (const side of [0, 1] as const) {
        const c = side ? tx.right : tx.left
        const asset = assetById(p, c.assetId)!
        const elapsed = t - c.start
        const local = clamp(elapsed, 0, c.duration)
        const gain =
          asset.channels && clip === c && hasSound(track, c) && (!solo || track.solo) ? gainAt(c, local) : 0
        result.push({
          id: c.id,
          asset,
          clip: c,
          local,
          visible: true,
          rate: playbackRate(c),
          sourceTime: sourceAt(c, elapsed, asset.duration),
          gain,
          canvas: p.sequence,
          box: geometry(p.sequence, asset, c, local),
          transition: { kind: tx.kind, progress: tx.progress, side, cut: tx.left.id },
        })
      }
      continue
    }
    const asset = assetById(p, clip.assetId)
    if (!asset) continue
    const sourceTime = sourceAt(clip, local, asset.duration)
    const gain = asset.channels && hasSound(track, clip) && (!solo || track.solo) ? gainAt(clip, local) : 0
    const visible = !track.hidden && track.kind !== 'audio' && asset.kind !== 'audio'
    if (visible || gain)
      result.push({
        canvas: p.sequence,
        box: visible ? geometry(p.sequence, asset, clip, local) : undefined,
        id: clip.id,
        asset,
        clip,
        sourceTime,
        local,
        rate: playbackRate(clip),
        gain,
        visible,
      })
  }
  return result
}
