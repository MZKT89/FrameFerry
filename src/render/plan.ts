import { audioRange, type Tempo, sourceAt } from '../core/source'
import { activeEffects } from '../core/effects'
import { hasTransform, mixFor, type Mix } from '../core/animation'
import { hasSound } from '../core/tracks'
import { type Project, type Asset, type Clip, endOf, assetById, lengthOf, mainTrack } from '../core/project'
import { type Range, type FPS, type Tick, frame, up, T } from '../core/time'
import { geometry } from './geometry'

export interface Settings {
  width: number
  height: number
  fps: FPS
  bitrate: number
  hardware: boolean
  range?: Range
}
export interface Segment {
  source: number
  start: Tick
  duration: Tick
  sourceIn: Tick
  mix?: Mix
  tempo?: Tempo
}
export interface Overlay extends Segment {
  x: number
  y: number
  width: number
  height: number
}
export interface Source {
  path: string
  fingerprint: string
  kind: Asset['kind']
}
export interface Plan extends Omit<Settings, 'range'> {
  composite: boolean
  nv12?: boolean
  sources: Source[]
  duration: Tick
  video: Segment[]
  overlays: Overlay[]
  audio: Segment[]
}
function staticGain(m?: Mix) {
  return !m || (!m.fadeIn && !m.fadeOut && !m.keys.length)
}
function samePlacement(a: Segment, b: Segment) {
  if (!('x' in a) && !('x' in b)) return true
  const left = a as Overlay,
    right = b as Overlay
  return (
    left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
  )
}
function pushSegment<T extends Segment>(list: T[], c: T) {
  const last = list.at(-1)
  if (
    last &&
    last.source === c.source &&
    last.start + last.duration === c.start &&
    !last.tempo &&
    !c.tempo &&
    last.sourceIn + last.duration === c.sourceIn &&
    staticGain(last.mix) &&
    staticGain(c.mix) &&
    (c.mix?.gain ?? 0) === (last.mix?.gain ?? 0) &&
    samePlacement(last, c)
  ) {
    last.duration += c.duration
    if (last.mix) last.mix = { ...last.mix, offset: 0, length: last.duration }
  } else list.push(c)
}
function directPlacement(p: Project, s: Settings, c: Clip, a: Asset) {
  const g = geometry(p.sequence, a, c, 0)
  if (
    (c.keys && Object.entries(c.keys).some(([k, v]) => k !== 'gain' && v?.length)) ||
    g.rotation !== 0 ||
    g.opacity < 1 ||
    g.crop.some((v, i) => v !== (i < 2 ? 0 : 1))
  )
    return
  const sx = s.width / p.sequence.width,
    sy = s.height / p.sequence.height
  const values = [(g.cx - g.w / 2) * sx, (g.cy - g.h / 2) * sy, g.w * sx, g.h * sy]
  const [x, y, width, height] = values.map((v) => Math.round(v))
  if (
    values.some((v) => Math.abs(v - Math.round(v / 2) * 2) > 0.000001) ||
    width < 2 ||
    height < 2 ||
    width > 4096 ||
    height > 4096 ||
    Math.abs(x) > 16384 ||
    Math.abs(y) > 16384
  )
    return
  return { x, y, width, height }
}
export function buildPlan(p: Project, settings: Settings) {
  const { range, ...rest } = settings
  const limit = lengthOf(p)
  const start = range?.start ?? 0,
    end = Math.min(range?.end ?? limit, limit)
  if (start < 0 || end <= start) throw Error('时间线或选区为空，请先添加片段')
  const sources: Source[] = [],
    index = new Map<string, number>()
  function use(a: Asset) {
    const prev = index.get(a.id)
    if (prev != null) return prev
    const slot = sources.push({ path: a.uri, fingerprint: a.fingerprint, kind: a.kind }) - 1
    index.set(a.id, slot)
    return slot
  }
  const solo = p.tracks.some((track) => track.solo)
  const base = mainTrack(p)
  let composite = false
  const audio: Segment[] = [],
    video: Segment[] = [],
    overlays: Overlay[] = []
  for (const track of p.tracks) {
    const lane: Segment[] = [],
      pictures: Overlay[] = []
    for (const [i, clip] of track.clips.entries()) {
      if (
        !track.hidden &&
        clip.outgoing &&
        endOf(clip) + clip.outgoing.duration / 2 > start &&
        endOf(clip) - clip.outgoing.duration / 2 < end
      ) {
        composite = true
        use(assetById(p, clip.assetId)!)
        use(assetById(p, track.clips[i + 1].assetId)!)
      }
      const from = Math.max(start, clip.start),
        to = Math.min(end, endOf(clip))
      if (from >= to) continue
      if (clip.text) {
        if (!track.hidden) composite = true
        continue
      }
      const a = assetById(p, clip.assetId)
      if (!a) continue
      if (track.kind === 'video' && !track.hidden) {
        const sourceIn = sourceAt(clip, from - clip.start, a.duration)
        const segment = { source: use(a), start: from - start, duration: to - from, sourceIn }
        const sourceFrame = (sourceIn * a.nominalFPS) / T
        // Fractional cuts need the PTS immediately before the boundary, which
        // cannot be obtained by simply seeking forward to a new FFmpeg input.
        if (
          activeEffects(clip).length ||
          a.kind === 'image' ||
          a.hasAlpha ||
          a.vfr ||
          clip.freezeAt != null ||
          clip.reverse ||
          clip.speed[0] !== clip.speed[1] ||
          Math.abs(sourceFrame - Math.round(sourceFrame)) > 0.000001 ||
          segment.start % frame(settings.fps) !== 0
        ) {
          composite = true
        } else if (track === base && !hasTransform(clip)) pushSegment(video, segment)
        else {
          const box = directPlacement(p, settings, clip, a)
          if (!box || segment.duration < frame(settings.fps)) composite = true
          else pushSegment(pictures, { ...segment, ...box })
        }
      }
      if (a.channels && hasSound(track, clip) && (!solo || track.solo)) {
        // areverse buffers its entire input. Bound the span to 24 s of source.
        const block = clip.reverse ? Math.floor((24 * T * clip.speed[1]) / clip.speed[0]) : to - from
        for (let at = from; at < to; at += block) {
          const duration = Math.min(block, to - at)
          pushSegment(lane, {
            mix: mixFor(clip, at - clip.start),
            source: use(a),
            start: at - start,
            duration,
            ...audioRange(clip, at - clip.start, duration, a.duration),
          })
        }
      }
    }
    for (const c of lane) audio.push(c)
    if (!composite && pictures.length <= 32) overlays.unshift(...pictures)
    if (overlays.length > 32 || pictures.length > 32) composite = true
  }
  if (!composite && !audio.length && !video.length && !overlays.length)
    throw Error('没有可见或有声的片段，请检查轨道的隐藏与静音状态')
  const plan: Plan = {
    ...rest,
    composite,
    sources,
    video: composite ? [] : video,
    overlays: composite ? [] : overlays,
    audio,
    duration: up(end - start, frame(settings.fps)),
  }
  return plan
}
