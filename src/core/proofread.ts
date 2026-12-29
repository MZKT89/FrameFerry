import { type Clip, type Project, type Track, endOf } from './project'
import { writable, linked } from './edit'
import { type Tick, T } from './time'

export interface CueRow {
  clip: Clip
  track: Track
  index: number
  through: Tick
}

/** Index once per edit, even when several tracks contain overlapping speech. */
export function cueRows(p: Project): CueRow[] {
  const rows: CueRow[] = []
  for (const track of p.tracks)
    if (track.kind === 'caption') {
      for (const clip of track.clips)
        if (clip.text?.role === 'subtitle') rows.push({ track, clip, index: 0, through: 0 })
    }
  rows.sort((a, b) => a.clip.start - b.clip.start)
  let through = 0
  rows.forEach((r, i) => {
    r.index = i
    r.through = through = Math.max(through, endOf(r.clip))
  })
  return rows
}

export function matchText(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
}

export function replacementPlan(rows: CueRow[], query: string, replacement: string) {
  const changes = new Map<string, string>()
  let count = 0
  if (!query || !rows.length) return { count, changes }
  if (replacement.includes('\0')) throw Error('替换内容含无效字符')
  const pattern = new RegExp(matchText(query).source, 'giu')
  for (const { clip, track } of rows) {
    const text = clip.text!.content
    let result = '',
      last = 0
    for (const match of text.matchAll(pattern)) {
      result += text.slice(last, match.index) + replacement
      if (result.length > 4096) throw Error('替换后单条字幕超过 4096 字')
      last = match.index! + match[0].length
      count++
    }
    if (!last) continue
    result += text.slice(last)
    if (result === text) continue
    writable(track)
    if (!result.trim()) throw Error('替换会产生空白字幕，请调整替换内容')
    if (result.length > 4096) throw Error('替换后单条字幕超过 4096 字')
    changes.set(clip.id, result)
  }
  return { count, changes }
}

function targets(p: Project, ids: Set<string>) {
  const rows = cueRows(p).filter((row) => ids.has(row.clip.id))
  if (!ids.size || rows.length !== ids.size) throw Error('所选字幕已变化，请重新选择')
  for (const row of rows) writable(row.track)
  return rows
}

export function replaceCues(p: Project, keys: string[], query: string, value: string) {
  const rows = targets(p, new Set(keys))
  const { changes } = replacementPlan(rows, query, value)
  for (const { clip } of rows) {
    const content = changes.get(clip.id)
    if (content != null) clip.text!.content = content
  }
  return changes.size
}

/** Validate the entire operation before changing a single cue. Keep imported
 * sub-frame offsets intact and never silently ripple music, video or titles. */
export function checkShift(p: Project, keys: string[], delta: Tick) {
  if (!Number.isSafeInteger(delta) || !delta) throw Error('请输入非零的整数偏移量')
  const ids = new Set(keys)
  const rows = targets(p, ids)
  if (linked(p, keys).length !== ids.size) throw Error('字幕已与其他片段联动，请先取消联动或选择整组字幕')
  for (const track of new Set(rows.map((r) => r.track))) {
    let end = 0
    for (const clip of track.clips) {
      const start = clip.start + (ids.has(clip.id) ? delta : 0)
      if (start < 0) throw Error('提前后将越过时间线起点')
      if (start < end) throw Error('将与「' + track.name + '」上的其他文字重叠或交换顺序')
      end = start + clip.duration
      if (end > 360000 * T) throw Error('调整后将超出时间线上限')
    }
  }
  return rows
}

export function shiftCues(p: Project, keys: string[], delta: Tick) {
  const rows = checkShift(p, keys, delta)
  for (const { clip } of rows) clip.start += delta
}

export function activeRow(rows: CueRow[], time: Tick) {
  let low = 0,
    high = rows.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (rows[mid].clip.start <= time) low = mid + 1
    else high = mid
  }
  for (let i = low - 1; i >= 0 && rows[i].through > time; i--) {
    if (endOf(rows[i].clip) > time) return i
  }
  return -1
}
