import type { Clip, Sequence, Project } from '../core/project'
import { reframe, canAlign, type Layout } from '../core/reframe'
import { measureTextRun } from './text'
import { geometry, type Size } from './geometry'

/** Fit the complete glyph plane, including the stroke, shadow and background.
 * Geometry also takes rotation and an off-centre pivot into account. */
export function safePosition(seq: Sequence, bitmap: Size, c?: Clip) {
  const g = geometry(seq, bitmap, c, 0, true)
  const w = Math.abs(g.w * g.cos) + Math.abs(g.h * g.sin)
  const h = Math.abs(g.h * g.cos) + Math.abs(g.w * g.sin)
  const factor = Math.min(1, (seq.width * 0.8) / w, (seq.height * 0.8) / h)
  const scale = Math.max(1, (c?.values?.scale ?? 100) * factor)
  const final = c ? geometry(seq, bitmap, { ...c, values: { ...c.values, scale } }, 0, true) : undefined
  const extent = (h * factor) / 2
  const x = (c?.values?.x ?? 0) + (seq.width / 2 - (final?.cx ?? seq.width / 2))
  const y =
    (c?.values?.y ?? 0) +
    Math.min(seq.height * 0.83, seq.height * 0.9 - extent) -
    (final?.cy ?? seq.height / 2)
  return { x: +x.toFixed(3), y: +y.toFixed(3), scale }
}

export function safeText(c: Clip, seq: Sequence) {
  if (!canAlign(c)) return false
  const next = safePosition(seq, measureTextRun(c.text!, seq), c)
  c.values = { ...c.values, ...next }
  return true
}

export const applyLayout = (p: Project, settings: Layout) => reframe(p, settings, safeText)
