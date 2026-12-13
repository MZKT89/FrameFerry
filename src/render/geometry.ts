import { neutral, valueAt } from '../core/animation'
import type { Clip } from '../core/project'
import type { Tick } from '../core/time'

export interface Size {
  width: number
  height: number
}
export function geometry(sequence: Size, asset: Size, c: Clip | undefined, local: Tick, nativeSize = false) {
  const s = c?.spatial ?? neutral
  const x = valueAt(c, 'x', local),
    y = valueAt(c, 'y', local)
  const scale = valueAt(c, 'scale', local) / 100
  const rotation = valueAt(c, 'rotation', local)
  const angle = (rotation * Math.PI) / 180
  const cos = Math.cos(angle),
    sin = Math.sin(angle)
  const u0 = s.left / 100,
    v0 = s.top / 100
  const uw = 1 - u0 - s.right / 100,
    vh = 1 - v0 - s.bottom / 100
  const originalW = asset.width * uw,
    originalH = asset.height * vh
  const ratio = nativeSize
    ? 1
    : (s.fit === 'fill' ? Math.max : Math.min)(sequence.width / originalW, sequence.height / originalH)
  const fittedW = originalW * ratio,
    fittedH = originalH * ratio
  const w = fittedW * scale,
    h = fittedH * scale
  const ax = (s.anchorX / 100 - 0.5) * fittedW,
    ay = (s.anchorY / 100 - 0.5) * fittedH
  const pivotX = sequence.width / 2 + x + ax,
    pivotY = sequence.height / 2 + y + ay
  const cx = pivotX - scale * (cos * ax - sin * ay),
    cy = pivotY - scale * (sin * ax + cos * ay)
  const opacity = valueAt(c, 'opacity', local) / 100
  const crop = [
    s.flipX ? u0 + uw : u0,
    s.flipY ? v0 + vh : v0,
    s.flipX ? -uw : uw,
    s.flipY ? -vh : vh,
  ] as const
  return { cx, cy, w, h, pivotX, pivotY, rotation, cos, sin, crop, opacity }
}
export type Geometry = ReturnType<typeof geometry>
export function localPoint(g: Geometry, x: number, y: number) {
  const dx = x - g.cx,
    dy = y - g.cy
  return { x: (g.cos * dx + g.sin * dy) / g.w + 0.5, y: (g.cos * dy - g.sin * dx) / g.h + 0.5 }
}
export function canvasPoint(g: Geometry, u: number, v: number) {
  const dx = (u - 0.5) * g.w,
    dy = (v - 0.5) * g.h
  return { x: g.cx + g.cos * dx - g.sin * dy, y: g.cy + g.sin * dx + g.cos * dy }
}
