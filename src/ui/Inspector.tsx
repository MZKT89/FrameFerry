import { sourceEnd } from '../core/source'
import { Speed } from './Speed'
import { EffectStack } from './Effects'
import { Mixer } from './Mixer'
import { TextEditor } from './TextEditor'
import { applyStyle } from '../core/captions'
import { Motion } from './Motion'
import { X, Save, CircleAlert, RefreshCw, Link2, Unlink, Music2, Volume2, VolumeX, Undo2 } from 'lucide-react'
import { editor as E, useEditor } from '../editor'
import { aspect, lengthOf, findClip, endOf, assetById } from '../core/project'
import { code } from '../core/time'
import { basename, desktop } from '../adapters/media'
import { Button, Row, TimeInput } from './common'

export function Inspector() {
  const s = useEditor(),
    p = s.project,
    a = E.source,
    seq = p.sequence
  const selected = findClip(p, s.selected[0])
  const several = s.selected.length > 1
  const hasAudio = s.selected.some((id) => {
    const c = findClip(p, id)
    return (
      c &&
      c.clip.freezeAt == null &&
      !!assetById(p, c.clip.assetId)?.channels &&
      !(c.clip.pairId && c.track.kind === 'video')
    )
  })
  const allMuted =
    hasAudio &&
    s.selected.every((id) => {
      const c = findClip(p, id)
      return (
        !c ||
        c.clip.freezeAt != null ||
        !assetById(p, c.clip.assetId)?.channels ||
        (c.clip.pairId && c.track.kind === 'video') ||
        c.clip.mute
      )
    })
  const commonText = several && s.selected.every((key) => findClip(p, key)?.clip.text)
  const tabs: string[][] = []
  if (selected && !several) {
    if (selected.clip.text) tabs.push(['text', '文字'])
    if (selected.track.kind !== 'audio') tabs.push(['motion', '画面'])
    if (selected.track.kind === 'video') tabs.push(['fx', '效果'])
    if (hasAudio) tabs.push(['sound', '音频'])
    if (selected.clip.assetId && assetById(p, selected.clip.assetId)?.kind !== 'image')
      tabs.push(['speed', '速度'])
    tabs.push(['timing', '剪辑'])
  }
  const tab = tabs.find((t) => t[0] === s.inspectorTab)?.[0] ?? tabs[0]?.[0]
  const range = s.marks[s.source ?? 'sequence']
  return (
    <aside className={'panel inspector' + (s.inspector ? ' raised' : '')}>
      <div className="panel-head">
        <h2>
          {a
            ? '素材属性'
            : several
              ? '已选择 ' + s.selected.length + ' 个片段'
              : selected
                ? '片段属性'
                : '工程属性'}
        </h2>
        <div className="grow" />
        <Button
          className="show-inspector"
          icon={X}
          label="收起属性"
          onClick={() => E.patch({ inspector: false })}
        />
      </div>
      {tabs.length > 1 && (
        <div className="segment inspector-tabs">
          {tabs.map(([key, label]) => (
            <Button
              key={key}
              label={label + '属性'}
              active={tab === key}
              onClick={() => E.patch({ inspectorTab: key })}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      <div className="scroll" key={tab}>
        {a ? (
          <div className="info">
            <h3 title={a.name}>{a.name}</h3>
            <div className="selection-info">
              <Row label="入点">
                <TimeInput
                  value={range?.start ?? 0}
                  fps={seq.fps[0]}
                  label="素材入点"
                  update={(t) => {
                    void E.deck.seek(t)
                    E.mark('i')
                  }}
                />
              </Row>
              <Row label="出点（含）">
                <TimeInput
                  value={(range?.end ?? a.duration) - E.step}
                  fps={seq.fps[0]}
                  label="素材出点"
                  update={(t) => {
                    void E.deck.seek(t)
                    E.mark('o')
                  }}
                />
              </Row>
              <Row label="选段长度">
                <span className="mono">{code(range ? range.end - range.start : a.duration, seq.fps[0])}</span>
              </Row>
            </div>
            <Row label="类型">{{ video: '视频', audio: '音频', image: '图片' }[a.kind]}</Row>
            <Row label="编码">{a.codec === 'h264' ? 'H.264' : a.codec.toUpperCase()}</Row>
            {a.kind !== 'audio' && (
              <Row label="分辨率">
                {a.width} × {a.height}
              </Row>
            )}
            {a.kind === 'video' && a.nominalFPS > 0 && (
              <Row label="帧率">
                {+a.nominalFPS.toFixed(3)} fps {a.vfr && ' · VFR'}
              </Row>
            )}
            {a.kind !== 'image' && (
              <>
                <Row label="时长">
                  <span className="mono">{code(a.duration, seq.fps[0])}</span>
                </Row>
                {a.timeBase && <Row label="时间基">{a.timeBase}</Row>}
                <hr />
                <Row label="音频">{a.channels ? a.audioCodec?.toUpperCase() || '有音轨' : '无音轨'}</Row>
                {a.channels > 0 && (
                  <>
                    <Row label="声道">
                      {a.channels === 1 ? '单声道' : a.channels === 2 ? '立体声' : a.channels}
                    </Row>
                    <Row label="采样率">{a.sampleRate ? a.sampleRate + ' Hz' : '未知'}</Row>
                  </>
                )}
              </>
            )}
            <hr />
            <Button icon={Link2} label="替换素材" tone="solid" onClick={() => E.linkDialog(a.id)}>
              替换素材
            </Button>
            <Row label="文件大小">{(a.bytes / 1048576).toFixed(2)} MB</Row>
          </div>
        ) : several ? (
          <div className="info">
            <h3>批量编辑</h3>
            {commonText && (
              <Button
                label="将首选样式用于所选文字"
                tone="solid"
                onClick={() => E.edit('统一所选样式', (q) => applyStyle(q, s.selected[0], s.selected))}
              >
                统一为首选文字的样式
              </Button>
            )}
            <div className="row group-actions">
              <Button tone="solid" icon={Link2} label="联动所选" onClick={() => E.linkClips(true)}>
                联动
              </Button>
              <Button
                tone="solid"
                icon={Unlink}
                label="解除所选联动"
                disabled={!s.selected.some((k) => findClip(p, k)?.clip.linkId)}
                onClick={() => E.linkClips(false)}
              >
                解除联动
              </Button>
            </div>
            {hasAudio && (
              <Button
                tone="solid"
                icon={allMuted ? Volume2 : VolumeX}
                label="切换所选片段静音"
                onClick={() => E.muteClips(!allMuted)}
              >
                {allMuted ? '恢复声音' : '全部静音'}
              </Button>
            )}
            <hr />
            <p className="note">拖动任意选中片段可整组移动。按住 Shift 点按可调整选择。</p>
          </div>
        ) : selected?.clip.text && tab === 'text' ? (
          <TextEditor key={selected.clip.id} clip={selected.clip} />
        ) : selected && tab === 'speed' ? (
          <Speed clip={selected.clip} track={selected.track} />
        ) : selected && tab === 'fx' ? (
          <EffectStack clip={selected.clip} />
        ) : selected && tab === 'sound' ? (
          <Mixer clip={selected.clip} track={selected.track} />
        ) : selected && tab === 'motion' ? (
          <Motion clip={selected.clip} />
        ) : selected ? (
          <div className="info">
            <h3>{assetById(p, selected.clip.assetId)?.name ?? selected.track.name}</h3>
            {hasAudio || selected.clip.pairId ? (
              <div className="row group-actions">
                {hasAudio && (
                  <Button
                    tone="solid"
                    icon={allMuted ? Volume2 : VolumeX}
                    label="切换原声静音"
                    onClick={() => E.muteClips(!allMuted)}
                  >
                    {allMuted ? '恢复声音' : '静音'}
                  </Button>
                )}
                {selected.clip.pairId ? (
                  <Button tone="solid" icon={Undo2} label="重新连接原声" onClick={() => void E.reattach()}>
                    重连原声
                  </Button>
                ) : (
                  selected.track.kind === 'video' && (
                    <Button tone="solid" icon={Music2} label="提取到独立音轨" onClick={() => E.detach()}>
                      分离原声
                    </Button>
                  )
                )}
              </div>
            ) : null}
            <Row label="所在轨道">{selected.track.name}</Row>
            <Row label="开始位置">
              <TimeInput
                value={selected.clip.start}
                fps={seq.fps[0]}
                label="片段开始"
                update={(t) => E.move(selected.clip.id, selected.track.id, t)}
              />
            </Row>
            <Row label="时长">
              <TimeInput
                value={selected.clip.duration}
                fps={seq.fps[0]}
                label="片段时长"
                update={(t) => E.trim(selected.clip.id, 'right', selected.clip.start + t)}
              />
            </Row>
            {!selected.clip.text && selected.clip.freezeAt == null && (
              <>
                <Row label="源入点">
                  <span className="mono">{code(selected.clip.sourceIn, seq.fps[0])}</span>
                </Row>
                <Row label="源出点（含）">
                  <span className="mono">{code(sourceEnd(selected.clip) - 1, seq.fps[0])}</span>
                </Row>
              </>
            )}
            <hr />
            <div className="row nudge">
              <span className="muted">片头</span>
              <Button label="片头向前一帧" tone="solid" onClick={() => E.trimBy('left', -1)}>
                − 1 帧
              </Button>
              <Button label="片头向后一帧" tone="solid" onClick={() => E.trimBy('left', 1)}>
                + 1 帧
              </Button>
            </div>
            <div className="row nudge">
              <span className="muted">片尾</span>
              <Button label="片尾向前一帧" tone="solid" onClick={() => E.trimBy('right', -1)}>
                − 1 帧
              </Button>
              <Button label="片尾向后一帧" tone="solid" onClick={() => E.trimBy('right', 1)}>
                + 1 帧
              </Button>
            </div>
            <Button label="定位到片头" onClick={() => E.deck.seek(selected.clip.start)}>
              定位片头
            </Button>
            <Button label="定位到片尾" onClick={() => E.deck.seek(endOf(selected.clip) - E.step)}>
              定位片尾
            </Button>
          </div>
        ) : (
          <div className="info">
            <h3>{p.name}</h3>
            <Row label="画幅">{aspect(seq.width, seq.height)}</Row>
            <Row label="分辨率">
              {seq.width} × {seq.height}
            </Row>
            <Row label="帧率">{seq.fps[0]} fps</Row>
            <Row label="色彩空间">SDR · Rec. 709</Row>
            <Row label="音频">48 kHz · 立体声</Row>
            <hr />
            <Row label="时长">
              <span className="mono">{code(lengthOf(p), seq.fps[0])}</span>
            </Row>
            <Row label="工程文件">{s.path ? basename(s.path) : '未保存'}</Row>
            {!s.path && (
              <Button icon={Save} tone="solid" label="保存工程" onClick={() => E.save()}>
                保存工程
              </Button>
            )}
          </div>
        )}
        {s.engineError && (
          <div className="engine-warning">
            <CircleAlert size={16} />
            {s.engineError}
            <Button icon={RefreshCw} label="重试" onClick={() => E.boot()} />
          </div>
        )}
        {desktop && s.engine && !a && (
          <div className="engine-info">
            <i />
            {s.engine.ffmpeg.replace(' version ', ' ')} · 本地处理
          </div>
        )}
      </div>
    </aside>
  )
}
