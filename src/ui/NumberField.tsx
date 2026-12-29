import { useRef, useState } from 'react'
import { editor as E } from '../editor'
import { clamp } from '../core/time'
import { pointerSession } from './gestures'

export interface NumberProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  change: (n: number, preview: boolean) => void
  activate?: () => void
  cancelDrag?: (original: number) => void
}
/** One history entry per drag, Escape restores both the field and the preview. */
export function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  change,
  activate,
  cancelDrag,
}: NumberProps) {
  const [input, set] = useState<string>()
  const cancel = useRef(false)
  const text = (n: number) => String(+n.toFixed(3))
  const limit = (n: number) => +clamp(n, min, max).toFixed(3)
  return (
    <div className="n-field" title={'拖动调整' + label + '，按住 Shift 加速或 Option 精调，双击输入'}>
      <input
        aria-label={label}
        value={input ?? text(value)}
        inputMode="decimal"
        spellCheck={false}
        onPointerDown={(e) => {
          if (e.button !== 0 || document.activeElement === e.currentTarget) return
          const el = e.currentTarget,
            x = e.clientX
          let next = value
          activate?.()
          E.deck.pause()
          pointerSession(
            e,
            (event) => {
              next = limit(value + (event.clientX - x) * step * (event.shiftKey ? 5 : event.altKey ? 0.1 : 1))
              change(next, true)
            },
            () => change(next, false),
            () => (cancelDrag ? cancelDrag(value) : E.cancelPreview()),
            3,
            () => {
              el.focus()
              el.select()
            },
          )
        }}
        onFocus={(e) => {
          activate?.()
          cancel.current = false
          set(text(value))
          e.currentTarget.select()
        }}
        onChange={(e) => set(e.target.value)}
        onBlur={(e) => {
          const raw = e.target.value.replace('，', '.').normalize('NFKC').trim().replace('−', '-')
          set(undefined)
          if (cancel.current || input === undefined || raw === text(value)) return
          const n = Number(raw)
          if (!raw || !Number.isFinite(n)) {
            E.notice('请输入有效数字')
            return
          }
          change(limit(n), false)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Escape') cancel.current = true
          if (e.key === 'Escape' || e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const v = Number(input)
            const n = limit(
              (Number.isFinite(v) ? v : value) +
                (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1),
            )
            set(text(n))
            change(n, false)
          }
        }}
      />
      {unit && <span>{unit}</span>}
    </div>
  )
}
export function RangeField(props: NumberProps) {
  const { label, value, min, max, step, change, activate } = props
  const dragging = useRef(false),
    cancelled = useRef(false),
    original = useRef(value),
    latest = useRef(value)
  function cancel() {
    if (!dragging.current) return
    dragging.current = false
    cancelled.current = true
    if (props.cancelDrag) props.cancelDrag(original.current)
    else E.cancelPreview()
  }
  function commit() {
    cancelled.current = false
    if (!dragging.current) return
    dragging.current = false
    if (E.previewing) change(latest.current, false)
  }
  return (
    <div className="range-field row">
      <input
        aria-label={label + '滑块'}
        type="range"
        min={min}
        max={max}
        step={step ?? 1}
        value={value}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          if (props.cancelDrag) e.currentTarget.focus({ preventScroll: true })
          cancelled.current = false
          original.current = value
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
          activate?.()
        }}
        onPointerUp={commit}
        onBlur={commit}
        onPointerCancel={() => {
          cancel()
          cancelled.current = false
        }}
        onKeyDown={(e) => {
          if (props.cancelDrag && !dragging.current && ['Escape', 'p', 'P', 'k', 'K'].includes(e.key)) return
          e.stopPropagation()
          if (e.key === 'Escape') cancel()
        }}
        onChange={(e) => {
          if (cancelled.current) return
          latest.current = +e.target.value
          change(latest.current, dragging.current)
        }}
      />
      <NumberField {...props} />
    </div>
  )
}
