import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { newProject, writeProject, readProject, findClip } from '../src/core/project'
import { defaultText, templates } from '../src/core/text'
import { T } from '../src/core/time'
import {
  captions,
  parseSrt,
  toSrt,
  insertText,
  importCues,
  mergeCue,
  splitCue,
  applyStyle,
} from '../src/core/captions'
import { clipAt } from '../src/render/evaluate'
import { History } from '../src/core/history'
const content = readFileSync('fixtures/captions.srt', 'utf8')
describe('UTF-8 字幕', () => {
  it('毫秒、BOM、不同换行和时码小数分隔符往返', () => {
    const raw = '\ufeff1\r\n00:01:03.084  -->   00:01:04,560\r\n北方\r\nNight\r\n'
    const p = newProject()
    importCues(p, parseSrt(raw))
    expect(parseSrt(toSrt(p))).toEqual([{ start: 63084 * 240, end: 64560 * 240, content: '北方\nNight' }])
    expect(readProject(writeProject(p))).toEqual(p)
  })
  it('第二条只在 [87,105) 显示', () => {
    const p = newProject()
    importCues(p, parseSrt(content))
    const clips = p.tracks[0].clips
    expect(clips.length).toBe(3)
    for (let n = 0; n < 180; n++) expect(clipAt(clips, n * 8000) === clips[1]).toBe(n >= 87 && n <= 104)
    expect(toSrt(p).trim()).toEqual(content.trim())
  })
  it('重合区间自动加轨，标题和隐藏字幕不写入 SRT', () => {
    const p = newProject()
    insertText(p, defaultText('title'), 0)
    importCues(p, parseSrt(content))
    importCues(p, parseSrt(content))
    expect(captions(p).length).toBe(6)
    expect(parseSrt(toSrt(p))).toHaveLength(6)
    expect(p.tracks.filter((t) => t.kind === 'caption')).toHaveLength(3)
    p.tracks[0].hidden = true
    expect(parseSrt(toSrt(p)).length).toBeLessThan(6)
    expect(readProject(writeProject(p))).toEqual(p)
  })
  it('保留字素，断句和合并时间不变，模板和样式批量撤销', () => {
    const p = newProject()
    const { id } = insertText(p, { ...defaultText('subtitle'), content: '中🌳文' }, T)
    const split = splitCue(p, id, 2 * T, 2)
    expect(captions(p).map((c) => c.text?.content)).toEqual(['中🌳', '文'])
    expect(findClip(p, split.id)?.clip.start).toBe(2 * T)
    const h = new History()
    for (const template of templates) {
      const next = h.commit(p, '修改样式', (draft) => {
        findClip(draft, id)!.clip.text!.style = template.style
        applyStyle(draft, id)
      })
      expect(captions(next)[1].text!.style).toEqual(template.style)
      expect(readProject(writeProject(next))).toEqual(next)
      expect(h.undo(next)).toEqual(p)
    }
    mergeCue(p, id)
    expect(captions(p)[0].duration).toBe(3 * T)
    expect(captions(p)[0].text!.content).toBe('中🌳\n文')
  })
  it('无效时码、倒置、空白和无效字符会被拒绝', () => {
    for (const s of [
      '',
      '1\nerror',
      '0:00:01,000 --> 0:00:00,999\nx',
      '00:00:05,000 --> 00:00:06,000\n\ufffd',
    ])
      expect(() => parseSrt(s)).toThrow()
  })
})
it('一个词只占一步历史，保存后不合并旧记录', () => {
  const p = newProject()
  insertText(p, defaultText('title'), 0)
  const h = new History()
  const type = (from: typeof p, value: string) =>
    h.commit(
      from,
      '修改文字',
      (q) => {
        q.tracks[0].clips[0].text!.content = value
      },
      'title',
    )
  const next = type(type(p, '帧'), '帧渡')
  h.markSaved()
  const end = type(next, '帧渡视频')
  expect(h.undo(end)).toEqual(next)
  expect(h.dirty).toBe(false)
  expect(h.undo(next)).toEqual(p)
  expect(h.redo(p)).toEqual(next)
})
