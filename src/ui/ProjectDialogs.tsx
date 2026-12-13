import {
  CalendarClock,
  FolderOpen,
  Link2,
  Trash2,
  Search,
  FolderSearch,
  History,
  FileVideo2,
} from 'lucide-react'
import { Button, Popup } from './common'
import { editor as E, useEditor } from '../editor'
import { resources, basename } from '../adapters/media'
import { assetById } from '../core/project'
import { remember } from '../adapters/recovery'
import './projects.css'

const close = () => E.patch({ modal: undefined })
const date = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export function ProjectDialogs() {
  const s = useEditor()
  if (s.modal === 'restore')
    return (
      <Popup title="恢复未保存的工程" close={close} className="library">
        <div className="form">
          <p className="note">
            {s.drafts.length ? '恢复后将打开独立副本。保存时可以选择新位置。' : '没有待恢复的工程。'}
          </p>
          {s.drafts.map((d) => (
            <div className="library-item" key={d.key}>
              <History size={18} />
              <div className="grow">
                <h3 className="ellipsis">{d.name}</h3>
                <span className="note">{date(d.at)}</span>
              </div>
              <Button
                label={'移除恢复记录 ' + d.name}
                icon={Trash2}
                onClick={() => void E.removeDraft(d.key)}
              />
              <Button
                label={'恢复 ' + d.name}
                tone="primary"
                onClick={() => {
                  close()
                  E.restore(d.key)
                }}
              >
                恢复
              </Button>
            </div>
          ))}
        </div>
        <footer>
          <Button label="稍后再说" tone="solid" onClick={close}>
            稍后再说
          </Button>
        </footer>
      </Popup>
    )
  if (s.modal === 'recent')
    return (
      <Popup title="最近打开的工程" close={close} className="library">
        <div className="form">
          {s.recent.length ? (
            s.recent.map((f) => (
              <div key={f.path} className="library-item">
                <CalendarClock size={18} />
                <div className="grow">
                  <h3 className="ellipsis" title={f.path}>
                    {f.name}
                  </h3>
                  <div className="ellipsis note" title={f.path}>
                    {date(f.at)}　{basename(f.path)}
                  </div>
                </div>
                <Button
                  label={'打开 ' + f.name}
                  tone="solid"
                  onClick={() => {
                    close()
                    E.open(f.path)
                  }}
                >
                  打开
                </Button>
              </div>
            ))
          ) : (
            <p className="note">保存或打开工程后可在这里继续剪辑。</p>
          )}
        </div>
        <footer>
          {!!s.recent.length && (
            <Button label="清空最近列表" onClick={() => E.patch({ recent: remember() })}>
              清空列表
            </Button>
          )}
          <div className="grow" />
          <Button
            label="打开其他工程"
            tone="primary"
            icon={FolderOpen}
            onClick={() => {
              close()
              E.open()
            }}
          >
            打开其他工程
          </Button>
        </footer>
      </Popup>
    )
  if (s.modal === 'link') {
    const a = assetById(s.project, s.relinkId)
    const missing = s.project.assets.filter((a) => !resources.get(a.id)?.url)
    return (
      <Popup
        title={a && resources.get(a.id)?.url ? '替换素材' : '重新链接素材'}
        close={() => {
          if (!s.busy) close()
        }}
        className="library"
      >
        <div className="form">
          {a && (
            <div className="library-item">
              <FileVideo2 />
              <div className="grow">
                <h3>{a.name}</h3>
                <p className="note ellipsis" title={a.uri}>
                  {a.uri}
                </p>
                <p className="note">
                  {(a.bytes / 1048576).toFixed(2)} MB · SHA-256 {a.fingerprint.slice(0, 12)}…
                </p>
              </div>
            </div>
          )}
          {!!missing.length && (
            <p className="note">
              有 {missing.length} 个离线文件。选择目录可按指纹批量找回，文件改名也能识别。
            </p>
          )}
          {!a &&
            missing.map((m) => (
              <button key={m.id} className="library-item" onClick={() => E.patch({ relinkId: m.id })}>
                <Link2 size={17} />
                <span className="grow ellipsis">{m.name}</span>
                <Search size={14} />
              </button>
            ))}
          {s.busy && <span className="note">{s.busy}</span>}
        </div>
        <footer>
          <Button label="取消" disabled={!!s.busy} onClick={close}>
            取消
          </Button>
          {!!missing.length && (
            <Button
              label="按目录重新链接"
              tone="solid"
              disabled={!!s.busy}
              icon={FolderSearch}
              onClick={() => void E.relink(true)}
            >
              查找目录
            </Button>
          )}
          {a && (
            <Button
              label="选择新的素材文件"
              tone="primary"
              disabled={!!s.busy}
              icon={Link2}
              onClick={() => void E.relink()}
            >
              选择文件
            </Button>
          )}
        </footer>
      </Popup>
    )
  }
  return null
}
