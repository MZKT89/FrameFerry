import type { Clip, Sequence, Project } from '../core/project'
import { reframe, type Layout } from '../core/reframe'
import { textRaster } from './text'
import { geometry } from './geometry'

function safeText(c: Clip, seq: Sequence) {
  const { canvas } = textRaster(c.text!, seq)
  const box = () => geometry(seq, canvas, c, 0, true)
  const g = box()
  const w = Math.abs(g.w * g.cos) + Math.abs(g.h * g.sin)
  const h = Math.abs(g.h * g.cos) + Math.abs(g.w * g.sin)
  const factor = Math.min(1, (seq.width * 0.8) / w, (seq.height * 0.8) / h)
  const values = c.values!
  if (factor < 1) values.scale = Math.max(1, (values.scale ?? 100) * factor)
  const final = box()
  const extent = (Math.abs(final.h * final.cos) + Math.abs(final.w * final.sin)) / 2
  values.x = +(values.x! + seq.width / 2 - final.cx).toFixed(3)
  values.y = +(values.y! + Math.min(seq.height * 0.83, seq.height * 0.9 - extent) - final.cy).toFixed(3)
}

export const applyLayout = (p: Project, settings: Layout) => reframe(p, settings, safeText)
