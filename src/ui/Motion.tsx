import {
  Diamond,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  FlipHorizontal2,
  FlipVertical2,
  RotateCw,
  Trash2,
} from 'lucide-react'
import {
  type Param,
  property,
  valueAt,
  setKey,
  removeKey,
  moveKey,
  resetProperty,
  easeNames,
  type Easing,
  visibleKeys,
  neutral,
  type Spatial,
  setSpatial,
  resetTransform,
} from '../core/animation'
import { type Clip } from '../core/project'
import { clamp, code } from '../core/time'
import { editor as E, useDeck, useEditor } from '../editor'
import { Button, TimeInput } from './common'
import { NumberField, RangeField } from './NumberField'
import './parameters.css'

export function KeyedField({
  clip: c,
  prop: p,
  slider = false,
}: {
  clip: Clip
  prop: Param
  slider?: boolean
}) {
  const { time } = useDeck(),
    s = useEditor()
  const { name, unit, min, max, step } = property[p]
  const local = clamp(time - c.start, 0, c.duration)
  const keys = visibleKeys(c, p),
    on = keys.some((k) => k.at === local)
  const prev = keys.findLast((k) => k.at < local),
    next = keys.find((k) => k.at > local)
  const value = valueAt(c, p, local)
  const activate = () => {
    if (E.s.property !== p) E.patch({ property: p })
  }
  function toggle() {
    E.deck.pause()
    activate()
    E.updateClips((on ? '删除' : '添加') + name + '关键帧', (target, at) => {
      if (on) removeKey(target, p, at)
      else setKey(target, p, at, valueAt(target, p, at))
    })
  }
  const actions = (
    <div className="key-actions row">
      <Button
        label={'上一个' + name + '关键帧'}
        icon={ChevronLeft}
        size={14}
        disabled={!prev}
        onClick={() => {
          activate()
          if (prev) void E.deck.seek(c.start + prev.at)
        }}
      />
      <button
        className={'diamond' + (on ? ' on' : keys.length ? ' enabled' : '')}
        aria-label={(on ? '移除' : '添加') + name + '关键帧'}
        title={(on ? '移除' : '添加') + name + '关键帧'}
        onClick={toggle}
      >
        <Diamond size={13} fill={on ? 'currentColor' : 'none'} />
      </button>
      <Button
        label={'下一个' + name + '关键帧'}
        icon={ChevronRight}
        size={14}
        disabled={!next}
        onClick={() => {
          activate()
          if (next) void E.deck.seek(c.start + next.at)
        }}
      />
    </div>
  )
  const input = {
    label: name,
    value,
    min,
    max,
    step,
    unit,
    activate,
    change: (v: number, live: boolean) => E.adjust({ [p]: v }, live),
  }
  return (
    <div className={'prop-line' + (s.property === p ? ' current' : '') + (slider ? ' with-range' : '')}>
      <div className="row">
        <button className="prop-name ellipsis" title={'查看' + name + '关键帧'} onClick={activate}>
          {name}
        </button>
        {!slider && <NumberField {...input} />}
        <div className="grow" />
        {actions}
        <Button
          icon={RotateCcw}
          label={'重置' + name}
          size={13}
          onClick={() => E.updateClips('重置' + name, (t) => resetProperty(t, p))}
        />
      </div>
      {slider && <RangeField {...input} />}
    </div>
  )
}
export function KeyEditor({ clip, prop }: { clip: Clip; prop: Param }) {
  const { time } = useDeck(),
    s = useEditor()
  const fps = s.project.sequence.fps[0],
    name = property[prop].name
  const list = visibleKeys(clip, prop)
  const local = clamp(time - clip.start, 0, clip.duration)
  const active = list.findLast((k) => k.at <= local) ?? list[0]
  if (!active) return null
  function jump(t: number) {
    void E.deck.seek(clip.start + t)
  }
  return (
    <div className="key-edit">
      <div className="row key-title">
        <Diamond size={12} />
        {name}关键帧
        <span className="grow" />
        {list.indexOf(active) + 1} / {list.length}
      </div>
      <div className="key-ticks">
        {list.map((k) => (
          <button
            key={k.at}
            title={code(k.at, fps)}
            className={k.at === active.at ? 'here' : ''}
            aria-label={name + '关键帧 ' + k.at / E.step}
            onClick={() => jump(k.at)}
          >
            <Diamond size={10} fill="currentColor" />
            {+k.value.toFixed(2)}
          </button>
        ))}
      </div>
      <div className="row">
        <TimeInput
          label={name + '关键帧时间'}
          fps={fps}
          value={active.at}
          update={(v) => {
            const to = clamp(v, 0, clip.duration)
            if (E.updateClips('移动关键帧', (c) => moveKey(c, prop, active.at, to))) jump(to)
          }}
        />
        <select
          aria-label={name + '关键帧插值'}
          className="grow"
          title="此关键帧到下一帧之间的插值"
          value={active.ease}
          onChange={(e) =>
            E.updateClips('改变关键帧插值', (c) =>
              setKey(c, prop, active.at, active.value, e.target.value as Easing),
            )
          }
        >
          {Object.entries(easeNames).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <Button
          label={'删除选中' + name + '关键帧'}
          icon={Trash2}
          size={13}
          onClick={() => E.updateClips('移除关键帧', (c) => removeKey(c, prop, active.at))}
        />
      </div>
      <div className="row key-end">
        <span className="note">时间相对片头</span>
        <div className="grow" />
        <Button
          label={'在片尾添加' + name + '关键帧'}
          disabled={list.at(-1)?.at === clip.duration}
          onClick={() => {
            if (
              E.updateClips('设置片尾关键帧', (c) =>
                setKey(c, prop, c.duration, valueAt(c, prop, c.duration)),
              )
            )
              jump(clip.duration)
          }}
        >
          添加到片尾
        </Button>
      </div>
    </div>
  )
}
export function Motion({ clip: c }: { clip: Clip }) {
  const { property: p } = useEditor(),
    { time } = useDeck()
  const area = c.spatial ?? neutral
  const set = (v: Partial<Spatial>, live = false) =>
    E.updateClips('设置画面布局', (clip) => setSpatial(clip, v), live)
  const input = (
    key: 'left' | 'right' | 'top' | 'bottom' | 'anchorX' | 'anchorY',
    label: string,
    limit: number,
  ) => (
    <label className="row scalar">
      {label}
      <NumberField
        label={label}
        value={area[key]}
        min={0}
        max={limit}
        unit="%"
        step={0.2}
        change={(v, live) => set({ [key]: v }, live)}
      />
    </label>
  )
  return (
    <div className="inspector-section">
      <div className="row section-label">
        变换
        <div className="grow" />
        <Button
          label="重置画面变换"
          icon={RotateCcw}
          size={14}
          onClick={() => E.updateClips('重置变换', resetTransform)}
        />
      </div>
      <div className="row fit-line">
        {!c.text && (
          <div className="segment grow">
            {(['fit', 'fill'] as const).map((key, i) => (
              <Button
                key={key}
                active={area.fit === key}
                label={i ? '填充画布' : '适配画布'}
                onClick={() => set({ fit: key })}
              >
                {i ? '填充' : '适配'}
              </Button>
            ))}
          </div>
        )}
        <Button
          icon={FlipHorizontal2}
          label="水平镜像"
          active={area.flipX}
          onClick={() => set({ flipX: !area.flipX })}
        />
        <Button
          icon={FlipVertical2}
          label="垂直镜像"
          active={area.flipY}
          onClick={() => set({ flipY: !area.flipY })}
        />
        <Button
          icon={RotateCw}
          label="顺时针旋转 90°"
          onClick={() => E.adjust({ rotation: valueAt(c, 'rotation', time - c.start) + 90 })}
        />
      </div>
      {(['scale', 'x', 'y', 'rotation', 'opacity'] as Param[]).map((prop) => (
        <KeyedField key={prop} clip={c} prop={prop} />
      ))}
      {p && p !== 'gain' && <KeyEditor clip={c} prop={p} />}
      <hr />
      <details>
        <summary>锚点与裁剪</summary>
        <div className="spatial-grid">
          {input('anchorX', '锚点 X', 100)}
          {input('anchorY', '锚点 Y', 100)}
          {input('left', '裁左', 99 - area.right)}
          {input('right', '裁右', 99 - area.left)}
          {input('top', '裁上', 99 - area.bottom)}
          {input('bottom', '裁下', 99 - area.top)}
        </div>
      </details>
    </div>
  )
}
