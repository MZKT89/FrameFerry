import { useRef, useState } from 'react'
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  Bold,
  Italic,
  Scissors,
  Combine,
  CopyCheck,
  RotateCcw,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { type TextStyle, fonts, defaultText, templates } from '../core/text'
import { type Clip, endOf, findClip } from '../core/project'
import { captions, applyStyle } from '../core/captions'
import { editor as E, useEditor } from '../editor'
import { NumberField } from './NumberField'
import { CaptionStyles } from './CaptionStyles'
import { Button, TimeInput } from './common'

export function ColorField({
  label,
  value,
  change,
}: {
  label: string
  value: string
  change: (v: string) => void
}) {
  const [draft, set] = useState<string>()
  const cancel = useRef(false)
  return (
    <div className="color-field row">
      <input
        type="color"
        aria-label={label}
        title={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
      <input
        aria-label={label + '色值'}
        autoCapitalize="off"
        maxLength={7}
        spellCheck={false}
        onFocus={(e) => {
          cancel.current = false
          e.currentTarget.select()
        }}
        className="hex mono"
        value={draft ?? value.toUpperCase()}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') cancel.current = true
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          set(undefined)
          if (cancel.current || draft === undefined) return
          const hex = e.target.value.replace(/^#/, '').toLowerCase()
          if (/^[0-9a-f]{6}$/.test(hex)) change('#' + hex)
          else E.notice('请输入 6 位十六进制颜色值')
        }}
      />
    </div>
  )
}
export function TextEditor({ clip: c }: { clip: Clip }) {
  const { project: p } = useEditor()
  const ref = useRef<HTMLTextAreaElement>(null)
  const { role, content, style: s } = c.text!
  const [composing, compose] = useState<string>()
  const subtitle = role === 'subtitle'
  const fps = p.sequence.fps[0]
  const { track, index } = findClip(p, c.id)!
  const other = track.clips[index + 1]?.text?.role === role
  const editStyle = (v: Partial<TextStyle>, live = false) =>
    E.updateClips(
      '修改文字样式',
      (item) => {
        if (item.text) Object.assign(item.text.style, v)
      },
      live,
    )
  function number(key: keyof TextStyle, label: string, min: number, max: number, step = 1, unit?: string) {
    return (
      <NumberField
        label={label}
        value={s[key] as number}
        min={min}
        max={max}
        step={step}
        unit={unit}
        change={(n, live) => editStyle({ [key]: n }, live)}
      />
    )
  }
  function place(align: 'top' | 'center' | 'bottom') {
    const y = Math.round(p.sequence.height * { top: -0.365, center: 0, bottom: 0.365 }[align])
    E.adjust({ x: 0, y })
  }
  function jump(delta: number) {
    const next = track.clips[index + delta]
    if (next) E.editText(next.id)
  }
  return (
    <div className="inspector-section text-editor">
      <div className="row section-label">
        {subtitle ? '字幕内容' : role === 'title' ? '标题内容' : '正文内容'}
        <span className="grow" />
        {subtitle && (
          <>
            <Button label="上一条字幕" icon={ChevronUp} disabled={!index} onClick={() => jump(-1)} />
            <Button
              label="下一条字幕"
              icon={ChevronDown}
              disabled={!track.clips[index + 1]}
              onClick={() => jump(1)}
            />
          </>
        )}
      </div>
      <textarea
        className="text-content"
        aria-label="文字内容"
        placeholder="在此输入文字"
        ref={ref}
        rows={3}
        value={composing ?? content}
        maxLength={4096}
        spellCheck={false}
        onCompositionStart={(e) => compose(e.currentTarget.value)}
        onCompositionEnd={(e) => {
          compose(undefined)
          E.typeText(c.id, e.currentTarget.value)
        }}
        onChange={(e) => {
          if ((e.nativeEvent as InputEvent).isComposing) compose(e.target.value)
          else E.typeText(c.id, e.target.value)
        }}
        onKeyDown={(e) => {
          if (!e.nativeEvent.isComposing && e.key === 'Escape') e.currentTarget.blur()
        }}
      />
      {subtitle && (
        <div className="row subtitle-split">
          <Button
            label="字幕断句"
            title="按光标断开文字，在播放头处分割时间"
            icon={Scissors}
            size={14}
            onClick={() => E.splitText(c.id, ref.current?.selectionStart)}
          >
            断句
          </Button>
          <Button
            label="与下一条合并"
            title="保留本条的文字样式、位置，合并下一条字幕"
            icon={Combine}
            disabled={!other}
            size={14}
            onClick={() => E.mergeText(c.id)}
          >
            合并下条
          </Button>
          <div className="grow" />
          <Button
            label="样式应用到全部字幕"
            icon={CopyCheck}
            disabled={captions(p).length < 2}
            onClick={() => {
              if (E.edit('统一字幕样式', (q) => applyStyle(q, c.id)))
                E.notice('已统一字幕样式，位置与时间保持不变')
            }}
          >
            应用全部
          </Button>
        </div>
      )}
      <div className="row cue-timing">
        <TimeInput label="文字开始时间" fps={fps} value={c.start} update={(t) => E.trim(c.id, 'left', t)} />
        <span>→</span>
        <TimeInput label="文字结束时间" fps={fps} value={endOf(c)} update={(t) => E.trim(c.id, 'right', t)} />
      </div>
      <hr />
      {subtitle ? (
        <CaptionStyles clip={c} change={editStyle} />
      ) : (
        <div className="row section-label">
          文字样式
          <div className="grow" />
          <select
            aria-label="应用文字模板"
            value=""
            onChange={(e) => editStyle(templates[+e.target.value].style)}
          >
            <option disabled value="">
              套用模板
            </option>
            {templates.map((t, i) => (
              <option key={t.name} value={i}>
                {t.name}
              </option>
            ))}
          </select>
          <Button
            icon={RotateCcw}
            label="重置文字样式"
            size={14}
            onClick={() => editStyle(defaultText(role).style)}
          />
        </div>
      )}
      <div className="row style-line">
        <select
          className="grow"
          aria-label="字体"
          value={s.family}
          onChange={(e) => editStyle({ family: e.target.value as TextStyle['family'] })}
        >
          {Object.entries(fonts).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
        {number('size', '字号', 12, 320, 1, 'px')}
        <Button label="加粗" icon={Bold} active={s.bold} onClick={() => editStyle({ bold: !s.bold })} />
        <Button
          label="斜体"
          icon={Italic}
          active={s.italic}
          onClick={() => editStyle({ italic: !s.italic })}
        />
      </div>
      <div className="row style-line">
        <ColorField label="文字颜色" value={s.color} change={(color) => editStyle({ color })} />
        <div className="grow" />
        {(['left', 'center', 'right'] as const).map((align, i) => (
          <Button
            key={align}
            label={['左对齐', '居中对齐', '右对齐'][i]}
            icon={[AlignLeft, AlignCenter, AlignRight][i]}
            active={s.align === align}
            onClick={() => editStyle({ align })}
          />
        ))}
      </div>
      <div className="row style-line">
        <span>位置</span>
        <div className="grow" />
        <div className="segment">
          <Button label="上方居中" onClick={() => place('top')}>
            上方
          </Button>
          <Button label="画面居中" onClick={() => place('center')}>
            中间
          </Button>
          <Button label="下方居中" onClick={() => place('bottom')}>
            下方
          </Button>
        </div>
      </div>
      <div className="row style-line">
        <span>描边</span>
        <div className="grow" />
        <ColorField label="描边颜色" value={s.outline} change={(outline) => editStyle({ outline })} />
        {number('stroke', '描边宽度', 0, 32, 0.5, 'px')}
      </div>
      <div className="row style-line">
        <span>底色</span>
        <div className="grow" />
        <ColorField
          label="背景颜色"
          value={s.background}
          change={(background) => editStyle({ background })}
        />
        {number('bgOpacity', '底色不透明度', 0, 100, 1, '%')}
      </div>
      <div className="row style-line">
        <span>阴影</span>
        {number('shadow', '阴影半径', 0, 80, 0.5, 'px')}
        <div className="grow" />
        <span>圆角</span>
        {number('radius', '背景圆角', 0, 100, 1, 'px')}
      </div>
      <div className="row style-line">
        <span>行高</span>
        {number('lineHeight', '行高', 0.9, 3, 0.02, '×')}
        <div className="grow" />
        <span>行宽</span>
        {number('lineWidth', '自动换行宽度', 10, 100, 0.5, '%')}
      </div>
      <p className="note">字号按短边 1080 px 计。按回车换行，或调整行宽自动换行。</p>
    </div>
  )
}
