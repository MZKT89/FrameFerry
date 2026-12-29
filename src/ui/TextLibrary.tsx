import { Heading, Plus, Text } from 'lucide-react'
import { templates, defaultText, faces } from '../core/text'
import { editor as E } from '../editor'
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
