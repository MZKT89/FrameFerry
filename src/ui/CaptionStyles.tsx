import { useLayoutEffect, useRef, useState } from 'react'
import { BookmarkPlus, Check, Scan, Trash2, X, RotateCcw } from 'lucide-react'
import {
  captionStyles,
  readStyles,
  saveStyle,
  removeStyle,
  sameStyle,
  type CaptionStyle,
} from '../core/captionStyles'
import { defaultStyle, templates, type TextStyle } from '../core/text'
import { type Clip, findClip } from '../core/project'
import { writable } from '../core/edit'
import { textRaster } from '../render/text'
import { safeText } from '../render/reframe'
import { editor as E } from '../editor'
import { Button } from './common'
import './captionStyles.css'

function Sample({ preset, label }: { preset: CaptionStyle; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const ctx = el.getContext('2d')
    if (!ctx) return
    const { canvas } = textRaster(
      { role: 'subtitle', style: preset.style, content: label },
      { width: 1920, height: 1080 },
    )
    const ratio = Math.min(1, (el.width - 12) / canvas.width, (el.height - 10) / canvas.height)
    const w = canvas.width * ratio,
      h = canvas.height * ratio
    ctx.clearRect(0, 0, el.width, el.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(canvas, (el.width - w) / 2, (el.height - h) / 2, w, h)
  }, [preset, label])
  return <canvas ref={ref} width="188" height="122" aria-hidden />
}

function library() {
  try {
    return { styles: readStyles(), error: '' }
  } catch {
    return { styles: [], error: '无法读取本机样式，原数据已保留' }
  }
}

export function CaptionStyles({ clip, change }: { clip: Clip; change: (v: TextStyle) => void }) {
  const [{ styles, error }, set] = useState(library)
  const [saving, save] = useState(false)
  const [name, rename] = useState('')
  const [removing, remove] = useState<CaptionStyle>()
  const [scope, target] = useState('one')
  const current = clip.text!.style
  const [chosen, choose] = useState('')
  const matched =
    styles.find((v) => chosen === v.name && sameStyle(v.style, current)) ??
    [...captionStyles, ...styles].find((v) => sameStyle(v.style, current))
  const custom = matched && styles.includes(matched)
  function pick(item: CaptionStyle) {
    choose(item.name)
    change(item.style)
    remove(undefined)
  }
  function store() {
    try {
      const updated = saveStyle(name, current)
      set({ styles: updated, error: '' })
      choose(updated.at(-1)!.name)
      save(false)
      rename('')
      E.notice('已存到本机，可在其他工程中使用')
    } catch (e) {
      E.notice(e instanceof Error ? e.message : '无法保存本机样式', true)
    }
  }
  function forget() {
    if (!removing) return
    try {
      set({ styles: removeStyle(removing), error: '' })
      remove(undefined)
      E.notice('已移除本机样式，工程内的字幕保持不变')
    } catch (e) {
      E.notice(e instanceof Error ? e.message : '无法移除本机样式', true)
    }
  }
  function align() {
    let skipped = 0,
      count = 0
    if (
      E.edit('字幕适配安全区', (p) => {
        const track = findClip(p, clip.id)!.track
        for (const t of scope === 'all' ? p.tracks : [track]) {
          if (t.kind !== 'caption') continue
          for (const c of t.clips) {
            if (c.text?.role !== 'subtitle' || (scope === 'one' && c.id !== clip.id)) continue
            writable(t)
            if (safeText(c, p.sequence)) count++
            else skipped++
          }
        }
        if (!count) throw Error('字幕含有位置、缩放或旋转动画，已保留关键帧')
      })
    )
      E.notice(
        count + ' 条字幕已下方居中，四周留出 10%' + (skipped ? '，已跳过 ' + skipped + ' 条动画字幕' : ''),
      )
  }
  return (
    <div className="caption-style-picker">
      <div className="row section-label">
        字幕样式
        <select
          className="grow"
          aria-label="应用文字模板"
          value={matched?.name ?? ''}
          onChange={(e) => {
            const item = [...captionStyles, ...styles, ...templates].find((v) => v.name === e.target.value)
            if (item) pick(item)
          }}
        >
          <option value="" disabled>
            自定义
          </option>
          <optgroup label="字幕预设">
            {captionStyles.map((v) => (
              <option key={v.name}>{v.name}</option>
            ))}
          </optgroup>
          {!!styles.length && (
            <optgroup label="我的样式">
              {styles.map((v) => (
                <option key={v.name}>{v.name}</option>
              ))}
            </optgroup>
          )}
          <optgroup label="文字模板">
            {templates.map((v) => (
              <option key={v.name}>{v.name}</option>
            ))}
          </optgroup>
        </select>
        <Button
          icon={BookmarkPlus}
          label="保存为字幕样式"
          disabled={!!error}
          size={15}
          active={saving}
          onClick={() => {
            save(!saving)
            remove(undefined)
          }}
        />
        {custom && (
          <Button
            icon={Trash2}
            label="移除本机字幕样式"
            size={14}
            onClick={() => {
              remove(matched)
              save(false)
            }}
          />
        )}
        <Button
          icon={RotateCcw}
          label="重置文字样式"
          size={14}
          onClick={() => {
            change(defaultStyle)
            remove(undefined)
          }}
        />
      </div>
      {error && (
        <p className="note" role="alert">
          {error}
        </p>
      )}
      {saving && (
        <div className="row style-save">
          <input
            className="grow"
            autoFocus
            maxLength={24}
            value={name}
            placeholder="样式名称"
            aria-label="字幕样式名称"
            onChange={(e) => rename(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                store()
              }
              if (e.key === 'Escape') {
                e.stopPropagation()
                save(false)
              }
            }}
          />
          <Button
            icon={Check}
            size={15}
            label="确认保存字幕样式"
            disabled={!name.trim()}
            tone="primary"
            onClick={store}
          />
          <Button icon={X} size={14} label="取消保存字幕样式" onClick={() => save(false)} />
        </div>
      )}
      {removing && (
        <div className="row style-save">
          <span className="grow ellipsis" title={removing.name}>
            移除「{removing.name}」？
          </span>
          <Button label="确认移除字幕样式" tone="danger" onClick={forget}>
            移除
          </Button>
          <Button label="取消移除字幕样式" onClick={() => remove(undefined)}>
            取消
          </Button>
        </div>
      )}
      <div className="caption-palette">
        {captionStyles.map((v, i) => (
          <button
            type="button"
            key={v.name}
            aria-label={'字幕预设 · ' + v.name}
            title={v.name}
            aria-pressed={sameStyle(current, v.style)}
            onClick={() => pick(v)}
          >
            <Sample preset={v} label={['白字', '重点', '底色', '纪实', '口播'][i]} />
          </button>
        ))}
      </div>
      <div className="row fit-captions">
        <select
          className="grow"
          aria-label="安全区应用范围"
          value={scope}
          onChange={(e) => target(e.target.value)}
        >
          <option value="one">当前字幕</option>
          <option value="track">本轨字幕</option>
          <option value="all">全部字幕</option>
        </select>
        <Button
          label="适配字幕安全区"
          icon={Scan}
          size={14}
          title="下方居中，四周留出 10%，保留动画"
          onClick={align}
        >
          适配安全区
        </Button>
      </div>
    </div>
  )
}
