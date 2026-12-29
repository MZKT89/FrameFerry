import { it, expect } from 'vitest'
import { newProject, writeProject, readProject } from '../src/core/project'
import { addRecognizedCues, importCues, insertText, toSrt, parseSrt } from '../src/core/captions'
import {
  cueRows,
  matchText,
  replaceCues,
  replacementPlan,
  shiftCues,
  checkShift,
  activeRow,
} from '../src/core/proofread'
import { defaultText } from '../src/core/text'
import { History } from '../src/core/history'
import { T, frame } from '../src/core/time'

const ms = T / 1000
function setup() {
  const p = newProject()
  const { ids } = importCues(p, [
    { start: 501 * ms, end: 1001 * ms, content: '[A.] 上海 [a.] 🌊' },
    { start: 1501 * ms, end: 2501 * ms, content: '[a.] 上海' },
    { start: 3501 * ms, end: 4901 * ms, content: '蓝色的海' },
  ])
  return { p, ids }
}
it('按字面匹配中英文、正则特殊字符和替换占位符，不误改标题', () => {
  const { p, ids } = setup()
  const title = { ...defaultText('title'), content: '[A.] 上海' }
  insertText(p, title, 7 * T)
  const plan = replacementPlan(cueRows(p), '[a.]', '$&')
  expect(plan.count).toBe(3)
  expect(plan.changes.size).toBe(2)
  expect(matchText('[a.]').test('aX')).toBe(false)
  expect(replaceCues(p, [ids[0]], '[a.]', '$&')).toBe(1)
  expect(cueRows(p)[0].clip.text?.content).toBe('$& 上海 $& 🌊')
  expect(cueRows(p)[1].clip.text?.content).toBe('[a.] 上海')
  expect(title.content).toBe('[A.] 上海')
  expect(() => replaceCues(p, ids, '蓝色的海', '')).toThrow(/空白/)
  expect(() => replaceCues(p, ids, '上海', '杨'.repeat(4096))).toThrow(/4096/)
})
it('单步平移保留毫秒偏移和时长，SRT 与工程撤销重做后往返', () => {
  const { p, ids } = setup(),
    history = new History()
  const before = parseSrt(toSrt(p))
  const after = history.commit(p, '提前', (d) => shiftCues(d, ids, -201 * ms))
  const text = toSrt(after)
  expect(parseSrt(text)).toEqual(
    before.map((c) => ({ ...c, start: c.start - 201 * ms, end: c.end - 201 * ms })),
  )
  expect(toSrt(readProject(writeProject(after)))).toBe(text)
  const orig = history.undo(after)
  expect(orig).toEqual(p)
  expect(history.redo(orig)).toEqual(after)
  expect(cueRows(after)[0].clip.duration).toBe(500 * ms)
})
it('越过起点、碰撞、联动和锁轨都不会留下部分改动', () => {
  const { p, ids } = setup()
  const original = writeProject(p)
  expect(() => shiftCues(p, [ids[0]], -T)).toThrow(/起点/)
  expect(() => shiftCues(p, [ids[0], ids[1]], T + 1)).toThrow(/重叠/)
  expect(() => shiftCues(p, [ids[0]], Number.NaN)).toThrow()
  expect(() => shiftCues(p, [ids[0]], 360000 * T)).toThrow()
  expect(writeProject(p)).toEqual(original)
  const rows = cueRows(p)
  rows[0].clip.linkId = rows[1].clip.linkId = 'pair'
  expect(() => checkShift(p, [ids[0]], ms)).toThrow(/联动/)
  checkShift(p, [ids[0], ids[1]], ms)
  rows[0].track.locked = true
  const locked = writeProject(p)
  expect(() => replaceCues(p, ids, '上海', '广州')).toThrow(/锁定/)
  expect(() => shiftCues(p, ids, ms)).toThrow(/锁定/)
  expect(writeProject(p)).toEqual(locked)
})
it('独立字幕轨与已有同一时间字幕共存，播放跟随重合的短行并回到长行', () => {
  const { p } = setup()
  const history = new History()
  const next = history.commit(p, '新增', (q) => {
    addRecognizedCues(q, [{ start: 0, end: 6 * T, content: '长句' }])
  })
  expect(next.tracks.length).toBe(p.tracks.length + 1)
  const rows = cueRows(next)
  expect(activeRow(rows, 600 * ms)).toBe(1)
  expect(activeRow(rows, 1300 * ms)).toBe(0)
  expect(activeRow(rows, 6 * T)).toBe(-1)
  expect(history.undo(next)).toEqual(p)
  expect(() => addRecognizedCues(p, [{ start: 0, end: frame(30) + 1, content: '错误' }])).toThrow()
})
it('上万条字幕仍可一次定位、批量处理和检查重叠', () => {
  const p = newProject()
  const clips = Array.from({ length: 10000 }, (_, i) => ({
    start: i * 2 * T,
    end: i * 2 * T + T,
    content: '片段 ' + i,
  }))
  addRecognizedCues(p, clips)
  const rows = cueRows(p),
    keys = rows.map((r) => r.clip.id)
  expect(activeRow(rows, 18974 * T)).toBe(9487)
  expect(replacementPlan(rows, '片段', '口播').count).toBe(10000)
  expect(checkShift(p, keys, frame(30))).toHaveLength(10000)
})
