import { type Clip, type Project, type Track, endOf, findClip, id } from './project'
import { writable, place, canPlace } from './edit'
import { addTrack } from './tracks'
import { type TextRun, type TextStyle, defaultText } from './text'
import { type Tick, T, frame, nearest, clamp, pad, up } from './time'
import { shiftedKeys } from './animation'

export interface Cue {
  start: Tick
  end: Tick
  content: string
}
const ms = T / 1000
const stamp = /^(\d{1,2}):([0-5]\d):([0-5]\d)[,.](\d{1,3})$/
function parseStamp(s: string) {
  const fields = s.trim().match(stamp)
  if (!fields) throw Error('无法识别字幕时码「' + s.slice(0, 24) + '」')
  return ((+fields[1] * 60 + +fields[2]) * 60 + +fields[3]) * T + Number(fields[4].padEnd(3, '0')) * ms
}
export function parseSrt(raw: string): Cue[] {
  const text = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!text || text.includes('\0') || text.includes('\ufffd')) throw Error('请使用非空的 UTF-8 字幕')
  const groups = text.split(/\n[ \t]*\n+/)
  if (groups.length > 20000) throw Error('单次最多导入 20000 条字幕')
  const cues = groups.map((chunk, i) => {
    const rows = chunk.trim().split('\n')
    if (/^\d+$/.test(rows[0]?.trim())) rows.shift()
    const sep = rows
      .shift()
      ?.trim()
      .split(/\s*-->\s*/)
    const bad = () => Error('第 ' + (i + 1) + ' 段字幕无效，检查时间顺序、文字和段落空行')
    if (!sep || sep.length !== 2 || rows.some((s) => s.includes('-->'))) throw bad()
    const start = parseStamp(sep[0]),
      end = parseStamp(sep[1].split(/\s+/)[0])
    const content = rows.join('\n').trim()
    if (start >= end || !content || content.length > 4096) throw bad()
    return { start, end, content }
  })
  return cues.sort((a, b) => a.start - b.start)
}
export function srtStamp(t: Tick) {
  const m = Math.round(t / ms)
  return (
    pad(Math.floor(m / 3600000)) +
    ':' +
    pad(Math.floor(m / 60000) % 60) +
    ':' +
    pad(Math.floor(m / 1000) % 60) +
    ',' +
    pad(m % 1000, 3)
  )
}
export function captions(p: Project, hidden = true) {
  return p.tracks
    .filter((t) => t.kind === 'caption' && (hidden || !t.hidden))
    .flatMap((t) => t.clips.filter((c) => c.text?.role === 'subtitle'))
    .sort((a, b) => a.start - b.start)
}
export function toSrt(p: Project) {
  const cues = captions(p, false).filter((c) => c.text!.content.trim())
  if (!cues.length) throw Error('请先加入字幕或显示字幕轨道')
  return (
    cues
      .map((c, i) =>
        [
          i + 1,
          srtStamp(c.start) + ' --> ' + srtStamp(endOf(c)),
          c.text!.content.trim().replace(/\n[ \t]*\n+/g, '\n'),
        ].join('\n'),
      )
      .join('\n\n') + '\n'
  )
}
function makeClip(p: Project, text: TextRun, start: Tick, duration: Tick): Clip {
  const y = text.role === 'subtitle' ? Math.round(p.sequence.height * 0.365) : 0
  return { id: id(), start, duration, sourceIn: 0, speed: [1, 1], mute: false, text, values: { y } }
}
export function insertText(p: Project, text: TextRun, at: Tick, lane?: string, duration = 3 * T) {
  const c = makeClip(p, text, at, duration)
  const eligible = (t: Track) => t.kind === 'caption' && !t.locked && !t.hidden && canPlace(t, c)
  const track =
    p.tracks.find((t) => t.id === lane && eligible(t)) ?? p.tracks.find(eligible) ?? addTrack(p, 'caption')
  place(track, c)
  return { id: c.id, target: track.id, at }
}
/** Preserve SRT millisecond precision. A simultaneous cue gets its own lane. */
export function importCues(p: Project, cues: Cue[]) {
  const lanes = p.tracks.filter((t) => t.kind === 'caption' && !t.locked && !t.hidden)
  const cursor = new Map<string, number>()
  const inserted: string[] = []
  let first = ''
  for (const { start, end, content } of cues) {
    const c = makeClip(p, { ...defaultText('subtitle'), content }, start, end - start)
    let placed = false
    for (const t of lanes) {
      let j = cursor.get(t.id) ?? 0
      while (t.clips[j] && endOf(t.clips[j]) <= start) j++
      cursor.set(t.id, j)
      if (t.clips[j] && t.clips[j].start < end) continue
      if (t.clips.length >= 50000) throw Error('字幕轨道已满，请分段导入')
      t.clips.splice(j, 0, c)
      first ||= t.id
      placed = true
      break
    }
    if (!placed) {
      const track = addTrack(p, 'caption')
      lanes.push(track)
      track.clips.push(c)
      first ||= track.id
    }
    inserted.push(c.id)
  }
  return { ids: inserted, target: first }
}
export function splitCue(p: Project, key: string, at: Tick, cursor?: number) {
  const item = findClip(p, key)
  if (!item?.clip.text) throw Error('请选择要断句的字幕')
  const { track, index, clip: c } = item
  writable(track)
  const step = frame(p.sequence.fps[0])
  const lo = up(c.start + 1, step),
    hi = endOf(c) - 1
  if (lo > hi || lo + step > endOf(c)) throw Error('片段过短，无法断句')
  const raw = c.text!.content
  const graphemes = Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(raw))
  const relative = at > c.start && at < endOf(c) ? (at - c.start) / c.duration : 0.5
  const boundary =
    cursor && cursor < raw.length
      ? graphemes.find((v) => v.index >= cursor)?.index
      : graphemes[clamp(Math.round(relative * graphemes.length), 1, graphemes.length - 1)]?.index
  if (!boundary) throw Error('请将光标放在要断开的两个字之间')
  const left = raw.slice(0, boundary).trimEnd(),
    right = raw.slice(boundary).trimStart()
  if (!left || !right) throw Error('断句后的两段都需要文字')
  const pos = at >= lo && at <= hi ? at : c.start + (c.duration * boundary) / raw.length
  const when = clamp(nearest(pos, step), lo, Math.floor(hi / step) * step)
  const dt = when - c.start
  const tail: Clip = {
    ...c,
    id: id(),
    start: when,
    duration: c.duration - dt,
    text: { ...c.text!, content: right },
  }
  if (c.keys) tail.keys = shiftedKeys(c, dt)
  c.duration = dt
  c.text = { ...c.text!, content: left }
  track.clips.splice(index + 1, 0, tail)
  return { id: tail.id, at: when }
}
export function mergeCue(p: Project, key: string) {
  const found = findClip(p, key)
  if (!found?.clip.text) throw Error('请先选择字幕')
  const { track, index, clip: c } = found
  writable(track)
  const next = track.clips[index + 1]
  if (!next?.text || next.text.role !== c.text!.role) throw Error('同轨没有相邻的同类文字')
  const value = c.text!.content.trimEnd() + '\n' + next.text.content.trimStart()
  if (value.length > 4096) throw Error('合并后超出单段文字上限')
  c.text = { ...c.text!, content: value }
  c.duration = endOf(next) - c.start
  track.clips.splice(index + 1, 1)
}
export function applyStyle(p: Project, from: string, keys?: string[]) {
  const original = findClip(p, from)?.clip.text
  if (!original) throw Error('找不到样式来源')
  const selected = keys ? new Set(keys) : undefined
  for (const t of p.tracks)
    for (const c of t.clips) {
      if (
        c.id === from ||
        !c.text ||
        (!selected && c.text.role !== 'subtitle') ||
        (selected && !selected.has(c.id))
      )
        continue
      writable(t)
      c.text = { ...c.text, style: { ...original.style } }
    }
}

/** Confirmation creates one new lane even if an empty caption lane is available. */
export function addRecognizedCues(p: Project, cues: Cue[], style?: TextStyle) {
  if (!cues.length || cues.length > 20000) throw Error('请保留 1 至 20000 条字幕')
  const step = frame(p.sequence.fps[0])
  let previous = 0
  const clips = cues.map(({ start, end, content }) => {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start % step ||
      end % step ||
      start < previous ||
      end <= start
    )
      throw Error('识别字幕的时间范围无效')
    const clean = content.trim()
    if (!clean || clean.length > 4096 || clean.includes('\0')) throw Error('请填写空白字幕或删除该行')
    previous = end
    const text = defaultText('subtitle')
    if (style) text.style = { ...style }
    return makeClip(p, { ...text, content: clean }, start, end - start)
  })
  const lane = addTrack(p, 'caption')
  let n = 1
  while (p.tracks.some((t) => t.name === '自动字幕 ' + n)) n++
  lane.name = '自动字幕 ' + n
  lane.clips = clips
  return { target: lane.id, first: clips[0].id }
}
