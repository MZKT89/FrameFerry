import { useState, useMemo, useRef, useEffect } from 'react'
import { ArrowDownToLine, FileUp, Heading, Plus, Text, Subtitles, Search } from 'lucide-react'
import { captions } from '../core/captions'
import { endOf } from '../core/project'
import { templates, defaultText, faces } from '../core/text'
import { code, up } from '../core/time'
import { editor as E, useDeck, useEditor } from '../editor'
import { Button } from './common'
import './text.css'

export function TextLibrary() {
  return (
    <div className="text-library scroll">
      <div className="row text-add">
        <Button
          label="添加标题"
          icon={Heading}
          tone="primary"
          onClick={() => E.addText(defaultText('title'))}
        >
          添加标题
        </Button>
        <Button label="添加正文" icon={Text} tone="solid" onClick={() => E.addText(defaultText('body'))}>
          添加正文
        </Button>
      </div>
      <div className="row text-heading">
        文字模板<span className="count">{templates.length}</span>
      </div>
      {templates.map((t) => (
        <button
          className="template"
          aria-label={'使用模板 ' + t.name}
          key={t.name}
          onClick={() => E.addText({ role: t.role, content: t.sample, style: { ...t.style } })}
        >
          <div className="template-preview">
            <span
              style={{
                fontFamily: faces[t.style.family],
                fontWeight: t.style.bold ? 700 : 400,
                color: t.style.color,
                fontSize: Math.round(12 + t.style.size * 0.09),
                background: t.style.bgOpacity ? t.style.background : 'transparent',
                borderRadius: t.style.radius / 3,
              }}
            >
              {t.sample}
            </span>
          </div>
          <div className="row">
            <span>{t.name}</span>
            <div className="grow" />
            <Plus size={14} />
          </div>
        </button>
      ))}
    </div>
  )
}
export function SubtitleLibrary() {
  const { project: p, selected } = useEditor()
  const [query, setQuery] = useState('')
  const all = useMemo(() => captions(p), [p])
  const list = useMemo(
    () =>
      all.filter((c) => !query || c.text!.content.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
    [all, query],
  )
  const fps = p.sequence.fps[0]
  const { time } = useDeck()
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const itemHeight = 56
  const first = Math.max(0, Math.floor(top / itemHeight) - 4)
  const current = selected[0]
  useEffect(() => {
    if (!ref.current) return
    const i = list.findIndex((c) => c.id === current)
    if (i < 0) return
    const viewport = ref.current,
      y = i * itemHeight
    if (y < viewport.scrollTop || y + itemHeight > viewport.scrollTop + viewport.clientHeight)
      viewport.scrollTop = Math.max(0, y - 24)
  }, [current, query])
  return (
    <>
      <div className="subtitle-tools row">
        <Button label="导入 SRT" size={15} icon={FileUp} tone="primary" onClick={() => void E.importSrt()}>
          导入 SRT
        </Button>
        <Button
          label="添加字幕"
          size={14}
          icon={Plus}
          tone="solid"
          onClick={() => E.addText(defaultText('subtitle'))}
        >
          添加字幕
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
          <b>导入 UTF-8 字幕</b>
          <p>
            拖入 .srt，或在播放头处添加字幕。
            <br />
            双击片段可继续编辑。
          </p>
        </div>
      ) : (
        <>
          <div className="caption-search row">
            <Search size={14} />
            <input
              value={query}
              type="search"
              placeholder="查找字幕"
              aria-label="查找字幕"
              onChange={(e) => {
                setQuery(e.target.value)
                if (ref.current) ref.current.scrollTop = 0
                setTop(0)
              }}
            />
            <span className="count">{list.length}</span>
          </div>
          <div className="subtitle-list scroll" ref={ref} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
            <div style={{ height: list.length * itemHeight, position: 'relative' }}>
              {list.slice(first, first + Math.ceil(innerHeight / itemHeight) + 9).map((c, j) => {
                const i = first + j,
                  active = c.start <= time && time < endOf(c)
                return (
                  <button
                    key={c.id}
                    aria-label={'第 ' + (i + 1) + ' 条字幕'}
                    title={c.text!.content}
                    className={
                      'cue-card' + (selected.includes(c.id) ? ' selected' : '') + (active ? ' current' : '')
                    }
                    style={{ top: i * itemHeight, height: itemHeight - 4 }}
                    onClick={(e) => {
                      if (e.metaKey || e.shiftKey || e.ctrlKey) {
                        E.select(
                          selected.includes(c.id) ? selected.filter((k) => k !== c.id) : [...selected, c.id],
                        )
                        return
                      }
                      E.timeline(up(c.start, E.step))
                      E.editText(c.id, false)
                    }}
                    onDoubleClick={() => E.editText(c.id)}
                  >
                    <div className="row">
                      <span>{i + 1}</span>
                      <span className="mono">
                        {code(c.start, fps, true)} – {code(endOf(c), fps, true)}
                      </span>
                    </div>
                    <span className="ellipsis">{c.text!.content || '空白字幕'}</span>
                  </button>
                )
              })}
            </div>
            {!list.length && <div className="note">没有匹配的字幕</div>}
          </div>
          <div className="row caption-foot">
            <Button
              label="选中列表字幕"
              disabled={!list.length}
              onClick={() => E.select(list.map((c) => c.id))}
            >
              全选
            </Button>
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
