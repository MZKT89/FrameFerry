import { useState, useMemo, useEffect, useRef } from 'react'
import { produce } from 'immer'
import {
  RectangleVertical,
  RectangleHorizontal,
  Square,
  CopyPlus,
  ScanLine,
  LoaderCircle,
} from 'lucide-react'
import { editor as E, useEditor } from '../editor'
import { type Project, aspect, sizes } from '../core/project'
import { code } from '../core/time'
import { type Layout, canAlign } from '../core/reframe'
import { applyLayout } from '../render/reframe'
import { Transport } from '../playback/transport'
import { reason } from '../adapters/media'
import { Popup, Button } from './common'
import './canvas.css'

export function SafeGuides({ width, height }: { width: number; height: number }) {
  return (
    <svg className="safe-guides" aria-label="画面安全区" viewBox={'0 0 ' + width + ' ' + height}>
      {[5, 10].map((v) => (
        <rect
          key={v}
          vectorEffect="non-scaling-stroke"
          fill="none"
          x={(width * v) / 100}
          y={(height * v) / 100}
          width={width * (1 - v / 50)}
          height={height * (1 - v / 50)}
        />
      ))}
    </svg>
  )
}
function LayoutPreview({ project, time }: { project: Project; time: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const deck = useRef<Transport | null>(null)
  const [error, setError] = useState<string>()
  const [waiting, setWaiting] = useState(true)
  const { width, height } = project.sequence
  useEffect(() => {
    const transport = (deck.current = new Transport(project))
    transport.quality = 360
    const dispose = transport.attach(canvas.current!)
    return () => {
      transport.reset()
      dispose()
      deck.current = null
    }
  }, [])
  useEffect(() => {
    let active = true
    setWaiting(true)
    const transport = deck.current!
    void transport.sync(project, undefined, time).then(() => {
      if (active) {
        setError(transport.snapshot().error)
        setWaiting(false)
      }
    })
    return () => {
      active = false
    }
  }, [project, time])
  return (
    <div className="layout-preview">
      <div
        className="layout-picture"
        style={{ aspectRatio: width + '/' + height, width: Math.min(252, (296 * width) / height) }}
      >
        <canvas ref={canvas} />
        {!error && <SafeGuides width={width} height={height} />}
        {waiting && <LoaderCircle className="spinner" />}
        {error && <span role="alert">{error}</span>}
      </div>
      <div className="row">
        <ScanLine size={14} />
        <span className="mono">{code(time, project.sequence.fps[0])}</span>
        <span>· 安全区 5% / 10%</span>
      </div>
    </div>
  )
}
const formats = [
  { name: '横屏', icon: RectangleHorizontal, ratio: '16:9' },
  { name: '竖屏', icon: RectangleVertical, ratio: '9:16' },
  { name: '方形', icon: Square, ratio: '1:1' },
] as const

export function CanvasDialog() {
  const s = useEditor(),
    p = s.project
  const { width, height } = p.sequence
  const [shape, setShape] = useState(width > height ? 0 : width < height ? 1 : 2)
  const [short, setShort] = useState(Math.min(width, height))
  const [main, setMain] = useState<Layout['main']>('keep')
  const [align, setAlign] = useState(false)
  const [message, setMessage] = useState('')
  const [name, setName] = useState<string>()
  const [time] = useState(E.deck.time)
  const presets = sizes.filter(([w, h]) => aspect(w, h) === formats[shape].ratio)
  const [w, h] = presets.find((v) => Math.min(...v) === short) ?? presets[0]
  const title = name ?? p.name + ' · ' + formats[shape].name
  const layout = useMemo(() => ({ width: w, height: h, main, subtitles: align }), [w, h, main, align])
  const preview = useMemo(() => produce(p, (draft) => applyLayout(draft, layout)), [p, layout])
  const alignable = p.tracks.some((t) => !t.locked && t.clips.some(canAlign))
  const locks = p.tracks.some((t) => t.kind !== 'audio' && t.locked && t.clips.length)
  const close = () => {
    if (!E.s.busy) E.patch({ modal: undefined })
  }
  async function save() {
    setMessage('')
    try {
      await E.layoutCopy(layout, title)
    } catch (e) {
      setMessage(reason(e))
    }
  }
  return (
    <Popup title="调整画幅" className="canvas-dialog" close={close}>
      <div className="canvas-options">
        <LayoutPreview project={preview} time={time} />
        <div className="canvas-fields">
          <div className="layout-shapes">
            {formats.map(({ name, ratio, icon: Icon }, i) => (
              <button
                key={name}
                aria-label={name + ' ' + ratio}
                aria-pressed={i === shape}
                onClick={() => setShape(i)}
              >
                <Icon size={22} />
                <span>
                  {name} <span className="mono">{ratio}</span>
                </span>
              </button>
            ))}
          </div>
          <div className="field">
            <span>画布尺寸</span>
            <select
              value={w}
              aria-label="画布尺寸"
              onChange={(e) => setShort(Math.min(...presets.find((v) => v[0] === +e.target.value)!))}
            >
              {presets.map(([a, b]) => (
                <option key={a} value={a}>
                  {a} × {b}　·　{Math.min(a, b)}p
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <span>主视频</span>
            <div className="segment">
              {(['keep', 'fit', 'fill'] as const).map((f) => (
                <Button
                  key={f}
                  label={'主视频' + { keep: '保持原设置', fit: '适配', fill: '填充' }[f]}
                  active={main === f}
                  onClick={() => setMain(f)}
                >
                  {{ keep: '保持', fit: '适配', fill: '填充' }[f]}
                </Button>
              ))}
            </div>
          </div>
          {alignable && (
            <label className="row">
              <input type="checkbox" checked={align} onChange={(e) => setAlign(e.target.checked)} />
              将静态字幕排入 10% 安全区
            </label>
          )}
          <p className="note">
            {main === 'fill'
              ? '填充会裁去超出画幅的边缘。'
              : main === 'fit'
                ? '适配保留完整源画面，空白区域显示为黑色。'
                : ''}
            片段位置按宽高比例换算。{locks ? '锁定轨保留原参数。' : ''}安全线仅用于监看。
          </p>
          <div className="field">
            <span>副本名称</span>
            <input
              aria-label="副本名称"
              maxLength={120}
              value={title}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <p className="note">另存会打开新副本，并带入当前编辑。原工程文件保持不变。</p>
          {message && <p role="alert">{message}</p>}
        </div>
      </div>
      <footer>
        <Button label="取消" onClick={close} disabled={!!s.busy}>
          取消
        </Button>
        <div className="grow" />
        <Button
          label="应用到当前工程"
          tone="solid"
          onClick={() => E.setLayout(layout)}
          disabled={!!s.busy || preview === p}
        >
          应用到当前工程
        </Button>
        <Button
          label="另存并打开副本"
          icon={CopyPlus}
          tone="primary"
          disabled={!!s.busy || !title.trim()}
          onClick={() => void save()}
        >
          {s.busy || '另存并打开副本'}
        </Button>
      </footer>
    </Popup>
  )
}
