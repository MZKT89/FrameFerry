import { useEffect, useState, useRef } from 'react'
import { X, AlertCircle, CheckCircle2 } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { desktop } from '../adapters/media'
import { clamp } from '../core/time'
import { editor as E, useEditor } from '../editor'
import { Header, Dialogs } from './Header'
import { Bin } from './Bin'
import { SpeechSettings, SpeechDraft } from './Speech'
import { RoughSettings, RoughResults, reviewKey } from './RoughCut'
import { Monitor } from './Monitor'
import { Inspector } from './Inspector'
import { Timeline } from './Timeline'
import { Button } from './common'
import './workspace.css'

export function keydown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || E.s.modal || E.s.busy || E.previewing)
    return
  const target = e.target as HTMLElement
  const fileShortcut = (e.metaKey || e.ctrlKey) && /^(i|o|n|s|e)$/i.test(e.key)
  const zoomShortcut =
    !(e.metaKey || e.ctrlKey) && (/^[=+\-]$/.test(e.key) || (e.shiftKey && e.key.toLowerCase() === 'z'))
  if (E.s.speechOpen && e.key === 'Escape') {
    E.patch({ speechOpen: false })
    e.preventDefault()
    return
  }
  if (E.s.rough && !fileShortcut && !zoomShortcut) {
    reviewKey(E.s.rough, e)
    return
  }
  if (
    target?.matches('input:not([type=range]),textarea,select,[contenteditable=true]') ||
    target?.isContentEditable
  )
    return
  const cmd = e.metaKey || e.ctrlKey,
    shift = e.shiftKey,
    k = e.key.toLowerCase()
  if (E.s.picking) {
    if (k === 'escape') E.patch({ picking: undefined })
    if (k === 'escape' || k === ' ') {
      e.preventDefault()
      return
    }
  }
  if (e.altKey) return
  if (cmd) {
    switch (k) {
      case 'i':
        E.pick()
        break
      case 'b':
        E.split()
        break
      case 'c':
        E.copy()
        break
      case 'x':
        E.copy(true)
        break
      case 'v':
        E.paste()
        break
      case 'a':
        E.selectAll()
        break
      case 'l':
        E.linkClips(!shift)
        break
      case 'e':
        E.requestExport()
        break
      case 's':
        void E.save(shift)
        break
      case 'o':
        E.open()
        break
      case 'n':
        E.requestNew()
        break
      case 'z':
        shift ? E.redo() : E.undo()
        break
      default:
        return
    }
  } else {
    switch (k) {
      case ' ':
        if (!e.repeat) E.deck.toggle()
        break
      case 'arrowleft':
        void E.deck.stepBy(-1)
        break
      case 'arrowright':
        void E.deck.stepBy(1)
        break
      case 'i':
        E.mark('i')
        break
      case 'o':
        E.mark('o')
        break
      case 'e':
        if (E.source) E.append()
        else return
        break
      case 'delete':
      case 'backspace':
        E.remove(shift)
        break
      case 'z':
        if (shift) E.fit()
        else return
        break
      case 'home':
        void E.deck.seek(0)
        break
      case 'end':
        void E.deck.seek(E.deck.length)
        break
      case '=':
      case '+':
        E.zoomAt(E.s.zoom * 1.25)
        break
      case '-':
        E.zoomAt(E.s.zoom / 1.25)
        break
      case '?':
        E.patch({ modal: 'shortcuts' })
        break
      case 'escape':
        E.patch({ cinema: false, inspector: false, toast: undefined })
        break
      default:
        return
    }
  }
  e.preventDefault()
}
function menuAction(command: string) {
  if (E.s.modal || E.s.busy || E.previewing) return
  switch (command) {
    case 'new':
      E.requestNew()
      break
    case 'open':
      E.open()
      break
    case 'save':
      void E.save()
      break
    case 'save-as':
      void E.save(true)
      break
    case 'recent':
      E.patch({ modal: 'recent' })
      break
    case 'restore':
      void E.drafts()
      break
    case 'import':
      E.pick()
      break
    case 'export':
      E.requestExport()
      break
    case 'cinema':
      E.patch({ cinema: !E.s.cinema })
      break
    case 'fit':
      E.fit()
      break
    case 'shortcuts':
      E.patch({ modal: 'shortcuts' })
      break
  }
}
async function documents() {
  const paths = await invoke<string[]>('take_documents')
  if (!paths.length) return
  if (E.s.busy || (E.s.modal && E.s.modal !== 'restore')) {
    E.notice('请先结束当前操作，再打开工程', true)
    return
  }
  E.patch({ modal: undefined })
  E.open(paths[0])
  if (paths.length > 1) E.notice('帧渡一次编辑一个工程，已选择第一个文件。')
}
function useWindow() {
  const [dropping, drop] = useState(false)
  useEffect(() => {
    void E.boot()
    window.addEventListener('keydown', keydown)
    const before = (e: BeforeUnloadEvent) => {
      if (E.s.dirty && !desktop) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', before)
    const hidden = () => {
      if (document.visibilityState === 'hidden' && E.s.dirty) void E.flush()
    }
    document.addEventListener('visibilitychange', hidden)
    const quit = () => void E.close(() => void getCurrentWindow().destroy())
    const listeners = desktop
      ? [
          getCurrentWindow().listen('frameferry-quit', quit),
          getCurrentWindow().listen<string>('frameferry-menu', ({ payload }) => menuAction(payload)),
          getCurrentWindow()
            .listen('frameferry-documents', () => void documents().catch(E.fail))
            .then((fn) => {
              void documents().catch(E.fail)
              return fn
            }),
          getCurrentWindow().onDragDropEvent(({ payload }) => {
            drop(payload.type === 'over' || payload.type === 'enter')
            if (payload.type === 'drop') void E.add(payload.paths)
          }),
          getCurrentWindow().onCloseRequested((e) => {
            if (E.s.busy) {
              e.preventDefault()
              E.notice('请等待当前任务完成或先取消')
              return
            }
            if (E.s.dirty) {
              e.preventDefault()
              quit()
            }
          }),
        ]
      : []
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      listeners.forEach((p) => void p.then((fn) => fn()))
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('beforeunload', before)
    }
  }, [])
  return { dropping, drop }
}
export default function App() {
  const s = useEditor()
  const { dropping, drop } = useWindow()
  const [fraction, setFraction] = useState(() => Number(localStorage.getItem('layout-timeline')) || 0.4)
  const initial = useRef({ y: 0, fraction: 0.4 })
  const [height, setHeight] = useState(innerHeight)
  useEffect(() => {
    const onResize = () => setHeight(innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const timelineHeight = Math.round(clamp(fraction * height, 184, height - 358))
  function resize(f: number) {
    const ratio = clamp(f, 184 / innerHeight, 1 - 358 / innerHeight)
    localStorage.setItem('layout-timeline', String(ratio))
    setFraction(ratio)
  }
  return (
    <main
      className={'workspace' + (s.cinema ? ' cinema' : '')}
      style={{ '--timeline': fraction * 100 + 'vh' } as React.CSSProperties}
      onDragOver={(e) => {
        e.preventDefault()
        if (e.dataTransfer.types.includes('Files')) drop(true)
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget) drop(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        drop(false)
        if (!desktop) void E.add(Array.from(e.dataTransfer.files))
      }}
    >
      <Header />
      <div className={s.rough ? 'upper rough-open' : s.speechOpen ? 'upper speech-open' : 'upper'}>
        {!s.cinema &&
          (s.rough ? (
            <RoughSettings review={s.rough} />
          ) : s.speech && s.speechOpen ? (
            <SpeechSettings review={s.speech} />
          ) : (
            <Bin />
          ))}
        <Monitor />
        {!s.cinema &&
          (s.rough ? (
            <RoughResults review={s.rough} />
          ) : s.speech && s.speechOpen ? (
            <SpeechDraft review={s.speech} />
          ) : (
            <Inspector />
          ))}
      </div>
      {!s.cinema && (
        <>
          <div
            className="splitter"
            role="separator"
            tabIndex={0}
            title="拖动调整时间轴高度 · 双击复位"
            aria-label="调整时间轴高度"
            aria-orientation="horizontal"
            aria-valuemin={184}
            aria-valuemax={height - 358}
            aria-valuenow={timelineHeight}
            aria-valuetext={timelineHeight + ' 像素'}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                resize((timelineHeight + (e.key === 'ArrowUp' ? 12 : -12)) / innerHeight)
              else if (e.key === 'Enter') resize(0.4)
              else return
              e.preventDefault()
              e.stopPropagation()
            }}
            onDoubleClick={() => resize(0.4)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              initial.current = { y: e.clientY + timelineHeight, fraction }
            }}
            onPointerCancel={() => resize(initial.current.fraction)}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                resize((initial.current.y - e.clientY) / innerHeight)
            }}
          />
          <Timeline />
        </>
      )}
      <Dialogs />
      {s.toast && (
        <div className={'toast' + (s.toast.error ? ' bad' : '')} role="status">
          {s.toast.error ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
          <span>{s.toast.text}</span>
          <Button icon={X} label="关闭提示" onClick={() => E.patch({ toast: undefined })} size={14} />
        </div>
      )}
      {dropping && <div className="drop-overlay">松开导入本地文件</div>}
    </main>
  )
}
