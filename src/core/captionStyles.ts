import { z } from 'zod'
import { defaultStyle, styleSchema, templates, type TextStyle } from './text'

export type CaptionStyle = { name: string; style: TextStyle }

function preset(name: string, style: Partial<TextStyle>): CaptionStyle {
  return { name, style: { ...defaultStyle, lineWidth: 78, ...style } }
}
export const captionStyles = [
  preset('白字黑边', { outline: '#06070a', shadow: 2 }),
  preset('黄色重点', { size: 66, color: '#ffdb46', outline: '#140f07', stroke: 5, shadow: 6 }),
  preset('半透明底', { bold: false, size: 56, stroke: 0, shadow: 0, background: '#080d16', bgOpacity: 72 }),
  preset('极简纪录片', {
    family: 'serif',
    bold: false,
    color: '#fffcf1',
    size: 51,
    lineHeight: 1.42,
    stroke: 1,
    shadow: 7,
  }),
  preset('竖屏口播', { size: 82, stroke: 6, shadow: 3, lineHeight: 1.3, lineWidth: 72 }),
]

export const styleKey = 'frameferry.captionStyles.v1'
const styleName = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[^\u0000-\u001f\u007f]+$/)
const listSchema = z.array(z.object({ name: styleName, style: styleSchema })).max(100)
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>

export function readStyles(storage: StoragePort = localStorage): CaptionStyle[] {
  const raw = storage.getItem(styleKey)
  if (raw == null) return []
  try {
    const custom = listSchema.parse(JSON.parse(raw))
    const names = [...captionStyles, ...custom].map((v) => v.name)
    if (new Set(names).size === names.length) return custom
  } catch {
    /* Leave the original data intact. */
  }
  throw Error('无法读取本机样式，已保留原数据')
}

export function saveStyle(name: string, style: TextStyle, storage: StoragePort = localStorage) {
  const validated = styleName.safeParse(name)
  if (!validated.success) throw Error('样式名称需为 1 至 24 个字符')
  const mine = readStyles(storage)
  if ([...captionStyles, ...templates, ...mine].some((v) => v.name === validated.data))
    throw Error('已有同名样式，请换个名称')
  if (mine.length >= 100) throw Error('本机样式已满，请移除不再需要的样式')
  const next = [...mine, { name: validated.data, style: styleSchema.parse(style) }]
  storage.setItem(styleKey, JSON.stringify(next))
  return next
}
export function removeStyle(item: CaptionStyle, storage: StoragePort = localStorage) {
  const current = readStyles(storage)
  const next = current.filter((v) => v.name !== item.name || !sameStyle(v.style, item.style))
  if (next.length === current.length) throw Error('本机样式已变更，请重新打开')
  storage.setItem(styleKey, JSON.stringify(next))
  return next
}

export function sameStyle(a: TextStyle, b: TextStyle) {
  return (Object.keys(defaultStyle) as (keyof TextStyle)[]).every((k) => a[k] === b[k])
}
