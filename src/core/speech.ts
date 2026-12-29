import { type Cue } from './captions'
import { type FPS, type Tick, type Range, T, frame, nearest, up, down, clamp } from './time'

export interface SpeechPhrase extends Range {
  text: string
  tokens: [string, Tick, Tick][]
  confidence: number
}
export interface SpeechResult {
  language: string
  keep: Range
  voiced: [Tick, Tick][]
  phrases: SpeechPhrase[]
}
export interface SpeechSettings {
  maxChars: number
  keepPunctuation: boolean
  splitPauses: boolean
}
export interface DraftCue extends Cue {
  confidence: number
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const units = (s: string) => Array.from(segmenter.segment(s), (v) => v.segment)
const width = (text: string) => (/^[\x00-\x7f]$/.test(text) ? 0.54 : 1)
const punctuation = /^[。！？!?，,、；;.…：:]$/u
const hard = /^[。！？!?；;…]$/u
const latin = /[a-z0-9]/i
type Unit = Range & { text: string }

// At the end of a window the decoder can replay whole preceding sentences
// inside a fraction of a second. Require two exact, consecutive matches with
// impossible reading speed. Never suppress a single repeated phrase or reply.
function removeEndEcho(phrases: SpeechPhrase[], end: Tick) {
  const n = phrases.length
  if (n < 4) return phrases
  const [a, b, c, d] = phrases.slice(-4)
  if (
    b.end <= c.start &&
    c.start >= end - 0.5 * T &&
    d.end <= end &&
    b.end - a.start >= 2 * T &&
    a.text === c.text &&
    b.text === d.text &&
    (a.text + b.text).replace(/[^\p{L}\p{N}]/gu, '').length >= 16
  )
    return phrases.slice(0, -2)
  return phrases
}

// Whisper can round an inter-phrase boundary into the preceding or following
// utterance. Consume a nearby acoustic pause once, before looking for further
// cuts inside either phrase. Keep the original times for overlap ownership.
function alignPauses(phrases: SpeechPhrase[], voiced: [Tick, Tick][], lo: Tick, hi: Tick) {
  const times = phrases.map(({ start, end }) => ({ start, end }))
  let gap = 1
  const center = (i: number) => (voiced[i - 1][1] + voiced[i][0]) / 2
  for (let i = 1; i < phrases.length && gap < voiced.length; i++) {
    const left = phrases[i - 1],
      right = phrases[i]
    if (left.start < lo || right.end > hi || Math.abs(left.end - right.start) > 2 * T) continue
    const pivot = (left.end + right.start) / 2
    while (gap + 1 < voiced.length && Math.abs(center(gap + 1) - pivot) < Math.abs(center(gap) - pivot)) gap++
    const end = voiced[gap - 1][1],
      start = voiced[gap][0]
    // Never move across a long silence or absorb a short reply.
    const margin = Math.min(1.2 * T, (left.end - left.start) / 3, (right.end - right.start) / 3)
    if (
      (start !== end && start - end < 0.12 * T) ||
      Math.max(Math.abs(left.end - end), Math.abs(right.start - start)) > margin
    )
      continue
    times[i - 1].end = end
    times[i].start = start
    gap++
  }
  return times
}

function timedUnits(phrase: SpeechPhrase): Unit[] {
  let cursor = phrase.start
  const groups =
    phrase.tokens.length &&
    phrase.tokens
      .map((t) => t[0])
      .join('')
      .trim() === phrase.text.trim() &&
    phrase.tokens.every(([, a, b]) => a <= b && a >= phrase.start && b <= phrase.end)
      ? phrase.tokens
      : [[phrase.text, phrase.start, phrase.end] as [string, number, number]]
  return groups.flatMap(([text, begin, finish]) => {
    const chars = units(text)
    const start = Math.max(cursor, begin),
      end = Math.max(start, finish)
    cursor = end
    return chars.map((text, i) => ({
      text,
      start: start + ((end - start) * i) / chars.length,
      end: start + ((end - start) * (i + 1)) / chars.length,
    }))
  })
}
const words = new Intl.Segmenter('zh', { granularity: 'word' })
function breakScore(u: Unit[], i: number, edges: Set<number>) {
  const prev = u[i - 1]?.text ?? '',
    next = u[i]?.text ?? ''
  if (!next) return 4
  if (punctuation.test(next)) return -4
  if (prev === '.' && /\d/.test(next)) return -3
  if (hard.test(prev) || prev === '.') return 4
  if (punctuation.test(prev)) return 3
  if (/\s/.test(prev) || /\s/.test(next)) return 2
  if (latin.test(prev) && latin.test(next)) return -2
  return edges.has(i) ? 1 : -1
}
interface Boundary {
  index: number
  end: Tick
  next: Tick
}
function boundaries(u: Unit[], ranges: [number, number][], options: SpeechSettings): Boundary[] {
  const gaps = new Map<number, Boundary>()
  const text = u.map((v) => v.text).join('')
  const breaks = new Set(Array.from(words.segment(text), (v) => v.index))
  const edges = new Set<number>()
  let offset = 0
  for (const [i, v] of u.entries()) {
    if (breaks.has(offset)) edges.add(i)
    offset += v.text.length
  }
  const scores = [0]
  const sizes = [0]
  for (let i = 1; i <= u.length; i++) {
    scores.push(breakScore(u, i, edges))
    sizes.push(sizes[i - 1] + width(u[i - 1].text))
  }
  if (options.splitPauses) {
    // Long decoder segments accumulate timing error. Let an adjacent comma or
    // sentence ending win over a word edge when it still fits this pause.
    const slack = clamp((u.at(-1)!.end - u[0].start) * 0.18, 1.25 * T, 2 * T)
    let previous = 0
    for (let g = 1; g < ranges.length; g++) {
      const end = ranges[g - 1][1],
        next = ranges[g][0]
      // Touching activity spans mark an edit with no intervening silence.
      // Do not turn an edit close to a phrase edge into a one-frame cue.
      const edit = next === end
      if (edit ? Math.min(end - ranges[g - 1][0], ranges[g][1] - next) < 0.6 * T : next - end < 0.12 * T)
        continue
      const target = (end + next) / 2
      let cost = Infinity,
        index = -1,
        comma = -1
      for (let j = previous + 1; j < u.length; j++) {
        const t = (u[j - 1].end + u[j].start) / 2
        if (t > target + slack) break
        const score = scores[j]
        if (score < 0 || Math.abs(t - target) > (edit || score >= 3 ? slack : 0.8 * T)) continue
        // Without punctuation at a source jump, token timestamps can stretch
        // across both takes. Choose a nearby word edge that balances reading pace.
        const time =
          edit && score < 3 ? u[0].start + ((u.at(-1)!.end - u[0].start) * sizes[j]) / sizes[u.length] : t
        // Prefer keeping a short introductory clause between two commas
        // with the following sentence instead of dangling on the previous cue.
        const lead = score === 3 && comma > 0 && j - comma <= 3
        if (score === 3) comma = j
        const distance =
          Math.abs(time - target) - (score >= 3 ? slack : 0) - score * 0.08 * T + (lead ? T : 0)
        if (distance < cost) {
          cost = distance
          index = j
        }
      }
      if (index > 0) {
        gaps.set(index, { index, end, next })
        previous = index
      }
    }
  }
  const out: Boundary[] = []
  let at = 0,
    stop = 0
  while (at < u.length) {
    // Balance the part before the next real pause or sentence ending. Filling
    // the first caption to its limit can leave one word flashing on its own.
    if (at >= stop) {
      stop = at + 1
      while (stop < u.length && !gaps.has(stop) && !(scores[stop] === 4 && sizes[stop] - sizes[at] >= 2))
        stop++
    }
    const remaining = sizes[stop] - sizes[at]
    const duration = u[stop - 1].end - u[at].start
    const parts = Math.max(1, Math.ceil(remaining / options.maxChars), Math.ceil(duration / (7 * T)))
    const target = remaining / parts
    let cut = at + 1,
      best = at,
      score = -Infinity
    for (let i = at + 1; i <= stop; i++) {
      const item = u[i - 1]
      const span = sizes[i] - sizes[at]
      if (i > at + 1 && span > options.maxChars + 1e-6 && !punctuation.test(item.text)) {
        if (best > at) cut = best
        break
      }
      cut = i
      if (i === stop) break
      const value = scores[i]
      if (value < 0) continue
      const brief = Math.min(item.end - u[at].start, u[stop - 1].end - u[i].start) < 0.8 * T
      const weight = value - (Math.abs(span - target) / target) * 3 - (brief ? 4 : 0)
      if (weight > score) {
        best = i
        score = weight
      }
      if (item.end - u[at].start >= 7 * T) {
        cut = best
        break
      }
    }
    const time = u[cut - 1].end
    out.push(gaps.get(cut) ?? { index: cut, end: time, next: Math.max(time, u[cut]?.start ?? time) })
    at = cut
  }
  return out
}

export function speechCues(results: SpeechResult[], fps: FPS, options: SpeechSettings): DraftCue[] {
  if (!Number.isInteger(options.maxChars) || options.maxChars < 4 || options.maxChars > 60)
    throw Error('请将每句长度设置在 4 至 60 个汉字之间')
  const step = frame(fps),
    out: DraftCue[] = []
  for (const { keep, voiced, phrases: raw } of results) {
    const phrases = removeEndEcho(raw, keep.end)
    const lo = up(keep.start, step),
      hi = down(keep.end, step)
    if (hi - lo < step) continue
    let index = 0
    const times = options.splitPauses ? alignPauses(phrases, voiced, lo, hi) : phrases
    for (const [i, phrase] of phrases.entries()) {
      if (phrase.end <= keep.start || phrase.start >= keep.end) continue
      const u = timedUnits(phrase).filter((v) => {
        const mid = (v.start + v.end) / 2
        return mid >= keep.start && (mid < keep.end || (mid === keep.end && phrase.end === keep.end))
      })
      if (!u.length) continue
      const aligned = times[i]
      if (aligned.start !== phrase.start || aligned.end !== phrase.end) {
        const scale = (aligned.end - aligned.start) / (phrase.end - phrase.start)
        for (const unit of u) {
          unit.start = aligned.start + (unit.start - phrase.start) * scale
          unit.end = aligned.start + (unit.end - phrase.start) * scale
        }
      }
      while (index < voiced.length && voiced[index][1] <= aligned.start) index++
      const speech: [number, number][] = []
      for (let j = index; j < voiced.length && voiced[j][0] < aligned.end; j++) {
        const a = Math.max(aligned.start, voiced[j][0], lo)
        const b = Math.min(aligned.end, voiced[j][1], hi)
        if (b > a) speech.push([a, b])
      }
      if (!speech.length) continue
      const cuts = boundaries(u, speech, options)
      let cursor = 0,
        from = speech[0][0]
      for (const boundary of cuts) {
        let content = u
          .slice(cursor, boundary.index)
          .map((ch) => ch.text)
          .join('')
          .trim()
          .replace(/([\u3400-\u9fff]) +(?=[\u3400-\u9fff])/gu, '$1')
        if (options.keepPunctuation)
          content = content.replace(
            /([\u3400-\u9fff])([,?!;:])/gu,
            (_, word, mark) => word + '，？！；：'[',?!;:'.indexOf(mark)],
          )
        if (!options.keepPunctuation)
          content = content
            .replace(/([。，！？、；：…]|[.!?,;:](?![0-9]))+/gu, ' ')
            .replace(/\s+/gu, ' ')
            .replace(/([\u3400-\u9fff]) +(?=[\u3400-\u9fff])/gu, '$1')
            .trim()
        const prev = out.at(-1)
        const start = Math.max(lo, prev?.end ?? 0, nearest(from, step))
        const to = boundary.index === u.length ? speech.at(-1)![1] : boundary.end
        const end = clamp(nearest(to, step), start + step, hi)
        if (content && start < hi && end > start && /[\p{L}\p{N}]/u.test(content)) {
          out.push({ content, start, end, confidence: phrase.confidence })
        } else if (content && prev && prev.end === hi && start >= hi && prev.start >= lo) {
          // Very short overlaps can have fewer frames than legal cuts.
          prev.content += (latin.test(prev.content.slice(-1)) && latin.test(content[0]) ? ' ' : '') + content
        }
        from = boundary.next
        cursor = boundary.index
      }
    }
  }
  if (out.length > 20000) throw Error('识别结果超过 20000 条，请缩短识别范围')
  return out
}
