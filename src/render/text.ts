import type { Layer } from './evaluate'
import { faces, type TextRun } from '../core/text'
import { geometry, type Size } from './geometry'

type Raster = { canvas: HTMLCanvasElement; bytes: number; lines: number }
const cache = new Map<string, Raster>()
let budget = 0
const maxBytes = 24 * 1024 * 1024
const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const glyphs = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
const closing = /^[，。、！？；：”’」』》】）〉…％,.:;!?%\])]/u
const opening = /[“‘「『《【（〈(\[]$/u

/** Keep punctuation attached to its word and split overlong runs on grapheme boundaries. */
export function wrapText(value: string, max: number, width: (s: string) => number, subtitle = true) {
  const lines: string[] = []
  for (const paragraph of value.split('\n')) {
    if (width(paragraph) <= max) {
      lines.push(paragraph.trimEnd())
      continue
    }
    const tokens: string[] = []
    for (const { segment } of words.segment(paragraph)) {
      const last = tokens.length - 1
      if (
        subtitle &&
        last >= 0 &&
        (opening.test(tokens[last]) || (closing.test(segment) && tokens[last].trim()))
      )
        tokens[last] += segment
      else tokens.push(segment)
    }
    let current = ''
    for (const token of tokens) {
      if (width(current + token) <= max) {
        current += token
        continue
      }
      if (current.trimEnd()) lines.push(current.trimEnd())
      current = ''
      if (!token.trim()) continue
      if (width(token) <= max) {
        current = token
        continue
      }
      // URLs, long words and very narrow columns.
      const units = Array.from(glyphs.segment(token), (g) => g.segment)
      for (let i = 0; i < units.length; i++) {
        const char = units[i]
        const pair = subtitle && closing.test(units[i + 1] ?? '') ? char + units[i + 1] : char
        if (current && width(current + pair) > max) {
          lines.push(current)
          current = ''
        }
        current += char
      }
    }
    if (current || !paragraph.trim()) lines.push(current.trimEnd())
  }
  return lines
}

let measuring: CanvasRenderingContext2D | undefined
export function measureTextRun(text: TextRun, size: Size) {
  const { style: s, content } = text
  // Reuse one measuring context when laying out a whole subtitle track.
  measuring ??= document.createElement('canvas').getContext('2d') ?? undefined
  const ctx = measuring
  if (!ctx) throw Error('无法创建文字画布')
  const unit = Math.min(size.width, size.height) / 1080
  const font = (s.italic ? 'italic ' : '') + (s.bold ? '700 ' : '400 ') + s.size + 'px ' + faces[s.family]
  ctx.font = font
  const padX = s.bgOpacity ? s.size * 0.41 : 0,
    padY = s.bgOpacity ? s.size * 0.16 : 0
  const width = Math.max(s.size, ((size.width / unit) * s.lineWidth) / 100 - padX * 2)
  const rows = wrapText(content, width, (r) => ctx.measureText(r).width, text.role === 'subtitle')
  const line = s.size * s.lineHeight
  const padding = Math.ceil(Math.max(s.stroke + 2, s.shadow * 2.5, s.size * (s.italic ? 0.22 : 0.08))) + 2
  const bodyW = Math.max(s.size * 0.5, ...rows.map((r) => ctx.measureText(r).width))
  const rowHeight = Math.max(s.size * 1.2, line)
  const bodyH = text.role === 'subtitle' ? rowHeight + (rows.length - 1) * line : rowHeight * rows.length
  const w = bodyW + padX * 2,
    h = bodyH + padY * 2
  const density = Math.min(
    unit,
    4096 / (w + 2 * padding),
    4096 / (h + 2 * padding),
    (size.height * 0.96) / (h + 2 * padding),
  )
  return {
    width: Math.max(2, Math.ceil((w + padding * 2) * density)),
    height: Math.max(2, Math.ceil((h + padding * 2) * density)),
    w,
    h,
    bodyW,
    font,
    rows,
    line,
    density,
  }
}

/** Rasterize at project resolution once, keep the transparent plane compact.
 * Coordinates in the inspector are defined at a 1080 px short side. */
function rasterize(text: TextRun, size: Size): Raster {
  const { style: s, content } = text
  const { width, height, w, h, bodyW, font, rows, line, density } = measureTextRun(text, size)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法创建文字画布')
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.scale(density, density)
  if (s.bgOpacity && content.trim()) {
    ctx.globalAlpha = s.bgOpacity / 100
    ctx.fillStyle = s.background
    ctx.beginPath()
    ctx.roundRect(-w / 2, -h / 2, w, h, s.radius)
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.font = font
  ctx.textBaseline = 'middle'
  ctx.textAlign = s.align
  ctx.lineJoin = 'round'
  ctx.strokeStyle = s.outline
  ctx.lineWidth = s.stroke * 2
  ctx.fillStyle = s.color
  const x = s.align === 'left' ? -bodyW / 2 : s.align === 'right' ? bodyW / 2 : 0
  for (const [i, row] of rows.entries()) {
    const y = (i - (rows.length - 1) / 2) * line
    if (s.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,.85)'
      ctx.shadowBlur = s.shadow * density
      ctx.shadowOffsetY = s.shadow * 0.54 * density
    }
    if (s.stroke) {
      ctx.strokeText(row, x, y)
      ctx.shadowColor = 'transparent'
    }
    ctx.fillText(row, x, y)
  }
  return { canvas, bytes: 4 * canvas.width * canvas.height, lines: rows.length }
}
export function textRaster(text: TextRun, size: Size) {
  const key = size.width + 'x' + size.height + '/' + JSON.stringify(text)
  let value = cache.get(key)
  if (value) cache.delete(key)
  else {
    value = rasterize(text, size)
    budget += value.bytes
  }
  cache.set(key, value)
  while (cache.size > 1 && (budget > maxBytes || cache.size > 100)) {
    const first = cache.keys().next().value!
    budget -= cache.get(first)!.bytes
    cache.delete(first)
  }
  return value
}
export function clearTextCache() {
  cache.clear()
  budget = 0
}
export function visualBox(layer: Layer) {
  if (layer.asset.kind !== 'text') return layer.box!
  const { canvas } = textRaster(layer.asset.text, layer.canvas)
  return geometry(layer.canvas, canvas, layer.clip, layer.local, true)
}
