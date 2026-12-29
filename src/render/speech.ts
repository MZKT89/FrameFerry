import { type Asset, type Clip, type Project, endOf, lengthOf } from '../core/project'
import { type FPS, type Range, type Tick, T, frame, nearest } from '../core/time'
import { hasSound } from '../core/tracks'
import { appendAudio, type Source, type Segment } from './plan'

export interface SpeechScope {
  source: 'mix' | 'selection' | 'track'
  track?: string
  clips?: string[]
  range?: Range
}
export interface AudioPiece {
  duration: Tick
  audio: Segment[]
}
export interface SpeechWindow {
  start: Tick
  duration: Tick
  keep: Range
  pieces: AudioPiece[]
}
export interface SpeechPlan {
  fps: FPS
  sources: Source[]
  windows: SpeechWindow[]
}

type Audible = Range & { clip: Clip; asset: Asset; source: number; lane: number }

/** Resolve actual sound once, including detached originals. Neither the muted
 * picture half of a pair nor an unrelated music lane should be transcribed. */
export function speechPlan(p: Project, scope: SpeechScope): SpeechPlan {
  const fps = p.sequence.fps[0],
    step = frame(fps)
  const start = Math.max(0, scope.range?.start ?? 0)
  const end = Math.min(lengthOf(p), scope.range?.end ?? Infinity)
  if (end <= start) throw Error('时间线或选区为空')
  const selected = new Set(scope.clips)
  const pairs = new Map<string, Range[]>()
  const applies = (track: string, clip: string) =>
    scope.source === 'mix' || (scope.source === 'track' ? scope.track === track : selected.has(clip))
  if (scope.source !== 'mix') {
    for (const t of p.tracks)
      if (t.kind === 'video') {
        for (const c of t.clips)
          if (c.pairId && applies(t.id, c.id)) {
            const ranges = pairs.get(c.pairId) ?? []
            ranges.push({ start: c.start, end: endOf(c) })
            pairs.set(c.pairId, ranges)
          }
      }
  }
  const solo = p.tracks.some((t) => t.solo)
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const sources: Source[] = [],
    slots = new Map<string, number>()
  const audible: Audible[] = []
  for (const [lane, t] of p.tracks.entries()) {
    if (t.kind === 'caption' || t.mute || (solo && !t.solo)) continue
    for (const clip of t.clips) {
      const from = Math.max(start, clip.start),
        to = Math.min(end, endOf(clip))
      if (to <= from || !hasSound(t, clip)) continue
      const own = applies(t.id, clip.id)
      const pair = t.kind === 'audio' && clip.pairId ? pairs.get(clip.pairId) : undefined
      if (!own && !pair) continue
      // A blade cut may leave both pieces with one pair ID. Limit a picture
      // selection to the matching times, even on an unsplit audio lane.
      const ranges =
        own || scope.source === 'track'
          ? [{ start: from, end: to }]
          : pair!
              .map((r) => ({ start: Math.max(from, r.start), end: Math.min(to, r.end) }))
              .filter((r) => r.end > r.start)
      if (!ranges.length) continue
      const asset = assets.get(clip.assetId ?? '')
      if (!asset?.channels) continue
      let source = slots.get(asset.id)
      if (source == null) {
        source = sources.push({ path: asset.uri, fingerprint: asset.fingerprint, kind: asset.kind }) - 1
        slots.set(asset.id, source)
      }
      for (const r of ranges) audible.push({ ...r, clip, asset, lane, source })
    }
  }
  if (!audible.length) throw Error('这里没有可听的原声，请检查选择范围、静音或独听设置')
  audible.sort((a, b) => a.start - b.start)
  const windows: SpeechWindow[] = []
  let count = 0
  function pieces(group: Audible[], from: Tick, to: Tick): AudioPiece[] {
    const lanes = new Map<number, Segment[]>()
    for (const item of group) {
      const low = Math.max(from, item.start),
        high = Math.min(to, item.end)
      if (low >= high) continue
      const parts = lanes.get(item.lane) ?? []
      appendAudio(parts, item.clip, item.asset, item.source, from, low, high)
      lanes.set(item.lane, parts)
    }
    const audio = [...lanes.values()].flat()
    if (audio.length > 64) {
      // Bound open inputs even on heavily cut timelines. Do not split the
      // recognizer at these boundaries, it sees one continuous PCM stream.
      const mid = nearest((from + to) / 2, step)
      if (mid <= from || mid >= to || (lanes.size > 64 && to - from <= step))
        throw Error('同时发声的片段过多，请单独选择人声轨')
      return [...pieces(group, from, mid), ...pieces(group, mid, to)]
    }
    count += audio.length
    if (count > 24000) throw Error('片段较多，请分区间识别')
    return [{ duration: to - from, audio }]
  }
  // Skip large unoccupied gaps without moving following speech. Give each side
  // of a long continuous read one second of context, owned by exactly one side.
  let i = 0
  while (i < audible.length) {
    const first = i
    const left = audible[i].start
    let right = audible[i++].end
    while (i < audible.length && audible[i].start <= right + 8 * T) right = Math.max(right, audible[i++].end)
    const group = audible.slice(first, i)
    let at = left
    while (at < right) {
      const from = at === left ? at : at - T
      const limit = from + 600 * T
      const cut = right <= limit ? right : limit - T
      const to = cut === right ? right : limit
      windows.push({
        start: from,
        duration: to - from,
        keep: { start: at, end: cut },
        pieces: pieces(group, from, to),
      })
      at = cut
    }
  }
  return { fps, sources, windows }
}
