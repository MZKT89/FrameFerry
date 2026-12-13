import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { type LucideIcon, X } from 'lucide-react'
import { code, parseCode, type FPS } from '../core/time'
import { editor } from '../editor'

export function Logo() {
  return (
    <svg aria-hidden viewBox="0 0 32 32" width="29" height="29">
      <path fill="var(--mint)" d="M1 7h17l-3.8 7H1zm16.8 11H31v7H14z" />
      <path fill="#f4f8f9" d="M21 2h4L11 30H7z" />
    </svg>
  )
}
type Btn = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon
  label: string
  hotkey?: string
  size?: number
  active?: boolean
  tone?: 'primary' | 'solid' | 'danger'
}
export function Button({
  icon: Icon,
  label,
  hotkey,
  tone,
  children,
  active,
  className = '',
  size = 16,
  ...props
}: Btn) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label + (hotkey ? '    ' + hotkey : '')}
      className={['btn', tone, active && 'active', children ? 'labeled' : 'icon', className]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {Icon && <Icon size={size} />}
      {children}
    </button>
  )
}
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="info-row">
      <span>{label}</span>
      <div>{children}</div>
    </div>
  )
}
export function Popup({
  title,
  close,
  children,
  className = '',
}: {
  title: string
  close?: () => void
  children: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close?.()
      }}
    >
      <header>
        <strong>{title}</strong>
        {close && <Button icon={X} label="关闭" onClick={close} />}
      </header>
      {children}
    </dialog>
  )
}
export function TimeInput({
  value,
  fps,
  update,
  label = '当前时间码',
}: {
  value: number
  fps: FPS
  update: (v: number) => void
  label?: string
}) {
  const [temp, setTemp] = useState<string>()
  const cancelled = useRef(false)
  return (
    <input
      className="time-input mono"
      aria-label={label}
      spellCheck={false}
      title="输入帧号或 时:分:秒:帧，回车定位"
      value={temp ?? code(value, fps)}
      onChange={(e) => setTemp(e.target.value)}
      onFocus={(e) => {
        cancelled.current = false
        setTemp(code(value, fps))
        e.target.select()
      }}
      onMouseUp={(e) => {
        if (e.currentTarget.selectionStart === e.currentTarget.selectionEnd) e.currentTarget.select()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          cancelled.current = true
          e.currentTarget.blur()
        }
      }}
      onBlur={(e) => {
        const t = parseCode(e.target.value, fps)
        if (!cancelled.current && temp !== undefined) {
          if (t == null) editor.notice('请输入有效的帧号或时码', true)
          else if (t !== value) update(t)
        }
        setTemp(undefined)
      }}
    />
  )
}
export function useOutside(close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function press(e: Event) {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('keydown', key)
    }
  }, [close])
  return ref
}
