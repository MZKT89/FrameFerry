import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  AudioLines,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  Play,
  Pause,
  X,
  ScanLine,
  Film,
  CircleAlert,
  LoaderCircle,
  Headphones,
} from 'lucide-react'
import type { RoughReview, ReviewState } from '../rough'
import { firstAfter, inspectRoughCut, type RoughPlan } from '../core/rough-cut'
import { lengthOf } from '../core/project'
import { reason, resources } from '../adapters/media'
import { binTicks, defaults, type SilenceOptions, missingLevel } from '../core/silence'
import { sourceAt } from '../core/source'
import { T, code, clamp } from '../core/time'
import { editor as E, useDeck, useEditor } from '../editor'
import { RangeField } from './NumberField'
import { Button, Popup } from './common'
import { scrubAt } from './gestures'
import './rough.css'

type Props = { review: RoughReview }
function useReview(r: RoughReview) {
  return useSyncExternalStore(r.subscribe, r.snapshot)
}
const time = (t: number) => code(t, E.p.sequence.fps[0], true)
const fields: [keyof SilenceOptions, string, number, number, number, string][] = [
  ['threshold', '静音阈值', -70, -10, 1, 'dB'],
  ['minimum', '最短停顿', 100, 3000, 10, 'ms'],
  ['keepStart', '起点留白', 0, 1000, 10, 'ms'],
  ['keepEnd', '终点留白', 0, 1000, 10, 'ms'],
]

export function reviewKey(review: RoughReview, e: KeyboardEvent) {
  const el = e.target instanceof HTMLElement ? e.target : null
  if (
    el?.matches('input:not([type=checkbox]):not([type=range]),textarea,select,[role=separator]') ||
    el?.isContentEditable
  )
    return
  if (e.metaKey || e.ctrlKey || e.altKey) {
    if ((e.metaKey || e.ctrlKey) && /^(b|x|v|z)$/i.test(e.key)) e.preventDefault()
    return
  }
  const row = el?.closest<HTMLElement>('[data-suggestion]')
  const s = review.snapshot()
  const index = row ? Number(row.dataset.suggestion) : s.current
  const key = e.key.toLowerCase()
  switch (key) {
    case 'arrowup':
    case 'arrowdown':
      review.move(key === 'arrowup' ? -1 : 1, index)
      if (row) {
        const selector = el?.matches('input')
          ? 'input'
          : el?.closest('.rough-listen')
            ? '.rough-listen'
            : '.rough-location'
        requestAnimationFrame(() => {
          if (E.s.rough !== review || E.s.modal) return
          document
            .querySelector<HTMLElement>('[data-suggestion="' + review.snapshot().current + '"] ' + selector)
            ?.focus({ preventScroll: true })
        })
      }
      break
    case 'arrowleft':
    case 'arrowright':
      review.seek(E.deck.time + E.step * (key === 'arrowleft' ? -1 : 1))
      break
    case 'home':
      review.seek(review.clip.start)
      break
    case 'end':
      review.seek(review.clip.start + review.clip.duration)
      break
    case ' ':
    case 'p':
      if (key === ' ' && el?.closest('button,input')) return
      if (!e.repeat) review.locate(Math.max(0, index), true)
      break
    case 'k':
      if (!e.repeat && index >= 0) review.toggle(index)
      break
    case 'escape':
      E.closeRough()
      break
    case 'delete':
    case 'backspace':
      break
    default:
      return
  }
  e.preventDefault()
}

function WaveHead({ review }: Props) {
  const { time: now } = useDeck()
  const { clip } = review
  const progress = (now - clip.start) / clip.duration
  const at = review.bound(now)
  const [hover, setHover] = useState<number>()
  const fraction = hover == null ? 0 : (hover - clip.start) / clip.duration
  const bin =
    hover == null
      ? -1
      : Math.floor((sourceAt(clip, hover - clip.start, review.asset.duration) - clip.sourceIn) / binTicks)
  const level = review.snapshot().audio?.levels[bin]
  return (
    <div
      className="rough-scrub"
      role="slider"
      aria-label="原片波形定位"
      tabIndex={0}
      aria-valuemin={clip.start / E.step}
      aria-valuemax={review.bound(clip.start + clip.duration) / E.step}
      aria-valuenow={at / E.step}
      aria-valuetext={time(at)}
      aria-description="拖动定位，左右键逐帧查看，虚线为静音阈值"
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        if (rect.width > 0)
          setHover(review.bound(clip.start + ((e.clientX - rect.left) / rect.width) * clip.duration))
      }}
      onPointerLeave={() => setHover(undefined)}
      onPointerCancel={() => setHover(undefined)}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.focus({ preventScroll: true })
        const rect = event.currentTarget.getBoundingClientRect()
        if (rect.width <= 0) return
        scrubAt(
          event,
          (x) => review.bound(clip.start + ((x - rect.left) / rect.width) * clip.duration),
          true,
          (t) => {
            if (E.s.rough === review && E.deck.time === t) review.follow(t)
          },
        )
      }}
    >
      {progress >= 0 && progress < 1 && <i className="rough-cursor" style={{ left: progress * 100 + '%' }} />}
      {hover != null && (
        <>
          <i className="rough-cursor peek" style={{ left: fraction * 100 + '%' }} />
          <span
            aria-hidden="true"
            className="rough-probe mono"
            style={fraction < 0.5 ? { right: 4 } : { left: 4 }}
          >
            {time(hover)}　
            {level == null || level === missingLevel
              ? '无采样'
              : (level === 0 ? '−∞' : (level - 240) / 2) + ' dBFS'}
          </span>
        </>
      )}
    </div>
  )
}
const height = (level: number) => Math.max(0.7, clamp((level - 90) / 150, 0, 1) * 26)
function Wave({ review, state: s }: Props & { state: ReviewState }) {
  const { clip } = review
  const levels = s.audio?.levels
  const bars = useMemo(() => {
    if (!levels) return ''
    const result = []
    const count = Math.min(185, levels.length)
    for (let i = 0; i < count; i++) {
      const first = Math.floor((i * levels.length) / count),
        last = Math.floor(((i + 1) * levels.length) / count)
      let peak = 0
      for (let j = first; j < last; j++) {
        const amplitude = levels[clip.reverse ? levels.length - 1 - j : j]
        if (amplitude !== missingLevel) peak = Math.max(peak, amplitude)
      }
      const size = height(peak)
      result.push(
        'M' +
          (((i + 0.5) * 370) / count).toFixed(2) +
          ' ' +
          (26 - size).toFixed(1) +
          'v' +
          (size * 2).toFixed(1),
      )
    }
    return result.join('')
  }, [levels, clip])
  const threshold = height(240 + s.options.threshold * 2)
  const mask = useMemo(
    () =>
      s.selected
        .map((r) => {
          const x = ((r.start - clip.start) * 370) / clip.duration
          const w = ((r.end - r.start) * 370) / clip.duration
          return 'M' + x.toFixed(3) + ' 0h' + w.toFixed(3) + 'v52H' + x.toFixed(3) + 'Z'
        })
        .join(''),
    [s.selected, clip],
  )
  const active = s.ranges[s.current]
  return (
    <div className="rough-wave" aria-label="原片音量与待删区间">
      <svg viewBox="0 0 370 52" preserveAspectRatio="none" aria-hidden="true">
        {mask && <path d={mask} fill="#ffbd5924" />}
        <path d={bars} stroke="var(--mint)" strokeWidth="1.45" />
        {levels &&
          [26 - threshold, 26 + threshold].map((y) => (
            <path key={y} d={'M0 ' + y + 'H370'} stroke="#d8e7f57a" strokeDasharray="3 4" strokeWidth=".75" />
          ))}
        {active && (
          <rect
            x={((active.start - clip.start) * 370) / clip.duration}
            width={((active.end - active.start) * 370) / clip.duration}
            y=".5"
            height="51"
            stroke="var(--gold)"
            fill="#ffbd5914"
          />
        )}
      </svg>
      <WaveHead review={review} />
    </div>
  )
}

export function RoughSettings({ review }: Props) {
  const s = useReview(review)
  useLayoutEffect(() => {
    document.querySelector<HTMLElement>('.rough-scrub')?.focus({ preventScroll: true })
  }, [review])
  const Icon = review.asset.kind === 'audio' ? AudioLines : Film
  return (
    <section className="panel rough-settings" aria-label="智能粗剪设置">
      <div className="panel-head">
        <AudioLines className="rough-accent" size={17} />
        <h2>智能粗剪</h2>
        <div className="grow" />
        <Button label="重置粗剪参数" icon={RotateCcw} size={14} onClick={() => review.update(defaults)} />
      </div>
      <div className="scroll rough-options">
        <div className="rough-source">
          <Icon size={14} />
          <strong className="ellipsis" title={review.asset.name}>
            {review.asset.name}
          </strong>
          <div className="grow" />
          <span className="mono">{time(review.clip.duration)}</span>
        </div>
        <Wave review={review} state={s} />
        <div className="rough-params">
          {fields.map(([key, label, min, max, step, unit]) => (
            <div
              className="rough-param"
              key={key}
              style={
                { '--progress': ((s.options[key] - min) * 100) / (max - min) + '%' } as React.CSSProperties
              }
            >
              <span>{label}</span>
              <RangeField
                label={label}
                value={s.options[key]}
                min={min}
                max={max}
                step={step}
                unit={unit}
                cancelDrag={(value) => review.update({ ...review.snapshot().options, [key]: value })}
                change={(value) => review.update({ ...review.snapshot().options, [key]: Math.round(value) })}
              />
            </div>
          ))}
        </div>
        <div className="rough-hint">
          <span />
          斜纹为待删范围，虚线为静音阈值。
        </div>
        <div className="rough-hotkeys">
          <kbd>↑</kbd>
          <kbd>↓</kbd> 定位 <kbd>P</kbd> 试听 <kbd>K</kbd> 切换勾选
        </div>
      </div>
    </section>
  )
}

function Empty({ review, state: s }: Props & { state: ReviewState }) {
  if (s.error)
    return (
      <div role="alert" className="rough-empty">
        <CircleAlert size={22} />
        {s.error}
        {!resources.get(review.asset.id)?.url ||
        resources.get(review.asset.id)?.offline ||
        /重新链接|已离线/.test(s.error) ? (
          <Button label="重新链接原片" tone="solid" onClick={() => E.linkDialog(review.asset.id)}>
            重新链接原片
          </Button>
        ) : (
          <Button label="重新分析" tone="solid" onClick={review.analyze}>
            重新分析
          </Button>
        )}
      </div>
    )
  if (!s.audio)
    return (
      <div role="status" className="rough-empty">
        <LoaderCircle className="spinner" size={24} />
        正在分析原声 · {Math.floor(s.progress * 100)}%
        <progress max={1} value={s.progress} />
        <Button label="取消分析" onClick={E.closeRough}>
          取消分析
        </Button>
      </div>
    )
  return (
    <div role="status" className="rough-empty">
      <AudioLines size={25} />
      {s.tooMany
        ? '停顿过多，请增加最短时长或分段分析。'
        : s.allQuiet
          ? '整段都低于阈值，已保留全部内容。可调低静音阈值再看。'
          : '没有符合条件的停顿。可缩短最短停顿或减少留白。'}
    </div>
  )
}

const rowHeight = 42
const auditionState = () => !!E.deck.snapshot().audition
function ResultsList({ review, state: s }: Props & { state: ReviewState }) {
  const audition = useSyncExternalStore(E.deck.subscribe, auditionState)
  const root = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [visible, setVisible] = useState(8)
  const count = s.ranges.length
  useLayoutEffect(() => {
    const list = root.current!
    const resize = new ResizeObserver(() => setVisible(Math.ceil(list.clientHeight / rowHeight)))
    resize.observe(list)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    if (s.current >= 0) {
      const y = s.current * rowHeight
      if (y < el.scrollTop) el.scrollTop = y
      else if (y + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + rowHeight - el.clientHeight
    }
    setOffset(el.scrollTop)
  }, [s.current, visible, count])
  const first = Math.max(0, Math.min(count - 1, Math.floor(offset / rowHeight)) - 4)
  return (
    <div
      className="rough-list scroll"
      role="list"
      aria-label="停顿候选"
      ref={root}
      onScroll={(e) => setOffset(e.currentTarget.scrollTop)}
    >
      <div style={{ height: count * rowHeight, position: 'relative' }}>
        {s.ranges.slice(first, first + visible + 9).map((range, k) => {
          const i = first + k
          const enabled = !s.excluded.has(i),
            current = s.current === i
          const listening = current && audition
          const action = (listening ? '暂停试听' : '试听原声') + ' ' + (i + 1)
          return (
            <div
              key={range.start}
              role="listitem"
              aria-setsize={count}
              aria-posinset={i + 1}
              aria-current={current ? 'true' : undefined}
              data-suggestion={i}
              className={'rough-item' + (current ? ' current' : '') + (enabled ? '' : ' skipped')}
              style={{ top: i * rowHeight, height: rowHeight }}
            >
              <input
                type="checkbox"
                aria-label={'选择停顿 ' + (i + 1)}
                title="切换勾选    K"
                checked={enabled}
                onChange={() => review.toggle(i)}
              />
              <button
                type="button"
                aria-label={'定位停顿 ' + (i + 1)}
                className="rough-location"
                onClick={() => review.locate(i)}
                title={time(range.start) + ' – ' + time(range.end)}
              >
                <span className="mono">{time(range.start)}</span>
                <span className={enabled ? 'mono' : 'rough-keep'}>
                  {enabled ? ((range.end - range.start) / T).toFixed(2) + ' s' : '保留'}
                </span>
              </button>
              <Button
                label={action}
                className="rough-listen"
                title="单独试听原声，含停顿前后各约 0.35 秒    P"
                size={14}
                icon={listening ? Pause : Play}
                active={!!listening}
                onClick={() => review.locate(i, true)}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Confirm({ review, plan }: Props & { plan: RoughPlan }) {
  const [error, fail] = useState('')
  const [working, set] = useState(false)
  const close = () => E.patch({ modal: undefined })
  const apply = async () => {
    if (working) return
    set(true)
    try {
      await E.confirmRough(review, plan)
    } catch (e) {
      fail(reason(e))
      set(false)
    }
  }
  const length = lengthOf(plan.project)
  return (
    <Popup title="确认粗剪" close={working ? undefined : close} className="rough-confirm">
      <div className="form">
        <p>
          移除 <strong>{plan.cuts.length}</strong> 处停顿，缩短{' '}
          <strong className="mono">{time(plan.duration)}</strong>
        </p>
        <div className="rough-change mono">
          {time(length)}
          <span>→</span>
          <strong>{time(length - plan.duration)}</strong>
        </div>
        <div className="rough-impact">
          <p>涉及轨道　{plan.tracks.join('、')}</p>
          {plan.members.size > 1 && (
            <p>将同步裁剪 {plan.members.size} 个联动片段，包括其他片段在这些区间内的声音和画面。</p>
          )}
          {plan.moved > 0 && <p>另有 {plan.moved} 个后续片段将随时间线前移。</p>}
          <p>原片文件保持不变，可一步撤销全部修改。</p>
        </div>
        {error && (
          <div className="rough-warning" role="alert">
            {error}
          </div>
        )}
      </div>
      <footer>
        <Button label="返回检查" onClick={close} disabled={working}>
          返回检查
        </Button>
        <Button tone="primary" label="确认移除并合拢" onClick={apply} disabled={working || !!error}>
          {working ? '正在核对原片…' : '移除并合拢'}
        </Button>
      </footer>
    </Popup>
  )
}

export function RoughResults({ review }: Props) {
  const s = useReview(review)
  const { project, modal } = useEditor()
  const { plan, error } = useMemo(() => {
    if (!s.selected.length) return {}
    try {
      const plan = inspectRoughCut(project, review.clip.id, s.selected)
      return { plan, error: plan.conflict }
    } catch (e) {
      return { error: reason(e) }
    }
  }, [project, review, s.selected])
  const count = s.ranges.length
  const selected = s.selected.length
  const all = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = !!selected && selected < count
  }, [count, selected])
  return (
    <section className="panel rough-results" aria-label="停顿检查">
      <div className="panel-head">
        <h2>停顿列表</h2>
        {s.audio && (
          <span className="rough-count mono">
            {s.current >= 0 ? s.current + 1 + ' / ' : ''}
            {count}
          </span>
        )}
        <div className="grow" />
        {count > 0 && (
          <>
            <Button
              label="上一处停顿"
              hotkey="↑"
              size={15}
              icon={ChevronUp}
              onClick={() => review.move(-1)}
            />
            <Button
              label="下一处停顿"
              hotkey="↓"
              size={15}
              icon={ChevronDown}
              onClick={() => review.move(1)}
            />
          </>
        )}
        <Button label="关闭粗剪" hotkey="Esc" icon={X} onClick={E.closeRough} />
      </div>
      {count > 0 ? (
        <>
          <div className="rough-columns">
            <input
              type="checkbox"
              aria-label="全选停顿"
              ref={all}
              checked={selected === count}
              onChange={(e) => review.all(e.target.checked)}
            />
            <span>开始时间</span>
            <span>时长</span>
            <Headphones size={14} />
          </div>
          <ResultsList review={review} state={s} />
        </>
      ) : (
        <Empty review={review} state={s} />
      )}
      {s.incomplete && <div className="rough-warning">部分音频缺少采样，已保留这些区间。</div>}
      {error && (
        <div className="rough-warning" role="alert">
          <span>{error}</span>
          {!!plan?.blocked.size && plan.blocked.size < selected && (
            <button onClick={() => review.retain(plan.blocked)}>保留冲突的 {plan.blocked.size} 段</button>
          )}
        </div>
      )}
      <footer className="rough-foot">
        <div aria-live="polite" className="rough-total">
          <span>已选 {selected} 段</span>
          <span>
            可缩短 <strong className="mono">{time(s.duration)}</strong>
          </span>
        </div>
        <div className="rough-actions">
          <Button label="退出粗剪" onClick={E.closeRough} tone="solid">
            取消
          </Button>
          <Button
            label="应用粗剪"
            disabled={!plan || !!error}
            tone="primary"
            onClick={() => {
              E.deck.pause()
              E.patch({ modal: 'rough' })
            }}
          >
            应用粗剪
          </Button>
        </div>
      </footer>
      {modal === 'rough' && plan && !error && <Confirm review={review} plan={plan} />}
    </section>
  )
}

export function RoughMarks({
  review,
  zoom,
  offset,
  width,
}: Props & { zoom: number; offset: number; width: number }) {
  const { ranges, current, excluded } = useReview(review)
  const first = firstAfter(ranges, (offset * T) / zoom)
  const limit = Math.min(ranges.length, firstAfter(ranges, ((offset + width) * T) / zoom) + 1)
  const visible = ranges.slice(first, limit)
  // At fit zoom thousands of cuts can occupy a few hundred pixels. Keep one
  // path per state and use the same half-open search as the edit operation.
  if (visible.length > 180) {
    const paths = ['', '', '']
    for (const [k, range] of visible.entries()) {
      const i = k + first
      const x = ((range.start / T) * zoom - offset).toFixed(2)
      const size = Math.max(0.7, ((range.end - range.start) * zoom) / T).toFixed(2)
      paths[current === i ? 2 : excluded.has(i) ? 1 : 0] += 'M' + x + ' 0h' + size + 'v48H' + x + 'Z'
    }
    return (
      <svg
        className="rough-dense"
        aria-hidden="true"
        style={{ left: offset, width }}
        viewBox={'0 0 ' + width + ' 48'}
        preserveAspectRatio="none"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const x = e.clientX - e.currentTarget.getBoundingClientRect().left + offset
          const i = firstAfter(ranges, (x * T) / zoom)
          if (ranges[i] && (ranges[i].start / T) * zoom <= x + 1) review.locate(i)
        }}
      >
        <defs>
          <pattern
            id="rough-stripe"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="7" height="7" fill="#5e4120be" />
            <rect width="2" height="7" fill="#ffbf60ce" />
          </pattern>
        </defs>
        <path d={paths[0]} fill="url(#rough-stripe)" stroke="#ffd28c" strokeWidth=".4" />
        <path d={paths[1]} fill="#0b171b30" stroke="#ecf8ff88" strokeDasharray="3 3" />
        <path
          d={paths[2]}
          fill={excluded.has(current) ? '#0b171b30' : 'url(#rough-stripe)'}
          stroke="#fff2c8"
          strokeWidth="2"
        />
      </svg>
    )
  }
  return (
    <>
      {visible.map((r, k) => {
        const i = k + first
        const left = (r.start / T) * zoom,
          right = (r.end / T) * zoom
        if (left > offset + width) return null
        return (
          <button
            key={r.start}
            type="button"
            className={'rough-mark' + (i === current ? ' current' : '') + (excluded.has(i) ? ' skipped' : '')}
            aria-label={'时间线停顿 ' + (i + 1)}
            tabIndex={-1}
            title={(excluded.has(i) ? '保留' : '待删') + ' · ' + time(r.start) + ' – ' + time(r.end)}
            style={{ left, width: Math.max(1, right - left) }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => review.locate(i)}
          >
            {i === current && right - left > 28 && <ScanLine size={14} />}
          </button>
        )
      })}
    </>
  )
}
