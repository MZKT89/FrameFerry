import { useEffect, useMemo, useRef, useState, useLayoutEffect, type MouseEvent } from 'react'
import {
  ArrowDownToLine,
  AudioLines,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  FileUp,
  LockKeyhole,
  Plus,
  Replace,
  Scissors,
  Search,
  Subtitles,
  Combine,
  EyeOff,
} from 'lucide-react'
import { desktop, reason } from '../adapters/media'
import { editor as E, useDeck, useEditor } from '../editor'
import {
  activeRow,
  checkShift,
  cueRows,
  matchText,
  replaceCues,
  replacementPlan,
  shiftCues,
  type CueRow,
} from '../core/proofread'
import { defaultText } from '../core/text'
import { mergeCue, splitCue, srtStamp } from '../core/captions'
import { endOf, findClip } from '../core/project'
import { up, code, T, frame } from '../core/time'
import { writable } from '../core/edit'
import { Button } from './common'
import './proofread.css'

type Mode = 'find' | 'replace' | 'shift'
function visit({ clip, track }: CueRow) {
  E.timeline(up(clip.start, E.step))
  if (!track.locked) E.editText(clip.id, false)
  else {
    E.select([clip.id], track.id)
    E.revealTrack(track.id)
  }
}
function safe<T>(fn: () => T) {
  try {
    return { data: fn() }
  } catch (e) {
    return { error: reason(e) }
  }
}
function Batch({
  mode,
  query,
  rows,
  selection,
  current,
}: {
  mode: Mode
  query: string
  rows: CueRow[]
  selection: CueRow[]
  current?: CueRow
}) {
  const { project: p } = useEditor()
  const [replacement, setReplacement] = useState('')
  const [only, setOnly] = useState(mode === 'shift')
  const [sign, setSign] = useState(1)
  const [unit, setUnit] = useState('frames')
  const [amount, setAmount] = useState('1')
  const items = only ? selection : rows
  const target = current && items.includes(current) ? current : items[0]
  const keys = useMemo(() => items.map((item) => item.clip.id), [items])
  const offset = Number(amount) * sign * (unit === 'frames' ? frame(p.sequence.fps[0]) : T / 1000)
  const replace = mode === 'replace'
  const changes = useMemo(
    () => safe(() => (replace ? replacementPlan(items, query, replacement) : undefined)),
    [items, query, replacement, replace],
  )
  const timing = useMemo(
    () =>
      safe(() => {
        if (replace || !keys.length) return
        if (!/^[1-9]\d*$/.test(amount)) throw Error('请填写正整数')
        return checkShift(p, keys, offset)
      }),
    [p, keys, amount, offset, replace],
  )
  const count = changes.data?.changes.size ?? 0
  const one = safe(() => (target && replace ? replacementPlan([target], query, replacement) : undefined))
  const issue = !keys.length
    ? only
      ? '请先选中要处理的字幕'
      : '没有匹配的字幕'
    : replace
      ? !query
        ? '先输入查找内容'
        : changes.error
      : timing.error
  const apply = (single = false) => {
    if (replace) {
      const ids = single && target ? [target.clip.id] : keys
      if (
        E.edit(single ? '替换当前字幕' : '批量替换字幕', (q) => {
          replaceCues(q, ids, query, replacement)
        })
      ) {
        E.notice('已替换 ' + (single ? 1 : count) + ' 条字幕')
      }
    } else {
      if (E.edit('批量调整字幕时间', (q) => shiftCues(q, keys, offset))) {
        E.notice('已平移 ' + keys.length + ' 条字幕')
        if (target) E.timeline(up(target.clip.start + offset, E.step))
      }
    }
  }
  return (
    <div className="caption-batch">
      {replace ? (
        <input
          aria-label="替换为"
          placeholder="替换为"
          maxLength={4096}
          value={replacement}
          onChange={(e) => setReplacement(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && one.data?.changes.size) apply(true)
          }}
        />
      ) : (
        <div className="caption-shift">
          <select aria-label="字幕偏移方向" value={sign} onChange={(e) => setSign(Number(e.target.value))}>
            <option value={-1}>提前</option>
            <option value={1}>延后</option>
          </select>
          <input
            type="number"
            min="1"
            step="1"
            value={amount}
            aria-label="字幕偏移量"
            onChange={(e) => setAmount(e.target.value)}
          />
          <select aria-label="字幕偏移单位" value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="frames">帧</option>
            <option value="ms">毫秒</option>
          </select>
        </div>
      )}
      <div className="row batch-scope">
        <select
          aria-label="字幕处理范围"
          value={only ? 'selected' : 'list'}
          onChange={(e) => setOnly(e.target.value === 'selected')}
        >
          <option value="list">列表 · {rows.length}</option>
          <option value="selected">已选 · {selection.length}</option>
        </select>
        <div className="grow" />
        {replace && (
          <Button
            label="替换当前字幕"
            disabled={!one.data?.changes.size}
            title={target ? '替换第 ' + (target.index + 1) + ' 条中的全部匹配文字' : '无当前行'}
            onClick={() => apply(true)}
          >
            当前
          </Button>
        )}
        <Button
          label={replace ? '批量替换字幕' : '应用字幕偏移'}
          tone="primary"
          disabled={!!issue || (replace && !count)}
          onClick={() => apply()}
        >
          {replace ? '替换 ' + count + ' 条' : '调整 ' + keys.length + ' 条'}
        </Button>
      </div>
      <div className={'batch-status' + (issue ? ' issue' : '')} role="status">
        {issue ||
          (replace
            ? '匹配 ' + (changes.data?.count ?? 0) + ' 处 · 按原文替换'
            : target
              ? srtStamp(target.clip.start) + ' → ' + srtStamp(target.clip.start + offset)
              : '')}
      </div>
    </div>
  )
}
function Inline({ item, close }: { item: CueRow; close: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const key = item.clip.id
  useLayoutEffect(() => {
    const el = ref.current!
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])
  function finish(action: 'save' | 'cancel' | 'split' | 'merge') {
    if (done.current || !ref.current) return
    const el = ref.current
    const value = el.value
    if (action === 'cancel' || (action === 'save' && value === item.clip.text!.content)) {
      done.current = true
      close()
      return
    }
    if (!value.trim()) {
      E.notice('字幕不能为空，已保留原文', true)
      done.current = true
      close()
      return
    }
    let focus = key
    const edit = E.edit(
      action === 'split' ? '字幕断句' : action === 'merge' ? '合并下一段' : '校对字幕',
      (p) => {
        const found = findClip(p, key)
        if (!found?.clip.text) throw Error('字幕已被移除')
        writable(found.track)
        found.clip.text.content = value
        if (action === 'split') {
          const pos = el.selectionStart
          if (pos <= 0 || pos >= value.length) throw Error('请将光标移至两个字之间')
          focus = splitCue(p, key, E.deck.time, pos).id
        } else if (action === 'merge') mergeCue(p, key)
      },
    )
    if (!edit && action !== 'save') return
    done.current = true
    close()
    if (edit && action !== 'save') E.editText(focus, false)
  }
  return (
    <div className="caption-inline">
      <textarea
        ref={ref}
        defaultValue={item.clip.text!.content}
        maxLength={4096}
        spellCheck={false}
        aria-label="行内校对字幕"
        onBlur={() => finish('save')}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            finish('cancel')
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            finish(e.altKey ? 'split' : 'save')
          }
        }}
      />
      <div className="row" onMouseDown={(e) => e.preventDefault()}>
        <Button label="在光标处断句" icon={Scissors} size={13} onClick={() => finish('split')}>
          断句
        </Button>
        <Button label="行内合并下一条" icon={Combine} size={13} onClick={() => finish('merge')}>
          合并
        </Button>
        <div className="grow" />
        <Button label="完成校对" tone="primary" icon={Check} size={14} onClick={() => finish('save')} />
      </div>
    </div>
  )
}
function Match({ value, query }: { value: string; query: string }) {
  const chunks = useMemo(
    () => (query ? value.split(new RegExp('(' + matchText(query).source + ')', 'giu')) : undefined),
    [query, value],
  )
  if (!chunks) return <>{value}</>
  return <>{chunks.map((chunk, i) => (i % 2 ? <mark key={i}>{chunk}</mark> : chunk))}</>
}
function Rows({ rows, picked, query }: { rows: CueRow[]; picked: Set<string>; query: string }) {
  const { project: p, selected, source } = useEditor()
  const { time, playing } = useDeck()
  const view = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [editing, setEditing] = useState<string>()
  const active = source ? -1 : activeRow(rows, time)
  const current = selected[0]
  const itemHeight = 56,
    extra = 69
  const editIndex = editing ? rows.findIndex((r) => r.clip.id === editing) : -1
  const first = Math.max(0, Math.floor(top / itemHeight) - 6)
  const fps = p.sequence.fps[0]
  const anchor = useRef<string | undefined>(undefined)
  function reveal(i: number) {
    const el = view.current
    if (i < 0 || !el) return
    const y = i * itemHeight + (editIndex >= 0 && i > editIndex ? extra : 0)
    const h = itemHeight + (i === editIndex ? extra : 0)
    if (y < el.scrollTop || y + h > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, y - 12)
  }
  useLayoutEffect(() => {
    if (editing) {
      reveal(editIndex)
      return
    }
    if (!playing) reveal(rows.findIndex((r) => r.clip.id === current))
  }, [rows, current, editIndex, editing])
  useEffect(() => {
    if (!editing && active >= 0) reveal(active)
  }, [active, playing, editing])
  const indices = rows.slice(first, first + 42).map((_, k) => first + k)
  if (editIndex >= 0 && !indices.includes(editIndex)) indices.push(editIndex)
  function choose(e: MouseEvent, item: CueRow, i: number) {
    if (e.shiftKey) {
      const j = rows.findIndex((r) => r.clip.id === (anchor.current ?? current))
      if (j >= 0) {
        E.select(rows.slice(Math.min(i, j), Math.max(i, j) + 1).map((r) => r.clip.id))
        return
      }
    }
    anchor.current = item.clip.id
    if (e.ctrlKey || e.metaKey) {
      E.select(
        picked.has(item.clip.id) ? selected.filter((k) => k !== item.clip.id) : [...selected, item.clip.id],
      )
    } else visit(item)
  }
  return (
    <div className="subtitle-list scroll" ref={view} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ position: 'relative', height: rows.length * itemHeight + (editIndex >= 0 ? extra : 0) }}>
        {indices.map((i) => {
          const item = rows[i],
            { clip: c, track } = item
          const now = !source && c.start <= time && time < endOf(c)
          const isEdit = i === editIndex
          const style = {
            top: i * itemHeight + (editIndex >= 0 && i > editIndex ? extra : 0),
            height: itemHeight - 4 + (isEdit ? extra : 0),
          }
          if (isEdit)
            return (
              <div key={c.id} className="cue-card selected editing" style={style}>
                <div className="row mono">
                  <span>{item.index + 1}</span>
                  {code(c.start, fps, true)} – {code(endOf(c), fps, true)}
                </div>
                <Inline item={item} close={() => setEditing(undefined)} />
              </div>
            )
          return (
            <button
              key={c.id}
              className={'cue-card' + (now ? ' current' : '') + (picked.has(c.id) ? ' selected' : '')}
              style={style}
              aria-label={'第 ' + (item.index + 1) + ' 条字幕'}
              aria-pressed={picked.has(c.id)}
              title={track.name + ' · ' + c.text!.content}
              onClick={(e) => choose(e, item, i)}
              onDoubleClick={() => {
                if (track.locked) E.notice('请先解锁字幕轨', true)
                else {
                  E.deck.pause()
                  setEditing(c.id)
                }
              }}
            >
              <div className="row">
                <span>{item.index + 1}</span>
                <span className="mono">
                  {code(c.start, fps, true)} – {code(endOf(c), fps, true)}
                </span>
                {track.locked && <LockKeyhole size={12} />}
                {track.hidden && <EyeOff size={12} />}
              </div>
              <span className="ellipsis">
                <Match value={c.text!.content || '空白字幕'} query={query} />
              </span>
            </button>
          )
        })}
      </div>
      {!rows.length && <div className="note">没有匹配的字幕</div>}
    </div>
  )
}

export function SubtitleLibrary() {
  const { project, selected, speech } = useEditor()
  const all = useMemo(() => cueRows(project), [project])
  const [mode, setMode] = useState<Mode>('find')
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const rows = useMemo(() => {
    const pattern = matchText(query)
    return query ? all.filter((r) => pattern.test(r.clip.text!.content)) : all
  }, [all, query])
  const picked = useMemo(() => new Set(selected), [selected])
  const selection = useMemo(() => rows.filter((r) => picked.has(r.clip.id)), [rows, picked])
  const current = rows.find((r) => r.clip.id === selected[0])
  useEffect(() => {
    function search(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'f' &&
        !e.isComposing &&
        !E.s.modal &&
        field.current
      ) {
        e.preventDefault()
        if (e.altKey) setMode('replace')
        field.current.focus()
        field.current.select()
      }
    }
    document.addEventListener('keydown', search)
    return () => document.removeEventListener('keydown', search)
  }, [])
  function next(delta: number) {
    const i = current ? rows.indexOf(current) : delta > 0 ? -1 : 0
    if (rows.length) visit(rows[(i + delta + rows.length) % rows.length])
  }
  function toggle(next: Mode) {
    setMode(mode === next ? 'find' : next)
    if (next === 'replace' && !query) field.current?.focus()
  }
  return (
    <>
      <div className="subtitle-tools row">
        {desktop && (
          <Button icon={AudioLines} label="自动字幕" tone="primary" onClick={E.openSpeech}>
            {speech ? '字幕任务' : '自动字幕'}
          </Button>
        )}
        <Button
          label="导入 SRT"
          size={15}
          icon={FileUp}
          tone={desktop ? 'solid' : 'primary'}
          onClick={() => void E.importSrt()}
        >
          导入 SRT
        </Button>
        <Button
          label="添加字幕"
          size={15}
          icon={Plus}
          tone="solid"
          onClick={() => E.addText(defaultText('subtitle'))}
        >
          {!desktop ? '添加字幕' : undefined}
        </Button>
        <div className="grow" />
        <Button
          label="导出可见字幕 SRT"
          icon={ArrowDownToLine}
          disabled={!all.length}
          onClick={E.exportSrt}
        />
      </div>
      {!all.length ? (
        <div className="empty-captions">
          <Subtitles size={30} />
          <b>{desktop ? '为时间线添加字幕' : '导入 UTF-8 字幕'}</b>
          <p>
            {desktop ? '选择人声片段使用自动字幕，' : '拖入 .srt，或在播放头处添加字幕。'}
            <br />
            {desktop ? '或拖入 .srt、手动添加字幕。' : '完整本地识别可在桌面版使用。'}
          </p>
        </div>
      ) : (
        <>
          <div className="caption-controls row">
            <div className="caption-search row">
              <Search size={14} />
              <input
                type="search"
                aria-label="查找字幕"
                value={query}
                placeholder="查找字幕"
                ref={field}
                maxLength={4096}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    next(e.shiftKey ? -1 : 1)
                  }
                  if (e.key === 'Escape') {
                    setMode('find')
                    setQuery('')
                  }
                }}
              />
              {query ? (
                <>
                  <Button
                    label="上一个匹配字幕"
                    icon={ChevronUp}
                    disabled={!rows.length}
                    size={14}
                    onClick={() => next(-1)}
                  />
                  <Button
                    label="下一个匹配字幕"
                    icon={ChevronDown}
                    disabled={!rows.length}
                    size={14}
                    onClick={() => next(1)}
                  />
                </>
              ) : (
                <span className="count">{rows.length}</span>
              )}
            </div>
            <Button
              label="查找与替换"
              active={mode === 'replace'}
              icon={Replace}
              onClick={() => toggle('replace')}
            />
            <Button
              label="批量调时"
              active={mode === 'shift'}
              icon={Clock3}
              onClick={() => toggle('shift')}
            />
          </div>
          {mode !== 'find' && (
            <Batch key={mode} mode={mode} query={query} rows={rows} selection={selection} current={current} />
          )}
          <Rows key={query} query={query} rows={rows} picked={picked} />
          <div className="row caption-foot">
            <Button
              label="选中列表字幕"
              disabled={!rows.length}
              onClick={() => E.select(rows.map((r) => r.clip.id))}
            >
              全选
            </Button>
            <span className="muted">
              {selection.length ? '已选 ' + selection.length : rows.length + ' 条'}
            </span>
            <div className="grow" />
            <Button label="另存字幕为 SRT" onClick={E.exportSrt}>
              导出 SRT
            </Button>
          </div>
        </>
      )}
    </>
  )
}
