import {
  ChevronLeft,
  ChevronRight,
  ArrowRight,
  Trash2,
  LocateFixed,
  Blend,
  ArrowLeftFromLine,
  CircleDashed,
} from 'lucide-react'
import { editor as E, useEditor } from '../editor'
import { assetById, findClip, endOf, mainTrack, trackById, type Clip, type Track } from '../core/project'
import { setTransition, transitionLabels, capacity, type TransitionKind } from '../core/transitions'
import { frame, T, code } from '../core/time'
import { pointerSession } from './gestures'
import { Button } from './common'
import { RangeField } from './NumberField'
import './transitions.css'

const icons = { dissolve: Blend, black: CircleDashed, push: ArrowLeftFromLine }
const kinds = Object.keys(icons) as TransitionKind[]

function focusCut(track: Track, c: Clip) {
  E.deck.pause()
  E.select([c.id], track.id)
  E.patch({ binTab: 'transitions' })
  E.timeline(endOf(c))
  E.revealTrack(track.id)
}
function change(c: Clip, kind: TransitionKind, duration: number, preview = false) {
  let value = 0
  const changed = E.change(
    c.outgoing ? '修改转场' : '添加转场',
    (p) => {
      value = setTransition(p, c.id, kind, duration)
    },
    preview,
  )
  if (!preview && value && value < duration - E.step)
    E.notice('素材或片段余量有限，转场已限制为 ' + value / E.step + ' 帧')
  return changed
}
export function TransitionLibrary() {
  const s = useEditor(),
    p = s.project
  const item = findClip(p, s.selected[0])
  const target = item?.track ?? trackById(p, s.target)
  const track = target?.kind === 'video' ? target : mainTrack(p)
  const cuts = track.clips.filter((c, i) => endOf(c) === track.clips[i + 1]?.start)
  const selected = cuts.find((c) => c.id === item?.clip.id) ?? cuts.find((c) => endOf(c) === item?.clip.start)
  const left =
    selected ??
    (!item
      ? cuts.reduce<Clip | undefined>(
          (a, b) => (!a || Math.abs(endOf(b) - E.deck.time) < Math.abs(endOf(a) - E.deck.time) ? b : a),
          undefined,
        )
      : undefined)
  const right = left ? track.clips[track.clips.indexOf(left) + 1] : undefined
  const cap = left && right ? capacity(p, left, right) : undefined
  const tx = left?.outgoing
  const fps = p.sequence.fps[0],
    step = frame(fps)
  const count = (n: number) => (Number.isFinite(n) ? n / step + ' 帧' : '无限')
  const index = left ? cuts.indexOf(left) : -1
  const locked = track.locked
  const apply = (kind: TransitionKind) => {
    if (!left) return
    focusCut(track, left)
    change(left, kind, tx?.duration ?? Math.round(fps / 4) * 2 * step)
  }
  return (
    <div className="transitions scroll">
      <div className="row cut-bar">
        <strong className="ellipsis">
          {track.name} · {left ? '切点 ' + (index + 1) + ' / ' + cuts.length : '选择切点'}
        </strong>
        <div className="grow" />
        <Button
          label="上一个转场切点"
          icon={ChevronLeft}
          disabled={index < 1}
          onClick={() => focusCut(track, cuts[index - 1])}
        />
        <Button
          label="下一个转场切点"
          icon={ChevronRight}
          disabled={index + 1 >= cuts.length}
          onClick={() => focusCut(track, cuts[index + 1])}
        />
      </div>
      {left && right && cap ? (
        <div className="cut-preview">
          <button
            onClick={() => focusCut(track, left)}
            className="cut-locate"
            title="定位至切点"
            aria-label="定位至切点"
          >
            <LocateFixed size={14} />
            {code(right.start, fps)}
          </button>
          <div className="cut-neighbors">
            <div>
              <div className="ellipsis">{assetById(p, left.assetId)?.name}</div>
              <span>尾部余量</span>
              <b>{count(cap.tail)}</b>
            </div>
            <ArrowRight size={15} />
            <div>
              <div className="ellipsis">{assetById(p, right.assetId)?.name}</div>
              <span>头部余量</span>
              <b>{count(cap.head)}</b>
            </div>
          </div>
        </div>
      ) : (
        <p className="note">将同一画面轨的两个片段首尾相接，选择前一段即可设置转场。</p>
      )}
      <div className="transition-options">
        {kinds.map((k) => {
          const Icon = icons[k]
          return (
            <button
              key={k}
              aria-pressed={tx?.kind === k}
              disabled={!cap?.max || locked}
              onClick={() => apply(k)}
            >
              <span className={'tx-picture ' + k}>
                <Icon size={21} />
              </span>
              {transitionLabels[k]}
            </button>
          )
        })}
      </div>
      {left &&
        cap &&
        (locked ? (
          <p className="note tx-warn">此轨道已锁定，解锁后可以修改转场。</p>
        ) : !cap.max ? (
          <p className="note tx-warn">
            余量不足。请先修剪前段尾部和后段头部，各留出至少 1 帧源素材，再将两段接紧。每个片段至少需要 2 帧。
          </p>
        ) : (
          <>
            {tx && (
              <div className="tx-settings">
                <div className="row">
                  <strong>时长</strong>
                  <span className="mono muted">{(tx.duration / T).toFixed(2)} s</span>
                  <div className="grow" />
                  <Button
                    icon={Trash2}
                    label="移除转场"
                    onClick={() =>
                      E.edit('移除转场', (p) => {
                        setTransition(p, left.id, undefined)
                      })
                    }
                  />
                </div>
                <RangeField
                  label="转场帧数"
                  value={tx.duration / step}
                  change={(n, live) => change(left, tx.kind, n * step, live)}
                  step={2}
                  min={2}
                  max={cap.max / step}
                  unit="帧"
                />
              </div>
            )}
            <p className="note">当前切点最多 {count(cap.max)}。转场向两边等长延伸，音频和时间线长度不变。</p>
          </>
        ))}
    </div>
  )
}
export function TransitionBadge({ track, clip, zoom }: { track: Track; clip: Clip; zoom: number }) {
  const tx = clip.outgoing!
  const width = (tx.duration / T) * zoom
  const Icon = icons[tx.kind]
  function adjust(e: React.PointerEvent, sign: number) {
    e.stopPropagation()
    if (track.locked || e.button !== 0) return
    focusCut(track, clip)
    const x = e.clientX
    const apply = (event: PointerEvent, live: boolean) =>
      change(clip, tx.kind, tx.duration + ((sign * 2 * (event.clientX - x)) / zoom) * T, live)
    pointerSession(
      e,
      (event) => apply(event, true),
      (event) => apply(event, false),
      E.cancelPreview,
    )
  }
  const name = transitionLabels[tx.kind]
  return (
    <button
      className="transition-badge"
      style={{ width: Math.max(14, width), left: (endOf(clip) / T) * zoom }}
      aria-label={'编辑' + name}
      title={name + ' · ' + tx.duration / E.step + ' 帧'}
      onClick={() => focusCut(track, clip)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {width >= 32 && !track.locked && <i onPointerDown={(e) => adjust(e, -1)} />}
      <Icon size={13} />
      {width > 95 && name}
      {width >= 32 && !track.locked && <i onPointerDown={(e) => adjust(e, 1)} />}
    </button>
  )
}
