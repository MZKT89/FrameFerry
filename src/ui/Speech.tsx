import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Check,
  ChevronLeft,
  Clipboard,
  FileCheck2,
  FolderOpen,
  HardDrive,
  Languages,
  LoaderCircle,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  Subtitles,
  Trash2,
  X,
} from 'lucide-react'
import { editor as E, useEditor, useDeck } from '../editor'
import { type SpeechReview, useSpeech, sourceScope } from '../speech'
import {
  languages,
  modelNames,
  modelOrder,
  recommendedModel,
  type Language,
  type LocalModel,
  type Model,
  type SpeechProgress,
} from '../adapters/speech'
import { reason } from '../adapters/media'
import { speechPlan } from '../render/speech'
import type { DraftCue } from '../core/speech'
import { code } from '../core/time'
import { captionStyles, readStyles } from '../core/captionStyles'
import { safePosition } from '../render/reframe'
import { textRaster } from '../render/text'
import { Button } from './common'
import './speech.css'

type Props = { review: SpeechReview }
const builtIn = (m?: LocalModel) => !!m?.bundled && !m.filename
const fileSize = (size: number) =>
  size >= 2 ** 30 ? (size / 2 ** 30).toFixed(2) + ' GiB' : Math.round(size / 2 ** 20) + ' MiB'
const taskLabel = {
  verify: '校验模型与原片',
  decode: '提取时间线音频',
  recognize: '识别语音',
  cpu: '使用 CPU 识别',
  complete: '整理识别结果',
}
const percent = (p: SpeechProgress) => Math.min(100, Math.floor((p.done / p.total) * 100))
function activeIndex(rows: DraftCue[], time: number) {
  let low = 0,
    high = rows.length
  while (low < high) {
    const i = (low + high) >> 1
    if (rows[i].end <= time) low = i + 1
    else high = i
  }
  return low < rows.length && rows[low].start <= time ? low : -1
}

export function SpeechBadge({ review }: Props) {
  const { progress, draft, cancelling, error } = useSpeech(review)
  return (
    <Button
      label="返回自动字幕"
      active
      icon={progress ? AudioLines : Subtitles}
      onClick={E.openSpeech}
      className="speech-badge"
    >
      {cancelling
        ? '取消中'
        : progress
          ? '识别 ' + percent(progress) + '%'
          : draft
            ? '字幕草稿 · ' + draft.length
            : error
              ? '检查字幕任务'
              : '自动字幕'}
    </Button>
  )
}

function collapse() {
  E.patch({ speechOpen: false })
}
export function SpeechSettings({ review }: Props) {
  const s = useEditor(),
    p = s.project
  const { catalog, checking, options: o, progress, draft, error, cancelling } = useSpeech(review)
  const model = catalog?.models.find((m) => m.name === o.model)
  const mark = s.marks.sequence
  const fps = p.sequence.fps[0]
  const locked = checking || !!progress || !!draft
  const info = useMemo(() => {
    try {
      const plan = speechPlan(p, sourceScope(o, s.selected, mark))
      const duration = plan.windows.reduce((sum, w) => sum + w.keep.end - w.keep.start, 0)
      return { summary: plan.sources.length + ' 份素材 · ' + code(duration, fps, true) }
    } catch (e) {
      return { problem: reason(e) }
    }
  }, [p, o, s.selected, mark, fps])
  const tracks = p.tracks.filter((t) => t.kind !== 'caption')
  const [reset, setReset] = useState(false)
  useEffect(() => {
    if (!draft) setReset(false)
  }, [!!draft])
  const choose = () => void review.models('select')
  return (
    <section className="panel speech-options" aria-label="自动字幕设置">
      <div className="panel-head">
        <Button icon={ChevronLeft} size={17} label="收起自动字幕" onClick={collapse} />
        <strong>自动字幕</strong>
        <div className="grow" />
        <span className="speech-private">
          <HardDrive size={13} /> 本机处理
        </span>
      </div>
      <div className="speech-form scroll">
        <fieldset disabled={locked}>
          <legend>
            <AudioLines size={15} />
            识别范围
          </legend>
          <label className="speech-field">
            音源
            <select
              aria-label="识别音源"
              value={o.source}
              onChange={(e) => review.configure({ source: e.target.value })}
            >
              <option value="selection">已选片段</option>
              <option value="mix">全部可听轨道</option>
              {tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.mute ? ' · 静音' : t.solo ? ' · 独听' : ''}
                </option>
              ))}
              {!['mix', 'selection', ...tracks.map((t) => t.id)].includes(o.source) && (
                <option value={o.source}>原轨道已删除</option>
              )}
            </select>
          </label>
          <label
            className="speech-toggle"
            title={
              mark ? code(mark.start, fps) + ' – ' + code(mark.end, fps) : '在时间线上按 I 和 O 设置范围'
            }
          >
            <input
              type="checkbox"
              checked={o.range}
              disabled={!mark && !o.range}
              onChange={(e) => review.configure({ range: e.target.checked })}
            />
            仅限入点至出点
            <span className="grow" />
            <small>{mark ? 'I / O' : '未设入出点'}</small>
          </label>
          {!progress && !draft && (
            <p className={'speech-info' + (info.problem ? ' issue' : '')}>{info.problem ?? info.summary}</p>
          )}
        </fieldset>
        <fieldset disabled={locked}>
          <legend>
            <Languages size={15} />
            语音识别
          </legend>
          <label className="speech-field">
            语言
            <select
              aria-label="语音语言"
              value={o.language}
              onChange={(e) => review.configure({ language: e.target.value as Language })}
            >
              {Object.entries(languages).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="speech-field">
            模型
            <select
              aria-label="语音模型"
              value={o.model}
              onChange={(e) => review.configure({ model: e.target.value as Model })}
            >
              {modelOrder.map((id) => {
                const entry = catalog?.models.find((m) => m.name === id)
                const hint = entry?.problem
                  ? '需重选'
                  : builtIn(entry)
                    ? '内置'
                    : entry?.available
                      ? '本机'
                      : id === recommendedModel
                        ? '推荐'
                        : ''
                return (
                  <option key={id} value={id}>
                    {modelNames[id] + (hint ? ' · ' + hint : '')}
                  </option>
                )
              })}
            </select>
          </label>
          <div className={'speech-file' + (model?.available ? ' ready' : '')}>
            <Button
              label={model?.available ? '更换本地模型' : '选择本地模型'}
              icon={checking ? LoaderCircle : model?.available ? FileCheck2 : FolderOpen}
              size={14}
              onClick={choose}
              disabled={!catalog?.engine}
            >
              <span className="ellipsis">
                {checking
                  ? '正在校验…'
                  : model?.available
                    ? (model.filename ?? '随应用安装 · ' + fileSize(model.bytes))
                    : model?.problem
                      ? '重新定位模型'
                      : '选择本地模型'}
              </span>
              {model?.available && !checking && <span className="speech-switch">更换</span>}
            </Button>
            {model?.filename && (
              <Button
                label={model.bundled ? '移除本地引用并恢复内置模型' : '移除模型引用，保留文件'}
                icon={model.bundled ? RefreshCw : X}
                size={13}
                onClick={() => void review.models('forget')}
              />
            )}
          </div>
          <label className="speech-toggle">
            <input
              type="checkbox"
              checked={o.cpu}
              onChange={(e) => review.configure({ cpu: e.target.checked })}
            />
            仅使用 CPU
          </label>
        </fieldset>
        <fieldset disabled={locked}>
          <legend>
            <Subtitles size={15} />
            断句
          </legend>
          <label className="speech-field">
            每句上限
            <select
              aria-label="每句字数上限"
              value={o.maxChars}
              onChange={(e) => review.configure({ maxChars: Number(e.target.value) })}
            >
              {[10, 13, 16, 18, 22, 28, 36].map((n) => (
                <option key={n} value={n}>
                  {n} 个汉字
                </option>
              ))}
            </select>
          </label>
          <div className="speech-pair">
            <label className="speech-toggle">
              <input
                type="checkbox"
                checked={o.splitPauses}
                onChange={(e) => review.configure({ splitPauses: e.target.checked })}
              />
              按停顿分句
            </label>
            <label className="speech-toggle">
              <input
                type="checkbox"
                checked={o.keepPunctuation}
                onChange={(e) => review.configure({ keepPunctuation: e.target.checked })}
              />
              保留标点
            </label>
          </div>
        </fieldset>
      </div>
      <div className="speech-foot">
        {progress ? (
          <Button label="取消识别" tone="solid" disabled={cancelling} onClick={review.cancel}>
            {cancelling ? '正在取消…' : '取消识别'}
          </Button>
        ) : draft ? (
          reset ? (
            <>
              <Button label="保留草稿" onClick={() => setReset(false)}>
                保留
              </Button>
              <Button label="确认清空草稿" tone="danger" onClick={() => review.reset()}>
                清空草稿
              </Button>
            </>
          ) : (
            <Button label="重新设置识别" tone="solid" icon={RefreshCw} onClick={() => setReset(true)}>
              重新设置
            </Button>
          )
        ) : catalog?.engine && !model?.available ? (
          <Button tone="primary" icon={FolderOpen} disabled={checking} label="选取模型文件" onClick={choose}>
            {model?.problem ? '重新选择模型' : '选取模型文件'}
          </Button>
        ) : (
          <Button
            label="开始识别"
            icon={AudioLines}
            tone="primary"
            disabled={!catalog?.engine || checking || !!info.problem || !model?.available}
            onClick={() => void review.start(p, s.selected, mark)}
          >
            {error ? '重试识别' : '开始识别'}
          </Button>
        )}
      </div>
    </section>
  )
}

function ModelGuide({ review }: Props) {
  const { catalog, checking, options, error, modelError } = useSpeech(review)
  const model = catalog?.models.find((m) => m.name === options.model)
  const restore =
    model?.bundled && model.filename ? (
      <Button label="改用内置模型" icon={RefreshCw} tone="solid" onClick={() => void review.models('forget')}>
        改用内置模型
      </Button>
    ) : null
  if (error)
    return (
      <div className="speech-message" role="alert">
        <p className="issue">{error}</p>
        {modelError && restore}
        {modelError && catalog?.engine && (
          <Button label="重新选择语音模型" icon={FolderOpen} onClick={() => void review.models('select')}>
            重新选择模型
          </Button>
        )}
        {!catalog && (
          <Button label="重新检查模型" onClick={() => void review.models()}>
            重新检查
          </Button>
        )}
      </div>
    )
  if (checking)
    return (
      <div className="speech-message">
        <LoaderCircle className="spinner" size={21} />
        正在校验本地模型
      </div>
    )
  if (!catalog?.engine)
    return (
      <div className="speech-message">
        <b>本机缺少语音引擎</b>
        <p>请使用带本地识别引擎的桌面版。现有字幕、导入 SRT 与手动添加仍可使用。</p>
      </div>
    )
  if (!model?.available) return <ModelHelp name={options.model} model={model} restore={restore} />
  return (
    <div className="speech-message">
      <div className="speech-symbol">
        <FileCheck2 size={26} />
      </div>
      <b>{builtIn(model) ? '可直接离线识别' : '本地模型已就绪'}</b>
      <p>
        {modelNames[options.model]} · {builtIn(model) ? '已内置' : fileSize(model.bytes)}
      </p>
      <p>有配乐时，建议单独选人声轨道。识别后在这里校对，确认后写入新字幕轨。</p>
      <span className="speech-private">
        <ShieldCheck size={14} />
        音频和文字保留在本机
      </span>
    </div>
  )
}
function ModelHelp({ name, model, restore }: { name: Model; model?: LocalModel; restore: React.ReactNode }) {
  const field = useRef<HTMLInputElement>(null)
  const url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-' + name + '.bin'
  const [copied, setCopied] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(url)
    } catch {
      field.current?.focus()
      field.current?.select()
      E.notice('已选中下载地址，请手动复制')
    }
  }
  return (
    <div className="speech-help">
      <div className="speech-symbol">
        <HardDrive size={24} />
      </div>
      <b>
        {model?.problem === 'damaged'
          ? '模型文件不完整'
          : model?.problem
            ? '原模型已移动或无法读取'
            : '选择本地语音模型'}
      </b>
      {model?.problem && model.filename && (
        <p>请重新选择「{model.filename}」或使用其他模型。原有字幕仍可编辑。</p>
      )}
      {restore}
      <p>已有模型时直接选取文件。需要下载时，请复制下方地址到浏览器。</p>
      <strong>
        ggml-{name}.bin<span>{model && fileSize(model.bytes)}</span>
      </strong>
      <input ref={field} readOnly aria-label="模型下载地址" value={url} onFocus={(e) => e.target.select()} />
      <Button icon={copied === url ? Check : Clipboard} label="复制模型下载地址" tone="solid" onClick={copy}>
        {copied === url ? '已复制' : '复制下载地址'}
      </Button>
      <p>支持多语版模型。文件留在原位，识别前会核验完整性。</p>
    </div>
  )
}

function DraftList({ review, rows }: { review: SpeechReview; rows: DraftCue[] }) {
  const { time, playing } = useDeck()
  const { project: p } = useEditor(),
    fps = p.sequence.fps[0]
  const [top, setTop] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const current = activeIndex(rows, time)
  const height = 88
  const first = Math.min(Math.max(Math.floor(top / height) - 6, 0), Math.max(rows.length - 18, 0))
  useEffect(() => {
    const view = ref.current
    if (!view || current < 0 || (view.contains(document.activeElement) && !playing)) return
    const y = current * height
    if (y < view.scrollTop || y + height > view.scrollTop + view.clientHeight)
      view.scrollTop = Math.max(0, y - view.clientHeight * 0.25)
  }, [current, playing])
  function seek(cue: DraftCue) {
    E.deck.pause()
    E.timeline(cue.start)
  }
  return (
    <div className="scroll speech-list" ref={ref} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ position: 'relative', height: rows.length * height }}>
        {rows.slice(first, first + 35).map((cue, j) => {
          const index = first + j
          return (
            <div
              key={cue.start}
              className={'speech-line' + (current === index ? ' current' : '')}
              style={{ top: index * height, height: height - 5 }}
            >
              <div className="row">
                <button
                  className="mono"
                  aria-label={'定位草稿第 ' + (index + 1) + ' 条'}
                  onClick={() => seek(cue)}
                >
                  <span>{index + 1}</span>
                  {code(cue.start, fps, true)} – {code(cue.end, fps, true)}
                </button>
                <div className="grow" />
                {cue.confidence < 0.55 && <i title="识别置信度较低，请仔细核对">待核对</i>}
                <Button
                  label={'删除草稿第 ' + (index + 1) + ' 条'}
                  icon={Trash2}
                  size={13}
                  onClick={() => review.update(index)}
                />
              </div>
              <textarea
                maxLength={4096}
                rows={2}
                spellCheck={false}
                aria-label={'草稿第 ' + (index + 1) + ' 条'}
                aria-invalid={!cue.content.trim()}
                value={cue.content}
                onFocus={() => seek(cue)}
                onChange={(e) => review.update(index, e.target.value)}
              />
            </div>
          )
        })}
      </div>
      {!rows.length && <p className="speech-info">草稿已清空，可以重新设置识别。</p>}
    </div>
  )
}

export function SpeechDraft({ review }: Props) {
  const { progress, cancelling, draft, changed, preset } = useSpeech(review)
  const [styles] = useState(() => {
    try {
      return [...captionStyles, ...readStyles()]
    } catch {
      return captionStyles
    }
  })
  const { project, busy } = useEditor()
  const [discard, setDiscard] = useState(false)
  const ready = !!draft
  const stale = useMemo(() => ready && !review.matches(project), [project, review, ready])
  const blank = draft?.some((cue) => !cue.content.trim())
  useEffect(() => setDiscard(false), [ready])
  const leave = () => {
    if (ready || progress) setDiscard(true)
    else E.closeSpeech()
  }
  return (
    <section className="panel speech-draft" aria-label="字幕草稿">
      <div className="panel-head">
        <Subtitles size={17} />
        <strong>字幕草稿</strong>
        {draft && <span className="count">{draft.length}</span>}
        <div className="grow" />
        <Button icon={Minimize2} label="返回剪辑，保留字幕任务" onClick={collapse} size={14} />
        <Button icon={X} label="关闭自动字幕" onClick={leave} />
      </div>
      {progress ? (
        <div className="speech-message" role="status">
          <div className="speech-meter">
            <AudioLines size={24} />
            <b className="mono">{percent(progress)}%</b>
          </div>
          <progress value={percent(progress)} max={100} aria-label="识别进度" />
          <b>{cancelling ? '正在取消' : taskLabel[progress.phase]}</b>
          <p>可以收起面板继续剪辑，完成后从顶部返回。修改所选音频需重新识别。</p>
          <Button label="转到后台识别" tone="solid" onClick={collapse}>
            后台运行
          </Button>
        </div>
      ) : draft ? (
        <>
          <div className={'speech-info' + (stale || blank ? ' issue' : '')}>
            {stale
              ? '时间线声音已变，请重新识别'
              : blank
                ? '请填写或移除空白行'
                : changed
                  ? '草稿有改动，确认前不会写入工程'
                  : '点击时码定位，直接修改文字'}
          </div>
          <DraftList review={review} rows={draft} />
        </>
      ) : (
        <div className="speech-prompt scroll">
          <ModelGuide review={review} />
        </div>
      )}
      {discard ? (
        <div className="speech-foot">
          <Button label="继续校对或识别" tone="solid" onClick={() => setDiscard(false)}>
            继续
          </Button>
          <Button label="放弃字幕任务" tone="danger" onClick={E.closeSpeech}>
            {progress ? '停止识别' : '放弃草稿'}
          </Button>
        </div>
      ) : (
        draft && (
          <div className="speech-foot">
            <select
              aria-label="草稿字幕样式"
              title="预览样式并应用到新字幕轨"
              value={preset.name}
              onChange={(e) => review.setStyle(styles.find((v) => v.name === e.target.value)!)}
            >
              {styles.map((v) => (
                <option key={v.name}>{v.name}</option>
              ))}
            </select>
            <Button
              label="生成独立字幕轨"
              tone="primary"
              icon={Check}
              disabled={!!busy || stale || blank || !draft.length}
              onClick={() => E.applySpeech(review)}
            >
              生成字幕轨 · {draft.length} 条
            </Button>
          </div>
        )
      )}
    </section>
  )
}

/** Paint only the current draft via the same rasterizer as the real text layer.
 * This layer is outside document history and the exporter. */
export function SpeechPreview({ review }: Props) {
  const { draft, preset } = useSpeech(review)
  const { time } = useDeck()
  const { project: p } = useEditor()
  const canvas = useRef<HTMLCanvasElement>(null)
  const ready = !!draft
  const valid = useMemo(() => ready && review.matches(p), [review, p, ready])
  const cue = draft?.[activeIndex(draft, time)]
  const size = p.sequence
  useLayoutEffect(() => {
    const display = canvas.current
    if (!display || !cue || !valid) return
    const { canvas: bitmap } = textRaster(
      { role: 'subtitle', style: preset.style, content: cue.content },
      size,
    )
    const pos = safePosition(size, bitmap)
    const scale = Math.min(1, 1600 / Math.max(size.width, size.height))
    display.width = Math.round(size.width * scale)
    display.height = Math.round(size.height * scale)
    const ctx = display.getContext('2d')!
    ctx.scale(scale, scale)
    const w = (bitmap.width * pos.scale) / 100,
      h = (bitmap.height * pos.scale) / 100
    ctx.drawImage(bitmap, (size.width - w) / 2 + pos.x, (size.height - h) / 2 + pos.y, w, h)
  }, [cue, size, valid, preset])
  if (!valid || !cue?.content.trim()) return null
  return (
    <>
      <canvas className="speech-overlay" aria-label="字幕草稿预览" ref={canvas} />
      <span className="speech-indicator">草稿预览</span>
    </>
  )
}
