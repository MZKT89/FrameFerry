import { expect, it } from 'vitest'
import {
  captionStyles,
  saveStyle,
  removeStyle,
  readStyles,
  styleKey,
  sameStyle,
} from '../src/core/captionStyles'
import { styleSchema, defaultStyle } from '../src/core/text'
import { addRecognizedCues, captions } from '../src/core/captions'
import { newProject, readProject, writeProject } from '../src/core/project'
import { safePosition, safeText } from '../src/render/reframe'
import { geometry, canvasPoint } from '../src/render/geometry'
import { wrapText } from '../src/render/text'
import { setKey, neutral } from '../src/core/animation'
import { T } from '../src/core/time'

function storage() {
  const db = new Map<string, string>()
  return {
    getItem: (key: string) => db.get(key) ?? null,
    setItem: (key: string, v: string) => {
      db.set(key, v)
    },
  }
}
const next = () => {
  const p = newProject()
  addRecognizedCues(
    p,
    [
      { start: 0, end: T, content: '草稿一' },
      { start: T, end: 2 * T, content: '草稿二' },
    ],
    captionStyles[1].style,
  )
  return p
}
it('五类样式有效，自定义样式不依赖上次会话，工程保存完整参数', () => {
  const store = storage()
  expect(captionStyles.length).toBe(5)
  for (const v of captionStyles) expect(styleSchema.parse(v.style)).toEqual(v.style)
  const p = next()
  const [a, b] = captions(p)
  const s = a.text!.style
  expect(sameStyle(s, captionStyles[1].style)).toBe(true)
  s.lineHeight = 1.5
  s.lineWidth = 47
  expect(b.text!.style.lineWidth).not.toEqual(47)
  const [item] = saveStyle('  落日  ', s, store)
  const restored = readStyles(store)
  expect(restored).toEqual([{ name: '落日', style: s }])
  expect(() => saveStyle(' 落日', defaultStyle, store)).toThrow('同名')
  expect(() => saveStyle('白字黑边', s, store)).toThrow('同名')
  expect(() => saveStyle('留白', s, store)).toThrow('同名')
  expect(() => saveStyle(' ', s, store)).toThrow('名称')
  expect(() => saveStyle('长'.repeat(25), s, store)).toThrow('名称')
  expect(removeStyle(item, store)).toEqual([])
  expect(readStyles(store)).toEqual([])
  expect(captions(readProject(writeProject(p)))[0].text!.style).toEqual(restored[0].style)
})
it('不覆盖损坏的库，不能移除同名但已被其他窗口更新的样式', () => {
  const store = storage()
  const bad = JSON.stringify([{ name: '旧样式', style: { ...defaultStyle, color: 'url(none)' } }])
  store.setItem(styleKey, bad)
  expect(() => saveStyle('落日', defaultStyle, store)).toThrow('保留')
  expect(store.getItem(styleKey)).toBe(bad)
  store.setItem(styleKey, '[]')
  const [item] = saveStyle('早霞', defaultStyle, store)
  expect(() => removeStyle({ ...item, style: { ...defaultStyle, size: 50 } }, store)).toThrow('变更')
  expect(readStyles(store)).toHaveLength(1)
})
it('中英文、换行、表情和长单词按字素折行，尽量避免行首标点与行尾开引号', () => {
  const g = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  const width = (s: string) => Array.from(g.segment(s)).length
  const rows = wrapText('海风穿过，天亮了。\n「你好吗？」\n\n今晚🌅\nFrameFerry👨‍👩‍👧‍👦', 4, width)
  expect(rows.join('')).toBe('海风穿过，天亮了。「你好吗？」今晚🌅FrameFerry👨‍👩‍👧‍👦')
  expect(rows).toContain('')
  expect(rows.every((s) => width(s) <= 4 && !/^[，。？」]|「$/.test(s))).toBe(true)
  expect(wrapText('The sky is blue', 7, width)).toEqual(['The sky', 'is blue'])
  expect(wrapText('e\u0301👩‍🔧👩‍🔧👩‍🔧', 1, width)).toEqual(['e\u0301', '👩‍🔧', '👩‍🔧', '👩‍🔧'])
})
it('横屏、竖屏、方形和旋转后的四角都在安全区内，动画不会被覆盖', () => {
  const p = next(),
    [c] = captions(p)
  for (const [width, height] of [
    [1280, 720],
    [1080, 1920],
    [720, 720],
  ]) {
    const seq = { ...p.sequence, width, height }
    for (const rotation of [0, -14, 90, 181]) {
      c.values = { x: -100, y: 80, rotation, scale: 136 }
      c.spatial = { ...neutral, anchorX: 8, anchorY: 92 }
      const asset = { width: 1100, height: 651 }
      Object.assign(c.values, safePosition(seq, asset, c))
      const box = geometry(seq, asset, c, 0, true)
      for (const u of [0, 1])
        for (const v of [0, 1]) {
          const pt = canvasPoint(box, u, v)
          expect(Math.abs(pt.x - width / 2)).toBeLessThanOrEqual(width * 0.4 + 0.001)
          expect(Math.abs(pt.y - height / 2)).toBeLessThanOrEqual(height * 0.4 + 0.001)
        }
    }
  }
  setKey(c, 'rotation', 0, 3)
  const before = JSON.stringify(c)
  expect(safeText(c, p.sequence)).toBe(false)
  expect(JSON.stringify(c)).toBe(before)
})
