import { useEffect, useRef, useSyncExternalStore } from 'react'
import { Volume2, VolumeX, Music2, RotateCcw, Undo2, Headphones } from 'lucide-react'
import { editor as E, useEditor } from '../editor'
import { type Clip, type Track } from '../core/project'
import { setFade, type Fade, resetProperty } from '../core/animation'
import { T, seconds, ticks, clamp } from '../core/time'
import { Button } from './common'
import { KeyedField, KeyEditor } from './Motion'
import { RangeField } from './NumberField'
import { pointerSession } from './gestures'
import './mixer.css'

const percent = (dB: number) => clamp(((dB + 60) * 100) / 60, 0, 100) + '%'
function PeakMeter() {
  const panel = useRef<HTMLDivElement>(null)
  const playing = useSyncExternalStore(E.deck.subscribe, () => E.deck.playing)
  useEffect(() => {
    const sides = Array.from(panel.current!.querySelectorAll<HTMLElement>('.peak-channel'))
    let frame = 0,
      last = performance.now()
    const held = [-100, -100],
      display = [-100, -100],
      expire = [0, 0]
    const draw = (now: number) => {
      const current = playing ? E.deck.sound.peaks() : [0, 0]
      const dt = Math.min(0.2, (now - last) / 1000)
      last = now
      for (const [i, el] of sides.entries()) {
        const value = current[i] > 0 ? 20 * Math.log10(current[i]) : -100
        display[i] = Math.max(value, display[i] - 24 * dt)
        if (value >= held[i] || now >= expire[i]) {
          held[i] = value
          expire[i] = now + 1000
        }
        el.style.setProperty('--level', percent(display[i]))
        el.style.setProperty('--hold', percent(held[i]))
        el.classList.toggle('clip-warning', held[i] >= 0)
        const text = held[i] < -60 ? '−∞' : held[i].toFixed(1)
        const readout = el.querySelector('output')!
        if (readout.textContent !== text) readout.textContent = text
      }
      if (playing) frame = requestAnimationFrame(draw)
    }
    draw(performance.now())
    return () => cancelAnimationFrame(frame)
  }, [playing])
  return (
    <div className="meter" ref={panel} aria-label="总线峰值表">
      <div className="row meter-title">
        总输出峰值
        <span className="grow" />
        <span className="mono">dBFS</span>
      </div>
      {['L', 'R'].map((side) => (
        <div key={side} className="row peak-channel">
          <span>{side}</span>
          <div className="peak-track">
            <div />
            <i />
          </div>
          <output aria-label={side === 'L' ? '左声道峰值' : '右声道峰值'} />
        </div>
      ))}
      <div className="meter-ruler">
        {[-60, -48, -36, -24, -12, 0].map((n) => (
          <span key={n}>{n}</span>
        ))}
      </div>
    </div>
  )
}

export function Mixer({ clip: c, track: t }: { clip: Clip; track: Track }) {
  const { property: p } = useEditor()
  function fade(side: Fade, label: string) {
    const offset = side === 'fadeIn' ? c.fadeInOffset : c.fadeOutOffset
    const duration = c[side] ?? 0
    const effective = clamp(duration - (offset ?? 0), 0, c.duration)
    return (
      <div className="fade-line">
        <span>{label}</span>
        <RangeField
          label={label + '时长'}
          value={seconds(effective)}
          min={0}
          max={seconds(c.duration)}
          unit="s"
          step={0.01}
          change={(v, live) => E.updateClips('调整' + label, (item) => setFade(item, side, ticks(v)), live)}
        />
      </div>
    )
  }
  return (
    <div className="inspector-section audio-controls">
      <div className="row section-label">
        声音
        <div className="grow" />
        <Button
          label={c.mute ? '恢复片段声音' : '片段静音'}
          active={c.mute}
          icon={c.mute ? VolumeX : Volume2}
          onClick={() => E.muteClips(!c.mute)}
        />
        <Button
          label={t.solo ? '取消轨道独听' : '独听此轨道'}
          active={t.solo}
          icon={Headphones}
          onClick={() => E.toggleTrack(t.id, 'solo')}
        />
        <Button
          label="重置混音"
          icon={RotateCcw}
          size={14}
          onClick={() =>
            E.updateClips('重置混音', (item) => {
              resetProperty(item, 'gain')
              setFade(item, 'fadeIn', 0)
              setFade(item, 'fadeOut', 0)
              item.mute = false
            })
          }
        />
      </div>
      <KeyedField clip={c} prop="gain" slider />
      {fade('fadeIn', '淡入')}
      {fade('fadeOut', '淡出')}
      <PeakMeter />
      {p === 'gain' && <KeyEditor clip={c} prop="gain" />}
      <div className="row">
        {c.pairId ? (
          <Button tone="solid" label="与画面重连原声" icon={Undo2} onClick={() => void E.reattach()}>
            重连原声
          </Button>
        ) : t.kind === 'video' ? (
          <Button tone="solid" label="从视频分离原声" icon={Music2} onClick={() => E.detach()}>
            分离原声
          </Button>
        ) : null}
        {t.mute ? (
          <Button label="解除轨道静音" icon={VolumeX} onClick={() => E.toggleTrack(t.id, 'mute')}>
            轨道已静音
          </Button>
        ) : null}
      </div>
      <p className="note">电平表显示播放时的双声道混音。若峰值达到 0 dBFS，请降低音量。</p>
    </div>
  )
}

export function FadePoints({ clip: c, zoom, selected }: { clip: Clip; zoom: number; selected: boolean }) {
  const width = seconds(c.duration) * zoom
  if (width < 40) return null
  return (
    <>
      {(['fadeIn', 'fadeOut'] as const).map((side, i) => {
        const value = c[side] ?? 0
        const offset = (i ? c.fadeOutOffset : c.fadeInOffset) ?? 0
        const span = clamp(value - offset, 0, c.duration)
        const w = seconds(span) * zoom
        const label = i ? '淡出' : '淡入'
        const drag = (e: React.PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation()
          E.deck.pause()
          const x = e.clientX
          let n = span
          const update = (live: boolean) =>
            E.updateClips('调整' + label, (clip) => setFade(clip, side, n), live, [c.id])
          pointerSession(
            e,
            (event) => {
              const value = seconds(span) + ((event.clientX - x) / zoom) * (i ? -1 : 1)
              n = clamp(ticks(Math.round(value * 100) / 100), 0, c.duration)
              update(true)
            },
            () => update(false),
            E.cancelPreview,
          )
        }
        return (
          <div className={'fade-mark ' + side} key={side}>
            {!!w && (
              <svg
                width={w}
                height="100%"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="fade-curve"
              >
                <path d={'M0 0 H100 L0 ' + (100 - (offset / value) * 100) + ' Z'} fill="#0e152566" />
                <path
                  d={'M0 ' + (100 - (offset / value) * 100) + ' L100 0'}
                  fill="none"
                  stroke="#9cebd6"
                  strokeWidth={1.3}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            )}
            {selected && width > 64 && (
              <button
                className="fade-point"
                title={label + ' ' + +seconds(span).toFixed(2) + ' s'}
                aria-label={'拖动音频' + label}
                style={{ [i ? 'right' : 'left']: clamp(w - 7, 10, width - 24) }}
                onPointerDown={drag}
              />
            )}
          </div>
        )
      })}
    </>
  )
}
