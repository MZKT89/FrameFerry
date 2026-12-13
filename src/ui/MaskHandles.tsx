import { useRef } from 'react'
import { type OfKind } from '../core/effects'
import { type Clip } from '../core/project'
import { clamp } from '../core/time'
import type { Geometry } from '../render/geometry'
import { editor as E, useEditor } from '../editor'
import { pointerSession } from './gestures'

type Mask = OfKind<'mask'>
type Tool = 'center' | 'width' | 'height' | 'rotate'
export function MaskHandles({ clip, box: g, factor }: { clip: Clip; box: Geometry; factor: number }) {
  const group = useRef<SVGGElement>(null),
    base = useRef<SVGGElement>(null)
  const { effectId, inspectorTab, selected } = useEditor()
  if (inspectorTab !== 'fx' || selected[0] !== clip.id || !clip.effects || clip.bypass || effectId === '')
    return null
  const m = clip.effects.find((e) => e.id === effectId) ?? clip.effects.at(-1)
  if (!m || m.kind !== 'mask' || !m.enabled) return null
  const [u, v, uw, vh] = g.crop
  const x = ((m.x / 100 - u) / uw - 0.5) * g.w,
    y = ((m.y / 100 - v) / vh - 0.5) * g.h
  const sx = Math.sign(uw),
    sy = Math.sign(vh)
  const w = Math.abs(g.w / uw),
    h = Math.abs(g.h / vh)
  const rx = (w * m.width) / 200,
    ry = (h * m.height) / 200,
    r = 5 / factor
  function start(event: React.PointerEvent<SVGElement>, tool: Tool, mask: Mask) {
    event.stopPropagation()
    const frame = base.current!.getScreenCTM()!.inverse()
    const position = group.current!.getScreenCTM()!.inverse()
    const point = (e: { clientX: number; clientY: number }) =>
      new DOMPoint(e.clientX, e.clientY).matrixTransform(tool === 'center' ? frame : position)
    const from = point(event)
    let delta: Partial<Mask> = {}
    const update = (live: boolean) =>
      E.updateClips(
        '调整蒙版',
        (item) => {
          const current = item.effects?.find((e) => e.id === mask.id)
          if (current?.kind === 'mask') Object.assign(current, delta)
        },
        live,
        [clip.id],
      )
    const bound = (n: number, min = 1, max = 200) => +clamp(n, min, max).toFixed(2)
    pointerSession(
      event,
      (e) => {
        const pt = point(e)
        if (tool === 'center') {
          const dx = ((pt.x - from.x) / w) * sx * 100,
            dy = ((pt.y - from.y) / h) * sy * 100
          let a = bound(mask.x + dx, -50, 150),
            b = bound(mask.y + dy, -50, 150)
          if (!e.altKey && Math.abs(a - 50) * w * factor < 300) a = 50
          if (!e.altKey && Math.abs(b - 50) * h * factor < 300) b = 50
          delta = { x: a, y: b }
        } else if (tool === 'rotate') {
          const angle = Math.atan2(pt.y, pt.x) - Math.atan2(from.y, from.x)
          let theta = mask.angle + (angle * 180) / Math.PI
          if (theta > 360) theta -= 360
          if (theta < -360) theta += 360
          delta = { angle: bound(e.shiftKey ? Math.round(theta / 15) * 15 : theta, -360, 360) }
        } else {
          const newWidth = bound((Math.abs(pt.x) * 200) / w),
            newHeight = bound((Math.abs(pt.y) * 200) / h)
          if (e.shiftKey) {
            const multiplier = tool === 'width' ? newWidth / mask.width : newHeight / mask.height
            delta = { width: bound(mask.width * multiplier), height: bound(mask.height * multiplier) }
          } else delta = tool === 'width' ? { width: newWidth } : { height: newHeight }
        }
        update(true)
      },
      () => update(false),
      E.cancelPreview,
    )
  }
  const control = (tool: Tool, x: number, y: number, name: string, i = 0) => (
    <g
      data-mask={tool}
      key={tool + i}
      transform={'translate(' + x + ' ' + y + ')'}
      className="mask-handle"
      style={{ cursor: tool === 'rotate' ? 'grab' : tool === 'width' ? 'ew-resize' : 'ns-resize' }}
      onPointerDown={(e) => start(e, tool, m)}
    >
      <title>{name}</title>
      <circle r={r * 2.3} fill="transparent" />
      <circle r={r} fill="#ffcf70" stroke="#553e14" strokeWidth={1 / factor} />
    </g>
  )
  const shape = {
    className: 'mask-interior',
    stroke: '#ffcd72',
    strokeWidth: 1.5 / factor,
    strokeDasharray: 4 / factor + ' ' + 3 / factor,
    fill: 'transparent',
    onPointerDown: (e: React.PointerEvent<SVGElement>) => start(e, 'center', m),
    'data-mask': 'center',
  }
  return (
    <g ref={base}>
      <g
        transform={'translate(' + x + ' ' + y + ') scale(' + sx + ' ' + sy + ') rotate(' + m.angle + ')'}
        ref={group}
      >
        {m.shape === 'rect' ? (
          <rect {...shape} width={rx * 2} height={ry * 2} x={-rx} y={-ry} />
        ) : (
          <ellipse {...shape} rx={rx} ry={ry} />
        )}
        <path
          stroke="#ffcd72"
          strokeWidth={1 / factor}
          d={'M0 ' + -ry + 'v' + -5 * r + ' M' + -r * 1.5 + ' 0h' + r * 3 + ' M0 ' + -r * 1.5 + 'v' + r * 3}
        />
        {[-1, 1].map((i) => control('width', rx * i, 0, '调整蒙版宽度', i))}
        {[-1, 1].map((i) => control('height', 0, ry * i, '调整蒙版高度', i))}
        {control('rotate', 0, -ry - 5 * r, '旋转蒙版')}
      </g>
    </g>
  )
}
