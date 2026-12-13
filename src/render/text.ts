import type { Layer } from './evaluate'
import { faces, type TextRun } from '../core/text'
import { geometry, type Size } from './geometry'

type Raster = { canvas: HTMLCanvasElement; bytes: number; lines: number }
const cache = new Map<string, Raster>()
let budget = 0
const maxBytes = 24 * 1024 * 1024
const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const glyphs = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
function wrap(ctx: CanvasRenderingContext2D, value: string, max: number) {
  const lines: string[] = []
  for (const paragraph of value.split('\n')) {
    let current = ''
    for (const { segment } of words.segment(paragraph)) {
      if (ctx.measureText(current + segment).width <= max) {
        current += segment
        continue
      }
      if (current) {
        lines.push(current.trimEnd())
        current = ''
      }
      if (!segment.trim()) continue
      if (ctx.measureText(segment).width <= max) {
        current = segment
        continue
      }
      for (const g of glyphs.segment(segment)) {
        if (current && ctx.measureText(current + g.segment).width > max) {
          lines.push(current)
          current = ''
        }
        current += g.segment
      }
    }
    lines.push(current.trimEnd())
  }
  return lines
}
/** Rasterize at project resolution once, keep the transparent plane compact.
 * Coordinates in the inspector are defined at a 1080 px short side. */
function rasterize(text: TextRun, size: Size): Raster {
  const { style: s, content } = text
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法创建文字画布')
  const unit = Math.min(size.width, size.height) / 1080
  const font = (s.italic ? 'italic ' : '') + (s.bold ? '700 ' : '400 ') + s.size + 'px ' + faces[s.family]
  ctx.font = font
  const padX = s.bgOpacity ? s.size * 0.41 : 0,
    padY = s.bgOpacity ? s.size * 0.16 : 0
  const width = Math.max(s.size, ((size.width / unit) * s.lineWidth) / 100 - padX * 2)
  const rows = wrap(ctx, content, width)
  const line = s.size * s.lineHeight
  const padding = Math.ceil(Math.max(s.stroke + 2, s.shadow * 2.5, s.size * (s.italic ? 0.22 : 0.08))) + 2
  const bodyW = Math.max(s.size * 0.5, ...rows.map((r) => ctx.measureText(r).width))
  const bodyH = Math.max(s.size * 1.2, line) * rows.length
  const w = bodyW + padX * 2,
    h = bodyH + padY * 2
  const density = Math.min(
    unit,
    4096 / (w + 2 * padding),
    4096 / (h + 2 * padding),
    (size.height * 0.96) / (h + 2 * padding),
  )
  canvas.width = Math.max(2, Math.ceil((w + padding * 2) * density))
  canvas.height = Math.max(2, Math.ceil((h + padding * 2) * density))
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
