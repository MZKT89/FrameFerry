import { PreviewDialog } from './PreviewDialog'
import { CanvasDialog } from './CanvasDialog'
import { useState } from 'react'
import {
  Ratio,
  ChevronDown,
  FolderOpen,
  FilePlus2,
  Save,
  SaveAll,
  Import,
  ArrowUpFromLine,
  PanelRight,
  Check,
  Keyboard,
  Undo2,
  Redo2,
  History,
  RotateCcw,
  Files,
} from 'lucide-react'
import { Button, Logo, Popup, useOutside } from './common'
import { editor as E, useEditor } from '../editor'
import { newProject, sequence, sizes, aspect, lengthOf } from '../core/project'
import { type FPS, rates } from '../core/time'
import { ProjectDialogs } from './ProjectDialogs'
import { ExportDialog } from './Export'
import { desktop } from '../adapters/media'
import { SpeechBadge } from './Speech'

const shortcutList = [
  ['新建、打开工程', '⌘ N  /  ⌘ O'],
  ['保存、另存为', '⌘ S  /  ⇧ ⌘ S'],
  ['导入本地素材', '⌘ I'],
  ['播放或暂停', '空格'],
  ['上一帧、下一帧', '←  /  →'],
  ['撤销、重做', '⌘ Z  /  ⇧ ⌘ Z'],
  ['设入点、设出点、追加选段', 'I  /  O  /  E'],
  ['分割、删除、波纹删除', '⌘ B  /  ⌫  /  ⇧ ⌫'],
  ['复制、剪切、粘贴', '⌘ C  /  ⌘ X  /  ⌘ V'],
  ['联动、解除联动', '⌘ L  /  ⇧ ⌘ L'],
  ['全选、追加选择', '⌘ A  /  ⇧ 点击'],
  ['框选、临时忽略吸附', '空白处拖动  /  ⌥ 拖动'],
  ['导出、适配全片', '⌘ E  /  ⇧ Z'],
  ['放大、缩小时间轴', '+  /  −'],
  ['放大监看、退出', '双击画面  /  Esc'],
]
function Menu() {
  const [visible, set] = useState(false)
  const { path } = useEditor()
  const ref = useOutside(() => set(false))
  return (
    <div className="menu-wrap" ref={ref}>
      <Button label="文件" active={visible} onClick={() => set(!visible)}>
        文件
        <ChevronDown size={12} />
      </Button>
      {visible && (
        <div className="popup menu" onClick={() => set(false)} role="menu">
          <button onClick={E.requestNew}>
            <FilePlus2 />
            新建工程<kbd>⌘ N</kbd>
          </button>
          <button onClick={() => E.open()}>
            <FolderOpen />
            打开工程…<kbd>⌘ O</kbd>
          </button>
          <hr />
          {desktop && (
            <button onClick={() => E.patch({ modal: 'recent' })}>
              <Files />
              最近使用…
            </button>
          )}
          <button onClick={() => void E.drafts()}>
            <History />
            恢复未保存工程…
          </button>
          {desktop && path && (
            <button onClick={() => E.open(path, true)}>
              <RotateCcw />
              打开上次保存副本
            </button>
          )}
          <button onClick={() => E.save()}>
            <Save />
            保存<kbd>⌘ S</kbd>
          </button>
          <button onClick={() => E.save(true)}>
            <SaveAll />
            另存为…<kbd>⇧ ⌘ S</kbd>
          </button>
          <hr />
          <button onClick={E.requestCanvas}>
            <Ratio />
            调整画幅与另存副本…
          </button>
          <button onClick={E.pick}>
            <Import />
            导入素材…<kbd>⌘ I</kbd>
          </button>
          <button onClick={() => E.patch({ modal: 'shortcuts' })}>
            <Keyboard />
            键盘快捷键<kbd>?</kbd>
          </button>
        </div>
      )}
    </div>
  )
}
export function Header() {
  const { project: p, dirty, path, inspector, cinema, autoSaved, autoError } = useEditor()
  return (
    <header className="topbar">
      <div className="row">
        <div className="brand">
          <Logo />
          <b>帧渡</b>
          <span>FrameFerry</span>
        </div>
        <i className="split" />
        <Menu />
        <Button
          icon={Undo2}
          label={'撤销' + (E.history.undoName ? ' · ' + E.history.undoName : '')}
          hotkey="⌘Z"
          onClick={E.undo}
          disabled={!E.history.undoName}
        />
        <Button
          icon={Redo2}
          label={'重做' + (E.history.redoName ? ' · ' + E.history.redoName : '')}
          hotkey="⇧⌘Z"
          onClick={E.redo}
          disabled={!E.history.redoName}
        />
      </div>
      <div className="title-line">
        <span className="ellipsis" title={p.name}>
          {p.name}
        </span>
        <span
          title={autoError || '恢复副本不会覆盖手动保存的工程'}
          className={'status' + (autoError ? ' warning' : autoSaved ? ' recovered' : '')}
        >
          {dirty ? (
            <>
              <i />
              {autoError ? '自动保存失败' : autoSaved ? '已存恢复副本' : '未保存'}
            </>
          ) : path ? (
            <>
              <Check size={13} />
              已保存
            </>
          ) : (
            '新工程'
          )}
        </span>
      </div>
      <div className="row header-right">
        {!desktop && <span className="web-tag">浏览器预览</span>}
        {E.s.speech && !E.s.rough && !E.s.speechOpen && <SpeechBadge review={E.s.speech} />}
        {!cinema && !E.s.rough && !E.s.speechOpen && (
          <Button
            icon={PanelRight}
            label="显示属性"
            active={inspector}
            className="show-inspector"
            onClick={() => E.patch({ inspector: !inspector })}
          />
        )}
        <Button
          icon={Keyboard}
          label="键盘快捷键"
          hotkey="?"
          onClick={() => E.patch({ modal: 'shortcuts' })}
        />
        <Button icon={Save} label="保存工程" hotkey="⌘S" onClick={() => E.save()} />
        <i className="split" />
        <Button
          icon={ArrowUpFromLine}
          label={lengthOf(p) ? '导出' : '添加片段后即可导出'}
          hotkey="⌘E"
          tone="primary"
          onClick={E.requestExport}
          disabled={!lengthOf(p) || !!E.s.busy}
        >
          导出
        </Button>
      </div>
    </header>
  )
}
const close = () => E.patch({ modal: undefined })
function NewProject() {
  const [name, setName] = useState('未命名项目')
  const [choice, setChoice] = useState(0)
  const [fps, setFps] = useState<FPS>(30)
  return (
    <Popup title="新建工程" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const [w, h] = sizes[choice]
          E.reset(newProject(name.trim() || '未命名项目', sequence(w, h, fps)))
        }}
      >
        <div className="form">
          <label>
            工程名称
            <input
              autoFocus
              maxLength={120}
              value={name}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            画布大小
            <select value={choice} onChange={(e) => setChoice(+e.target.value)}>
              {sizes.map(([w, h], i) => (
                <option value={i} key={i}>
                  {aspect(w, h)}　 {w} × {h}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span>帧率</span>
            <div className="segment">
              {rates.map((f) => (
                <Button key={f} label={f + ' fps'} active={fps === f} onClick={() => setFps(f)}>
                  {f} fps
                </Button>
              ))}
            </div>
          </div>
          <p className="note">SDR · Rec. 709　/　48 kHz 立体声</p>
        </div>
        <footer>
          <Button label="取消" onClick={close}>
            取消
          </Button>
          <Button label="创建工程" tone="primary" type="submit">
            创建工程
          </Button>
        </footer>
      </form>
    </Popup>
  )
}
export function Dialogs() {
  const s = useEditor()
  if (s.modal === 'preview') return <PreviewDialog />
  if (s.modal === 'canvas') return <CanvasDialog />
  if (s.modal === 'export') return <ExportDialog />
  if (s.modal === 'new') return <NewProject />
  if (s.modal === 'shortcuts')
    return (
      <Popup title="键盘快捷键" close={close}>
        <div className="form">
          {shortcutList.map(([key, val]) => (
            <div className="shortcut" key={key}>
              {key}
              <kbd>{val}</kbd>
            </div>
          ))}
        </div>
      </Popup>
    )
  if (s.modal === 'discard')
    return (
      <Popup title="保存工程更改？" close={close}>
        <div className="form">
          <p>放弃后将丢失「{s.project.name}」上次保存以来的更改。</p>
        </div>
        <footer>
          <Button tone="danger" label="放弃更改" onClick={() => E.discard(false)}>
            放弃更改
          </Button>
          <div className="grow" />
          <Button label="取消" onClick={close}>
            取消
          </Button>
          <Button label="保存" tone="primary" onClick={() => E.discard(true)}>
            保存
          </Button>
        </footer>
      </Popup>
    )
  return <ProjectDialogs />
}
