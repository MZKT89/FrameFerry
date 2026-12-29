import { previews, usePreviews } from '../adapters/preview'
import { TransitionLibrary } from './Transitions'
import { EffectLibrary } from './Effects'
import { TextLibrary } from './TextLibrary'
import { SubtitleLibrary } from './CaptionList'
import { useState } from 'react'
import {
  AudioLines,
  Image as Picture,
  Film,
  FileWarning,
  Plus,
  FolderOpen,
  Search,
  X,
  Clapperboard,
  FolderInput,
  LoaderCircle,
} from 'lucide-react'
import { editor as E, useEditor } from '../editor'
import { resources, describe } from '../adapters/media'
import { code } from '../core/time'
import { startAsset } from './gestures'
import { Button } from './common'

export function Bin() {
  usePreviews()
  const s = useEditor(),
    p = s.project
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState(false)
  const tab = s.binTab ?? 'media'
  const tabs = [
    ['media', '媒体'],
    ['text', '文字'],
    ['subtitles', '字幕'],
    ['effects', '特效'],
    ['transitions', '转场'],
    ['grade', '调色'],
  ] as const
  const missing = p.assets.filter((a) => !resources.get(a.id)?.url).length
  const files = p.assets.filter((a) => a.name.toLowerCase().includes(query.toLowerCase()))
  return (
    <section className="bin panel" aria-label="素材箱">
      <div className="panel-head">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            aria-pressed={tab === key}
            className={'bin-tab' + (tab === key ? ' tab' : '')}
            onClick={() => E.patch({ binTab: key })}
          >
            {label}
          </button>
        ))}
        <div className="grow" />
        {tab === 'media' && (
          <Button
            icon={search ? X : Search}
            label="搜索素材"
            onClick={() => {
              setSearch(!search)
              setQuery('')
            }}
            active={search}
          />
        )}
      </div>
      {tab === 'transitions' ? (
        <TransitionLibrary />
      ) : tab === 'effects' || tab === 'grade' ? (
        <EffectLibrary grade={tab === 'grade'} />
      ) : tab === 'text' ? (
        <TextLibrary />
      ) : tab === 'subtitles' ? (
        <SubtitleLibrary key={s.project.id} />
      ) : (
        <>
          <div className="media-tools">
            <Button
              icon={Plus}
              label="导入素材"
              hotkey="⌘I"
              tone="primary"
              disabled={!!s.busy}
              onClick={E.pick}
              size={15}
            >
              导入
            </Button>
            {search ? (
              <input
                autoFocus
                placeholder="搜索文件名"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearch(false)
                    setQuery('')
                  }
                }}
              />
            ) : (
              <span className="muted" role="status">
                {s.busy ? (
                  <>
                    <LoaderCircle className="spinner" size={14} />
                    {s.busy}
                  </>
                ) : (
                  <>
                    本地素材 <span className="count">{p.assets.length}</span>
                  </>
                )}
              </span>
            )}
          </div>
          {!s.busy && !!missing && (
            <button className="offline-bar" onClick={() => E.linkDialog()}>
              <FileWarning size={16} />
              {missing} 项离线<span>重新链接</span>
            </button>
          )}
          {!p.assets.length ? (
            <div className="media-empty">
              <button className="dropzone" onClick={E.pick} disabled={!!s.busy}>
                <FolderInput size={32} strokeWidth={1.45} />
                <b>拖入或点击导入素材</b>
                <span>视频、音频、图片</span>
              </button>
              <Button icon={Clapperboard} label="载入示例素材" onClick={E.sample} disabled={!!s.busy}>
                载入示例素材
              </Button>
              <Button icon={FolderOpen} label="打开工程" hotkey="⌘O" onClick={() => E.open()}>
                打开工程
              </Button>
            </div>
          ) : (
            <div className="media-scroll scroll">
              <div className="media-grid">
                {files.map((a) => {
                  const resource = resources.get(a.id)
                  const Icon = { audio: AudioLines, image: Picture, video: Film }[a.kind]
                  const checking = !!s.checkingMedia && !resource
                  const offline = !checking && !resource?.url
                  return (
                    <div
                      key={a.id}
                      className={
                        'asset ' + (s.source === a.id ? 'current ' : '') + (offline ? 'offline' : '')
                      }
                    >
                      <button
                        disabled={!!s.busy}
                        draggable={false}
                        onPointerDown={(e) => {
                          if (!s.busy && !offline) startAsset(e, a)
                        }}
                        className="asset-button"
                        onClick={() => E.showSource(a)}
                        aria-label={'预览 ' + a.name}
                        title={a.name + ' · ' + describe(a)}
                      >
                        <div className={'thumb' + (a.hasAlpha && !offline ? ' alpha-grid' : '')}>
                          {checking ? (
                            <LoaderCircle className="spinner" size={20} aria-label="正在检查素材" />
                          ) : offline ? (
                            <span className="offline-badge">
                              <FileWarning size={18} />
                              离线
                            </span>
                          ) : resource?.thumb ? (
                            <img draggable={false} src={resource.thumb} alt="" />
                          ) : (
                            <Icon size={30} />
                          )}
                          {previews.selected(a) && <span className="preview-badge">代理</span>}
                          {a.kind !== 'image' && !offline && (
                            <span className="duration mono">
                              {a.channels > 0 && <AudioLines size={11} />}
                              {code(a.duration, p.sequence.fps[0], true)}
                            </span>
                          )}
                        </div>
                        <span className="caption">
                          <Icon size={13} />
                          <span className="ellipsis">{a.name}</span>
                        </span>
                      </button>
                      {!offline && !s.busy && (
                        <Button
                          icon={Plus}
                          size={14}
                          className="asset-add"
                          label={'追加 ' + a.name}
                          onClick={() => E.append(a)}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
              {!files.length && <p className="note">没有匹配的素材</p>}
            </div>
          )}
        </>
      )}
    </section>
  )
}
