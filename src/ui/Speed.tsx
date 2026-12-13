import { useState } from 'react'
import { Rewind, Snowflake, RotateCcw } from 'lucide-react'
import { type Clip, type Track, assetById } from '../core/project'
import { code, seconds, ticks } from '../core/time'
import { setSpeed, setPreservePitch } from '../core/speed'
import { spanOf } from '../core/source'
import { editor as E, useEditor } from '../editor'
import { Button, Row, TimeInput } from './common'
import { NumberField, RangeField } from './NumberField'
import './speed.css'

export function Speed({ clip: c, track }: { clip: Clip; track: Track }) {
  const { project: p } = useEditor()
  const a = assetById(p, c.assetId)!
  const [length, setLength] = useState(1)
  const [ripple, setRipple] = useState(true)
  const rate = c.speed[0] / c.speed[1]
  const fps = p.sequence.fps[0]
  const adjust = (v: number, live = false) =>
    E.change('改变播放速度', (q) => setSpeed(q, c.id, v, ripple), live)
  if (c.freezeAt != null)
    return (
      <div className="inspector-section">
        <div className="row section-label">
          <Snowflake size={14} />
          定格画面
        </div>
        <Row label="画面源时刻">
          <TimeInput
            label="定格源时刻"
            fps={fps}
            value={c.freezeAt}
            update={(t) => {
              if (t >= a.duration) {
                E.notice('源时刻超出素材时长')
                return
              }
              E.updateClips('修改定格画面', (clip) => {
                clip.freezeAt = t
                clip.sourceIn = t
              })
            }}
          />
        </Row>
        <Row label="定格时长">
          <span className="mono">{code(c.duration, fps)}</span>
        </Row>
        <p className="note">在「剪辑」里修剪时长，或直接拖动定格片段边缘。定格不含原声。</p>
      </div>
    )
  return (
    <div className="inspector-section speed-editor">
      <div className="row section-label">
        常规变速
        <span className="grow" />
        <Button icon={RotateCcw} size={14} label="恢复原速" onClick={() => adjust(1)} />
      </div>
      <RangeField label="倍速" min={0.25} max={4} step={0.01} value={rate} unit="×" change={adjust} />
      <div className="speeds">
        {[0.25, 0.5, 1, 1.5, 2, 4].map((n) => (
          <Button label={'设为 ' + n + ' 倍速'} key={n} active={n === rate} onClick={() => adjust(n)}>
            {n}×
          </Button>
        ))}
      </div>
      <Row label="源长度">
        <span className="mono">{code(spanOf(c), fps)}</span>
      </Row>
      <Row label="变速时长">
        <span className="mono">
          {code(c.duration, fps)} · {+seconds(c.duration).toFixed(2)} s
        </span>
      </Row>
      <label>
        <input type="checkbox" checked={ripple} onChange={(e) => setRipple(e.target.checked)} />
        同步移动同轨后续片段
      </label>
      {!!a.channels && (
        <label>
          <input
            type="checkbox"
            checked={c.preservePitch !== false}
            onChange={(e) => E.edit('设置变速音调', (q) => setPreservePitch(q, c.id, e.target.checked))}
          />
          变速时保留音调
        </label>
      )}
      <hr />
      <div className="row section-label">播放方向</div>
      <Button
        tone="solid"
        active={!!c.reverse}
        label={c.reverse ? '恢复正放' : '倒放片段'}
        icon={Rewind}
        onClick={() => E.reverse(c.id)}
      >
        {c.reverse ? '恢复正放' : '倒放'}
      </Button>
      {!!a.channels && <span className="note">倒放默认静音，可在音频中恢复。</span>}
      {track.kind === 'video' && (
        <>
          <hr />
          <div className="row section-label">定格</div>
          <div className="row freeze-actions">
            <Button
              label="在播放头插入定格"
              icon={Snowflake}
              tone="solid"
              onClick={() => E.freeze(c.id, ticks(length))}
            >
              插入定格
            </Button>
            <span className="grow" />
            <NumberField
              label="定格时长"
              min={1 / fps}
              max={3600}
              value={length}
              step={0.05}
              unit="s"
              change={(v) => setLength(v)}
            />
          </div>
          <p className="note">取播放头所在帧，后续内容顺延。</p>
        </>
      )}
    </div>
  )
}
