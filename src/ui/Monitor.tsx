import { SpeechPreview } from './Speech'
import { PreviewBar } from './PreviewDialog'
import { SafeGuides } from './CanvasDialog'
import { CanvasControls } from './CanvasControls'
import { memo, useEffect, useRef } from 'react'
import {
  ScanLine,
  ChevronDown,
  AudioLines,
  Play,
  Pause,
  StepBack,
  StepForward,
  Maximize,
  Minimize,
  LoaderCircle,
  Plus,
  X,
} from 'lucide-react'
import { editor as E, useDeck, useEditor } from '../editor'
import { scrubMonitor } from './gestures'
import { code } from '../core/time'
import { aspect } from '../core/project'
import { Logo, Button, TimeInput } from './common'

function Screen() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const s = useEditor(),
    d = useDeck()
  const asset = E.source
  const { width, height } = asset?.width ? asset : s.project.sequence
  useEffect(() => E.deck.attach(canvas.current!), [])
  return (
    <div className="screen" onDoubleClick={() => E.patch({ cinema: !s.cinema })}>
      <canvas
        ref={canvas}
        data-rendered={d.rendered}
        data-source={d.preview?.source}
        data-edge={d.preview?.edge}
        aria-label="WebGL2 监看"
        style={{ aspectRatio: width + '/' + height }}
      />
      {!asset && s.guides && <SafeGuides width={width} height={height} />}
      {!s.checkingMedia && !s.rough && !s.speechOpen && <CanvasControls />}
      {!asset && !s.checkingMedia && s.speechOpen && s.speech && <SpeechPreview review={s.speech} />}
      {s.checkingMedia ? (
        <div className="screen-msg">
          <LoaderCircle className="spinner" size={22} />
          <span>{s.busy}</span>
        </div>
      ) : d.error ? (
        <div className="screen-msg error">{d.error}</div>
      ) : d.waiting ? (
        <div className="preview-wait" role="status">
          <LoaderCircle className="spinner" size={14} />
          {d.playing ? '正在缓冲' : '正在定位'}
        </div>
      ) : !E.deck.length ? (
        <div className="screen-msg">
          <Logo />
          <span>时间线预览</span>
        </div>
      ) : asset?.kind === 'audio' ? (
        <div className="screen-msg">
          <AudioLines size={48} />
          <span>{asset.name}</span>
        </div>
      ) : null}
    </div>
  )
}
const PlayerButtons = memo(function PlayerButtons({
  playing,
  enabled,
  hasMark,
  cinema,
}: {
  playing: boolean
  enabled: boolean
  hasMark: boolean
  cinema: boolean
}) {
  const deck = E.deck
  return (
    <>
      <div className="player-buttons">
        <Button
          icon={StepBack}
          label="上一帧"
          hotkey="←"
          onClick={() => deck.stepBy(-1)}
          disabled={!enabled}
        />
        <Button
          icon={playing ? Pause : Play}
          className="play"
          label={playing ? '暂停' : '播放'}
          hotkey="空格"
          size={19}
          onClick={deck.toggle}
          disabled={!enabled}
        />
        <Button
          icon={StepForward}
          label="下一帧"
          hotkey="→"
          onClick={() => deck.stepBy(1)}
          disabled={!enabled}
        />
      </div>
      <div className="row transport-extra">
        <Button
          label="设入点"
          hotkey="I"
          onClick={() => E.mark('i')}
          disabled={!enabled}
          className="key-button"
        >
          I
        </Button>
        <Button
          label="设出点"
          hotkey="O"
          onClick={() => E.mark('o')}
          disabled={!enabled}
          className="key-button"
        >
          O
        </Button>
        {hasMark && <Button label="清除入出点" icon={X} size={13} onClick={() => E.clearMarks()} />}
        <Button
          icon={cinema ? Minimize : Maximize}
          label={cinema ? '退出放大' : '放大监看'}
          onClick={() => E.patch({ cinema: !cinema })}
        />
      </div>
    </>
  )
})

function TransportControls() {
  const d = useDeck(),
    s = useEditor(),
    deck = E.deck,
    fps = s.project.sequence.fps[0]
  const mark = s.marks[s.source ?? 'sequence']
  const pct = deck.length ? (100 * d.time) / deck.length : 0
  return (
    <>
      <div className="scrub" aria-label="监看进度" onPointerDown={scrubMonitor}>
        <div className="trough">
          {mark && deck.length > 0 && (
            <span
              className="marked"
              style={{
                left: (100 * mark.start) / deck.length + '%',
                width: (100 * (mark.end - mark.start)) / deck.length + '%',
              }}
            />
          )}
          <div style={{ width: pct + '%' }} />
          <i style={{ left: pct + '%' }} />
        </div>
      </div>
      <div className="transport">
        <div className="time-display mono">
          <TimeInput value={d.time} fps={fps} update={(t) => deck.seek(t)} />
          <span className="total-time"> / {code(deck.length, fps)}</span>
        </div>
        <PlayerButtons playing={d.playing} enabled={!!deck.length} hasMark={!!mark} cinema={s.cinema} />
      </div>
    </>
  )
}
export function Monitor() {
  const { project: p, picking, guides } = useEditor()
  const a = E.source
  const picture = a?.width ? a : p.sequence
  return (
    <section className="monitor panel">
      <div className="panel-head">
        <Button label="时间线监看" active={!a} onClick={() => E.timeline()}>
          时间线
        </Button>
        {a && (
          <>
            <span className="pill">素材</span>
            <span className="ellipsis muted">{a.name}</span>
          </>
        )}
        <div className="grow" />
        {a && (
          <Button label="追加选段" hotkey="E" icon={Plus} tone="primary" size={14} onClick={() => E.append()}>
            追加选段
          </Button>
        )}
        {picking && (
          <Button icon={X} label="退出画面取色" active onClick={() => E.patch({ picking: undefined })}>
            点击取色 · Esc 取消
          </Button>
        )}
        <PreviewBar />
        {a ? (
          <span className="ratio mono">{aspect(picture.width, picture.height)}</span>
        ) : (
          <>
            <Button
              label={guides ? '隐藏安全区' : '显示安全区'}
              icon={ScanLine}
              active={guides}
              onClick={() => E.patch({ guides: !guides })}
            />
            <button
              className="ratio mono"
              aria-label="调整画幅"
              title="调整工程画幅或另存副本"
              onClick={E.requestCanvas}
            >
              {aspect(picture.width, picture.height)}
              <ChevronDown size={12} />
            </button>
          </>
        )}
      </div>
      <Screen />
      <TransportControls />
    </section>
  )
}
