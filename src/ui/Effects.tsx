import { useEffect, useRef } from 'react'
import {
  Aperture,
  ArrowDown,
  ArrowUp,
  CircleDashed,
  Contrast,
  Eye,
  EyeOff,
  Frame,
  Pipette,
  Plus,
  RotateCcw,
  Scan,
  SlidersHorizontal,
  Sun,
  Trash2,
  Blend,
} from 'lucide-react'
import {
  activeEffects,
  createEffect,
  effectName,
  colorLabels,
  addEffect,
  reorderEffect,
  removeEffect,
  grades,
  type Effect,
  type ColorParameter,
} from '../core/effects'
import { findClip, type Clip, endOf } from '../core/project'
import { editor as E, useEditor } from '../editor'
import { Button } from './common'
import { RangeField } from './NumberField'
import { ColorField } from './TextEditor'
import './effects.css'

function add(v: Effect) {
  const key = E.s.selected[0]
  const item = findClip(E.p, key)
  if (!item || item.track.kind !== 'video') return
  if (E.updateClips('添加' + effectName(v), (c) => addEffect(c, v))) {
    E.patch({ inspector: true, inspectorTab: 'fx', effectId: v.id, picking: undefined })
    if (E.deck.time < item.clip.start || E.deck.time >= endOf(item.clip)) void E.deck.seek(item.clip.start)
  }
}
export function EffectLibrary({ grade = false }: { grade?: boolean }) {
  const { project: p, selected } = useEditor()
  const enabled = selected.length > 0 && selected.every((id) => findClip(p, id)?.track.kind === 'video')
  const tools = [
    { icon: Frame, make: () => ({ ...createEffect('mask'), shape: 'rect' as const }), label: '矩形蒙版' },
    { icon: CircleDashed, make: () => createEffect('mask'), label: '椭圆蒙版' },
    { icon: Pipette, make: () => createEffect('key'), label: '色度抠像' },
    { icon: Blend, make: () => createEffect('blur'), label: '高斯模糊' },
    { icon: Aperture, make: () => createEffect('vignette'), label: '暗角' },
  ]
  return (
    <div className="fx-library scroll">
      <div className="row fx-intro">
        {grade ? '调色工具' : '画面特效'}
        <div className="grow" />
        {enabled && <span className="muted">{selected.length} 个片段</span>}
      </div>
      {!enabled && <p className="note">选择时间线上的视频或图片后添加。</p>}
      {grade ? (
        <div className="grade-list">
          <Button
            icon={SlidersHorizontal}
            tone="primary"
            label="添加基础调色"
            disabled={!enabled}
            onClick={() => add(createEffect('color'))}
          >
            添加基础调色
          </Button>
          <div className="row fx-intro">调色预设</div>
          {grades.map((g, i) => {
            const Icon = [Sun, Scan, Contrast][i]
            return (
              <button
                key={g.name}
                disabled={!enabled}
                className="grade"
                aria-label={'添加调色预设 ' + g.name}
                onClick={() => add({ ...createEffect('color'), ...g.values })}
              >
                <span className={'grade-mark g' + i}>
                  <Icon size={23} />
                </span>
                <div>
                  <b>{g.name}</b>
                  <div>
                    {Object.keys(g.values)
                      .slice(0, 3)
                      .map((k) => colorLabels[k as ColorParameter])
                      .join(' · ')}
                  </div>
                </div>
                <span className="grow" />
                <Plus size={15} />
              </button>
            )
          })}
        </div>
      ) : (
        <div className="fx-cards">
          {tools.map(({ label, icon: Icon, make }, index) => (
            <button
              key={label}
              className="fx-card"
              disabled={!enabled}
              aria-label={'添加' + label}
              onClick={() => add(make())}
            >
              <div className={'fx-mark e' + index}>
                <Icon size={29} />
              </div>
              <div className="row">
                {label}
                <span className="grow" />
                <Plus size={14} />
              </div>
            </button>
          ))}
        </div>
      )}
      {!!enabled && <p className="note">在右侧「效果」中调整参数和叠加顺序。</p>}
    </div>
  )
}
type ParamValue = string | number | boolean
function Parameters({
  effect: v,
  update,
}: {
  effect: Effect
  update: (fields: Record<string, ParamValue>, live?: boolean) => void
}) {
  const { picking } = useEditor()
  const slider = (key: string, name: string, min = 0, max = 100, step = 1, unit = '%', reset = 0) => {
    const val = (v as unknown as Record<string, number>)[key]
    return (
      <div className="effect-line row" key={key}>
        <button title={'双击重置' + name} onDoubleClick={() => update({ [key]: reset })}>
          {name}
        </button>
        <RangeField
          label={name}
          min={min}
          max={max}
          step={step}
          value={val}
          unit={unit}
          change={(n, live) => update({ [key]: n }, live)}
        />
      </div>
    )
  }
  switch (v.kind) {
    case 'color':
      return (
        <>
          {Object.entries(colorLabels).map(([k, name]) =>
            k === 'exposure' ? slider(k, name, -3, 3, 0.05, 'EV') : slider(k, name, -100, 100, 1, ''),
          )}
        </>
      )
    case 'mask':
      return (
        <>
          <div className="row mask-shape">
            <div className="segment grow">
              <Button
                icon={Frame}
                label="改为矩形"
                active={v.shape === 'rect'}
                onClick={() => update({ shape: 'rect' })}
              >
                矩形
              </Button>
              <Button
                icon={CircleDashed}
                label="改为椭圆"
                active={v.shape === 'ellipse'}
                onClick={() => update({ shape: 'ellipse' })}
              >
                椭圆
              </Button>
            </div>
            <Button active={v.inverted} label="反转蒙版" onClick={() => update({ inverted: !v.inverted })}>
              反转
            </Button>
          </div>
          {slider('feather', '羽化', 0, 100, 1, '%', 12)}
          {slider('width', '宽度', 1, 200, 0.5, '%', 70)}
          {slider('height', '高度', 1, 200, 0.5, '%', 70)}
          {slider('x', '中心 X', -50, 150, 0.5, '%', 50)}
          {slider('y', '中心 Y', -50, 150, 0.5, '%', 50)}
          {slider('angle', '角度', -360, 360, 1, '°')}
        </>
      )
    case 'key':
      return (
        <>
          <div className="row key-color">
            <span>抠取颜色</span>
            <span className="grow" />
            <ColorField label="抠取颜色" value={v.color} change={(color) => update({ color })} />
            <Button
              icon={Pipette}
              label={picking === v.id ? '取消取色' : '从监看画面取色'}
              active={picking === v.id}
              onClick={() => {
                E.deck.pause()
                E.patch({ picking: picking === v.id ? undefined : v.id })
              }}
            />
          </div>
          {slider('threshold', '强度', 0, 100, 0.5, '%', 22)}
          {slider('softness', '柔化', 0, 100, 0.5, '%', 10)}
          {slider('spill', '去溢色', 0, 100, 1, '%', 32)}
        </>
      )
    case 'blur':
      return slider('radius', '半径', 0, 64, 0.5, 'px', 12)
    case 'vignette':
      return (
        <>
          {slider('amount', '强度', 0, 100, 1, '%', 60)}
          {slider('radius', '范围', 0, 100, 1, '%', 42)}
          {slider('softness', '过渡', 0, 100, 1, '%', 65)}
        </>
      )
  }
}
export function EffectStack({ clip: c }: { clip: Clip }) {
  const { effectId } = useEditor()
  const ref = useRef<HTMLDivElement>(null)
  const list = c.effects ?? []
  const chosen = list.find((v) => v.id === effectId)
  const active = effectId === '' ? undefined : (chosen ?? list.at(-1))
  useEffect(() => {
    const el = ref.current?.querySelector('.fx-item.opened')
    if (el) el.scrollIntoView({ block: 'nearest' })
  }, [active?.id, list.indexOf(active!)])
  const edit = (name: string, cb: (item: Clip) => void, live = false) => E.updateClips(name, cb, live, [c.id])
  return (
    <div className="inspector-section effect-stack" ref={ref}>
      <div className="row section-label">
        片段效果
        <span className="count">
          {activeEffects(c).length} / {list.length}
        </span>
        <span className="grow" />
        <Button
          label={c.bypass ? '恢复全部效果' : '旁路全部效果'}
          active={c.bypass}
          disabled={!list.length}
          icon={c.bypass ? EyeOff : Eye}
          onClick={() =>
            edit('切换全部效果', (item) => {
              item.bypass = !item.bypass
            })
          }
        >
          {c.bypass ? '已旁路' : '旁路'}
        </Button>
      </div>
      {list.map((v, i) => {
        const name = effectName(v)
        const update = (fields: Record<string, ParamValue>, live = false) =>
          edit(
            '调整' + name,
            (item) => {
              Object.assign(item.effects![i], fields)
            },
            live,
          )
        return (
          <div
            className={
              'fx-item' + (v === active ? ' opened' : '') + (c.bypass || !v.enabled ? ' bypass' : '')
            }
            key={v.id}
          >
            <div className="row fx-head">
              <Button
                icon={v.enabled ? Eye : EyeOff}
                label={(v.enabled ? '关闭' : '启用') + name}
                size={14}
                onClick={() => update({ enabled: !v.enabled })}
              />
              <button
                aria-label={'编辑' + name}
                className="grow item-title"
                onClick={() => E.patch({ effectId: v === active ? '' : v.id, picking: undefined })}
              >
                {name}
              </button>
              <Button
                icon={ArrowUp}
                label={'上移' + name}
                size={14}
                disabled={!i}
                onClick={() => edit('效果上移', (clip) => reorderEffect(clip, v.id, -1))}
              />
              <Button
                icon={ArrowDown}
                label={'下移' + name}
                size={14}
                disabled={i === list.length - 1}
                onClick={() => edit('效果下移', (clip) => reorderEffect(clip, v.id, 1))}
              />
              <Button
                icon={RotateCcw}
                label={'重置' + name}
                size={14}
                onClick={() =>
                  edit('重置' + name, (clip) => {
                    const fresh = createEffect(v.kind, v.id)
                    if (fresh.kind === 'mask' && v.kind === 'mask') fresh.shape = v.shape
                    clip.effects![i] = fresh
                  })
                }
              />
              <Button
                icon={Trash2}
                label={'移除' + name}
                size={14}
                onClick={() => edit('移除' + name, (item) => removeEffect(item, v.id))}
              />
            </div>
            {v === active && (
              <div className="fx-params">
                <Parameters effect={v} update={update} />
              </div>
            )}
          </div>
        )
      })}
      {!list.length && <p className="note">未添加效果。可调节曝光、对比度和色温，或添加蒙版等效果。</p>}
      <div className="row stack-add">
        <Button icon={Plus} label="插入调色" tone="solid" onClick={() => add(createEffect('color'))}>
          调色
        </Button>
        <Button
          icon={Plus}
          label="浏览画面特效"
          tone="solid"
          onClick={() => E.patch({ binTab: 'effects', inspector: false })}
        >
          画面特效
        </Button>
      </div>
      {list.length > 0 && <p className="note">从上到下依次渲染，双击参数名称可重置。</p>}
    </div>
  )
}
