import { MaskHandles } from './MaskHandles'
import { visualBox } from '../render/text'
import { useLayoutEffect, useRef, useState } from 'react'
import { editor as E, useEditor, useDeck } from '../editor'
import { findClip } from '../core/project'
import { clamp } from '../core/time'
import { type Geometry } from '../render/geometry'
import { valueAt, type Values } from '../core/animation'
import { evaluate, type Layer } from '../render/evaluate'
import { pointerSession } from './gestures'

type Tool = 'move' | 'scale' | 'rotate'
export function CanvasControls() {
  const s = useEditor(),
    d = useDeck()
  const svg = useRef<SVGSVGElement>(null)
  const [{ factor, padX, padY }, setViewport] = useState({ factor: 1, padX: 0, padY: 0 })
  const [guide, setGuide] = useState<{ x?: number; y?: number }>({})
  const { width, height } = s.project.sequence
  const picking = s.picking
  useLayoutEffect(() => {
    if (!picking) return
    E.deck.setPicker({ clip: s.selected[0], effect: picking })
    return () => E.deck.setPicker()
  }, [picking, s.selected[0]])
  function sample(e: React.PointerEvent<SVGRectElement>) {
    e.preventDefault()
    e.stopPropagation()
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse())
    try {
      const hex = E.deck.sampleColor(pt.x / width, pt.y / height)
      E.patch({ picking: undefined })
      E.updateClips('从画面取色', (c) => {
        const key = c.effects?.find((v) => v.id === picking)
        if (key?.kind === 'key') key.color = hex
      })
    } catch (error) {
      E.fail(error)
    }
  }
  useLayoutEffect(() => {
    const canvas = svg.current
    if (!canvas) return
    const measure = () => {
      const factor = Math.min(canvas.clientWidth / width, canvas.clientHeight / height) || 1
      setViewport({
        factor,
        padX: (canvas.clientWidth / factor - width) / 2,
        padY: (canvas.clientHeight / factor - height) / 2,
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [width, height, s.source, s.cinema, d.playing, Boolean(E.deck.length), Boolean(d.error)])
  if (s.source || s.cinema || d.playing || d.scrubbing || d.error || !E.deck.length) return null
  const layers = evaluate(s.project, d.time).filter(
    (l) => l.visible && !l.transition && l.box && l.clip && !findClip(s.project, l.id)?.track.locked,
  )
  const radius = 5 / factor,
    stem = 25 / factor
  // Keep the control hit targets visible at the viewport boundary. These
  // coordinates are only used by the interaction overlay, never the renderer.
  function point(g: Geometry, u: number, v: number) {
    const x = g.cx + g.cos * u - g.sin * v,
      y = g.cy + g.sin * u + g.cos * v
    const margin = radius * 1.25
    const dx = clamp(x, margin - padX, width + padX - margin) - x
    const dy = clamp(y, margin - padY, height + padY - margin) - y
    return { x: u + g.cos * dx + g.sin * dy, y: v - g.sin * dx + g.cos * dy, moved: Math.hypot(dx, dy) }
  }
  function drag(e: React.PointerEvent<SVGElement>, layer: Layer, kind: Tool) {
    if (e.button !== 0 || E.s.busy) return
    e.stopPropagation()
    const c = layer.clip!,
      g = visualBox(layer)
    const target = findClip(s.project, c.id)?.track.id
    const matrix = svg.current!.getScreenCTM()!.inverse()
    const coord = (event: { clientX: number; clientY: number }) =>
      new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix)
    const from = coord(e)
    const initialX = valueAt(c, 'x', layer.local),
      initialY = valueAt(c, 'y', layer.local)
    const scale = valueAt(c, 'scale', layer.local)
    const distance = (pt: DOMPoint) => Math.hypot(pt.x - g.pivotX, pt.y - g.pivotY)
    const angle = (pt: DOMPoint) => Math.atan2(pt.y - g.pivotY, pt.x - g.pivotX)
    E.select([c.id], target)
    let values: Values = {}
    const guides: { x?: number; y?: number } = {}
    const edgeX = (Math.abs(g.cos) * g.w + Math.abs(g.sin) * g.h) / 2
    const edgeY = (Math.abs(g.sin) * g.w + Math.abs(g.cos) * g.h) / 2
    const snap = (axis: 'x' | 'y', point: number, edge: number, total: number, disabled: boolean) => {
      delete guides[axis]
      if (!disabled)
        for (const [distance, value] of [
          [total / 2, total / 2],
          [edge, 0],
          [total - edge, total],
        ]) {
          if (Math.abs(point - distance) * factor <= 5) {
            guides[axis] = value
            return distance
          }
        }
      return point
    }
    pointerSession(
      e,
      (event) => {
        const current = coord(event)
        if (kind === 'move') {
          let dx = current.x - from.x,
            dy = current.y - from.y
          if (event.shiftKey) {
            if (Math.abs(dx) > Math.abs(dy)) dy = 0
            else dx = 0
          }
          const x = snap('x', g.cx + dx, edgeX, width, event.altKey)
          const y = snap('y', g.cy + dy, edgeY, height, event.altKey)
          values = { x: +(initialX + x - g.cx).toFixed(2), y: +(initialY + y - g.cy).toFixed(2) }
          setGuide({ ...guides })
        } else if (kind === 'scale') {
          const v = (scale * distance(current)) / Math.max(1, distance(from))
          values = { scale: event.shiftKey ? Math.round(v / 5) * 5 : +v.toFixed(2) }
        } else {
          let delta = ((angle(current) - angle(from)) * 180) / Math.PI
          if (delta > 180) delta -= 360
          if (delta < -180) delta += 360
          const degrees = g.rotation + delta
          values = { rotation: event.shiftKey ? Math.round(degrees / 15) * 15 : +degrees.toFixed(2) }
        }
        E.adjust(values, true, [c.id])
      },
      () => {
        setGuide({})
        E.adjust(values, false, [c.id])
      },
      () => {
        setGuide({})
        E.cancelPreview()
      },
    )
  }
  return (
    <svg
      className="canvas-controls"
      ref={svg}
      viewBox={'0 0 ' + width + ' ' + height}
      aria-label="画面直接编辑"
    >
      {layers.map((layer) => {
        const g = visualBox(layer),
          active = s.selected.includes(layer.id),
          w = g.w,
          h = g.h
        const outer = point(g, 0, -h / 2 - stem)
        const knob = outer.moved > radius ? point(g, 0, -h / 2 + stem) : outer
        return (
          <g key={layer.id} transform={'translate(' + g.cx + ' ' + g.cy + ') rotate(' + g.rotation + ')'}>
            <rect
              className="layer-hit"
              data-layer={layer.id}
              x={-w / 2}
              y={-h / 2}
              width={w}
              height={h}
              fill="transparent"
              onDoubleClick={(e) => {
                if (layer.clip?.text) {
                  e.stopPropagation()
                  E.editText(layer.id)
                }
              }}
              onPointerDown={(e) => drag(e, layer, 'move')}
            />
            {active && (
              <>
                <rect
                  className="outline"
                  x={-w / 2}
                  y={-h / 2}
                  width={w}
                  height={h}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                />
                {[
                  [-1, -1],
                  [1, -1],
                  [1, 1],
                  [-1, 1],
                ].map(([x, y], i) => {
                  const pin = point(g, (x * w) / 2, (y * h) / 2)
                  if (pin.moved > Math.min(w, h) * 0.55 + radius * 2) return null
                  return (
                    <g
                      key={i}
                      className="scale-handle"
                      transform={'translate(' + pin.x + ' ' + pin.y + ')'}
                      style={{ cursor: x === y ? 'nwse-resize' : 'nesw-resize' }}
                      onPointerDown={(e) => drag(e, layer, 'scale')}
                    >
                      <circle r={radius * 2.2} fill="transparent" />
                      <rect
                        x={-radius}
                        y={-radius}
                        rx={radius / 3}
                        width={radius * 2}
                        height={radius * 2}
                        fill="white"
                        stroke="#275449"
                        strokeWidth={1 / factor}
                      />
                    </g>
                  )
                })}
                {knob.moved <= stem && (
                  <>
                    <line y1={-h / 2} x2={knob.x} y2={knob.y} stroke="white" strokeWidth={1 / factor} />
                    <g
                      className="rotate-handle"
                      transform={'translate(' + knob.x + ' ' + knob.y + ')'}
                      onPointerDown={(e) => drag(e, layer, 'rotate')}
                    >
                      <circle r={radius * 2} fill="transparent" />
                      <circle r={radius} fill="white" stroke="#275449" strokeWidth={1 / factor} />
                    </g>
                  </>
                )}
                <circle
                  r={radius * 0.7}
                  cx={((layer.clip?.spatial?.anchorX ?? 50) / 100 - 0.5) * w}
                  cy={((layer.clip?.spatial?.anchorY ?? 50) / 100 - 0.5) * h}
                  stroke="white"
                  fill="#0004"
                  strokeWidth={1 / factor}
                />
                <MaskHandles clip={layer.clip!} box={g} factor={factor} />
              </>
            )}
          </g>
        )
      })}
      {picking && (
        <rect
          width={width}
          height={height}
          fill="transparent"
          className="pick-layer"
          onPointerDown={sample}
          onContextMenu={(e) => {
            e.preventDefault()
            E.patch({ picking: undefined })
          }}
        />
      )}
      {guide.x != null && (
        <line x1={guide.x} x2={guide.x} y1={0} y2={height} stroke="#65e6cc" strokeWidth={1 / factor} />
      )}
      {guide.y != null && (
        <line y1={guide.y} y2={guide.y} x1={0} x2={width} stroke="#65e6cc" strokeWidth={1 / factor} />
      )}
    </svg>
  )
}
