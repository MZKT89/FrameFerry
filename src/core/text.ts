import { z } from 'zod'

const color = z.string().regex(/^#[\da-f]{6}$/i)
export const styleSchema = z.object({
  family: z.enum(['sans', 'serif', 'round', 'mono']),
  size: z.number().min(12).max(320),
  bold: z.boolean(),
  italic: z.boolean(),
  color,
  align: z.enum(['left', 'center', 'right']),
  lineHeight: z.number().min(0.9).max(3),
  lineWidth: z.number().min(10).max(100),
  outline: color,
  stroke: z.number().min(0).max(32),
  shadow: z.number().min(0).max(80),
  background: color,
  bgOpacity: z.number().min(0).max(100),
  radius: z.number().min(0).max(100),
})
export const textSchema = z.object({
  role: z.enum(['subtitle', 'title', 'body']),
  content: z.string().max(4096),
  style: styleSchema,
})
export type TextStyle = z.infer<typeof styleSchema>
export type TextRun = z.infer<typeof textSchema>
export type Role = TextRun['role']
export const fonts = { sans: '系统黑体', serif: '宋体', round: '圆体', mono: '等宽' }
export const faces = {
  sans: '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  serif: '"Songti SC", "SimSun", "Noto Serif CJK SC", serif',
  round: '"Hiragino Maru Gothic ProN", "Yuanti SC", "PingFang SC", sans-serif',
  mono: 'Menlo, Consolas, "PingFang SC", monospace',
}
export const defaultStyle: TextStyle = {
  family: 'sans',
  size: 58,
  bold: true,
  italic: false,
  color: '#ffffff',
  align: 'center',
  lineHeight: 1.24,
  lineWidth: 88,
  outline: '#0d1118',
  stroke: 4,
  shadow: 5,
  background: '#101216',
  bgOpacity: 0,
  radius: 12,
}
export const templates = [
  {
    name: '留白',
    sample: '清晨的光',
    role: 'title',
    style: { ...defaultStyle, size: 130, stroke: 0, shadow: 16 },
  },
  {
    name: '松石',
    sample: '沿途所见',
    role: 'title',
    style: {
      ...defaultStyle,
      size: 90,
      stroke: 0,
      shadow: 0,
      color: '#102521',
      background: '#79efd4',
      bgOpacity: 100,
      radius: 8,
    },
  },
  {
    name: '书页',
    sample: '写给远方的一封信',
    role: 'body',
    style: {
      ...defaultStyle,
      size: 68,
      family: 'serif',
      bold: false,
      stroke: 0,
      shadow: 0,
      color: '#ffe8c4',
      background: '#191613',
      bgOpacity: 78,
      radius: 4,
    },
  },
] satisfies { name: string; sample: string; role: Role; style: TextStyle }[]
export function defaultText(role: Role): TextRun {
  const content = { title: '输入标题', body: '输入正文', subtitle: '输入字幕' }[role]
  const style = { ...defaultStyle }
  if (role === 'title') Object.assign(style, { size: 110, stroke: 0, shadow: 12 })
  if (role === 'body') Object.assign(style, { size: 64, bold: false, stroke: 0, shadow: 8 })
  return { role, content, style }
}
