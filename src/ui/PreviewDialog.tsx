import { useEffect, useState, useSyncExternalStore } from 'react'
import { HardDrive, Check, Plus, LoaderCircle, RotateCw, Trash2, Layers2, ChevronDown } from 'lucide-react'
import { editor as E, useEditor } from '../editor'
import { desktop, confirmAction, reason, resources } from '../adapters/media'
import { previews, usePreviews, qualities, proxySizes, budgets, MIB } from '../adapters/preview'
import { type Asset } from '../core/project'
import { Button, Popup } from './common'
import './preview.css'

const size = (bytes: number) =>
  bytes >= 1024 * MIB ? +(bytes / (1024 * MIB)).toFixed(2) + ' GiB' : +(bytes / MIB).toFixed(1) + ' MiB'
function available(a: Asset) {
  return a.kind === 'video' && !a.hasAlpha && !!resources.get(a.id)?.url
}
export function PreviewBar() {
  const s = usePreviews(),
    { project, picking } = useEditor()
  // Stable across playback ticks unless the pixels or the source change.
  const frame = useSyncExternalStore(E.deck.subscribe, () => E.deck.snapshot().preview)
  if (picking) return null
  const cached = desktop && project.assets.some((a) => available(a) && previews.find(a))
  const route = frame?.source
  const label =
    route === 'mixed' ? '混合' : route === 'proxy' ? '代理' : route === 'original' ? '原片' : '素材'
  const toggle = cached && !s.run
  const title =
    '监看画布 ' +
    (frame ? frame.edge + 'p' : '') +
    ' · 自动模式在暂停后查看原片，播放时可降低分辨率。导出始终用原片。'
  return (
    <>
      {desktop && (
        <div className={'proxy-tools' + (toggle ? ' has-switch' : '')}>
          {toggle && (
            <Button
              className="proxy-switch"
              label="优先使用代理"
              title={'当前画面 · ' + label + '。点击' + (s.enabled ? '改用原片' : '优先使用代理')}
              aria-pressed={s.enabled}
              active={s.enabled}
              data-source={route}
              onClick={() => previews.set({ enabled: !s.enabled })}
              icon={Layers2}
              size={14}
            >
              <span>{label}</span>
            </Button>
          )}
          <Button
            icon={s.run ? LoaderCircle : toggle ? ChevronDown : Layers2}
            size={toggle ? 12 : 14}
            label="代理与缓存"
            className={'proxy-open' + (s.run ? ' processing' : '') + (s.issue ? ' attention' : '')}
            onClick={() => {
              E.deck.pause()
              E.patch({ modal: 'preview' })
            }}
          >
            {!toggle && (
              <span>
                {s.run?.progress
                  ? Math.round((100 * s.run.progress.done) / s.run.progress.total) + '%'
                  : '代理'}
              </span>
            )}
          </Button>
        </div>
      )}
      <div className="quality" data-auto={s.quality === 'auto'}>
        <select
          aria-label="预览画质"
          title={title}
          value={s.quality}
          onChange={(e) =>
            previews.set({ quality: e.target.value === 'auto' ? 'auto' : Number(e.target.value) })
          }
        >
          <option value="auto">
            {s.quality === 'auto' && frame ? '自动 · ' + frame.edge + 'p' : '自动'}
          </option>
          {qualities.map((v) => (
            <option key={v} value={v}>
              {v}p
            </option>
          ))}
        </select>
        <ChevronDown size={12} />
      </div>
    </>
  )
}

export function PreviewDialog() {
  const s = usePreviews(),
    { project: p } = useEditor()
  const videos = p.assets.filter((a) => a.kind === 'video')
  const [error, setError] = useState('')
  const bytes = s.entries.reduce((a, b) => a + b.bytes, 0)
  const needed = videos.filter((a) => available(a) && !previews.find(a))
  const stale = new Set(
    s.entries.filter((entry) => entry.edge === s.edge && entry.sdr709 === false).map((entry) => entry.asset),
  )
  const run = s.run
  const percent = run?.progress ? Math.round((100 * run.progress.done) / run.progress.total) : 0
  const close = () => E.patch({ modal: undefined })
  async function act(fn: () => Promise<unknown>) {
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(reason(err))
    }
  }
  useEffect(() => {
    void act(() => previews.refresh())
  }, [])
  async function clear() {
    if (!(await confirmAction('清理本机所有帧渡预览代理？工程和原素材都会保留，代理可重新生成。'))) return
    await previews.clear()
  }
  async function budget(value: number) {
    if (value * MIB < bytes && !(await confirmAction('降低预算会按最近使用时间清理较旧的代理，确定继续？')))
      return
    await previews.resize(value)
  }
  return (
    <Popup title="代理与缓存" close={close} className="proxy-dialog">
      <div className="proxy-body">
        <div className="row">
          <label className="row">
            <input
              type="checkbox"
              checked={s.enabled}
              onChange={() => previews.set({ enabled: !s.enabled })}
            />
            优先播放代理
          </label>
          <div className="grow" />
          <span className="muted">代理短边</span>
          <div className="segment">
            {proxySizes.map((n) => (
              <Button
                key={n}
                label={n + 'p 代理'}
                active={s.edge === n}
                disabled={!!run}
                onClick={() => previews.set({ edge: n })}
              >
                {n}p
              </Button>
            ))}
          </div>
        </div>
        <p className="note">自动画质在播放时按需降档，暂停后显示原片。音频和导出始终使用原片。</p>
        <div className="row proxy-head">
          <b>视频素材</b>
          <span className="muted">{videos.length}</span>
          <div className="grow" />
          {needed.length > 0 && (
            <Button
              label="生成缺少的代理"
              icon={Plus}
              tone="solid"
              disabled={!!run}
              size={14}
              onClick={() => void act(() => previews.build(needed))}
            >
              生成缺少的代理 · {needed.length}
            </Button>
          )}
        </div>
        <div className="proxy-list scroll">
          {!videos.length ? (
            <p className="note">导入视频后，可在这里为大文件生成较小的预览副本。</p>
          ) : (
            videos.map((a) => {
              const cached = previews.find(a),
                rebuild = !!cached || stale.has(a.fingerprint),
                online = available(a)
              return (
                <div className="proxy-row row" key={a.id}>
                  {resources.get(a.id)?.thumb && <img src={resources.get(a.id)!.thumb} alt="" />}
                  <div className="grow">
                    <div className="ellipsis">{a.name}</div>
                    <div className="mono muted">
                      {a.width} × {a.height} · {size(a.bytes)}
                    </div>
                  </div>
                  {cached && online ? (
                    <div className="proxy-ready">
                      <Check size={14} />
                      {cached.width} × {cached.height}
                      <span className="muted">{size(cached.bytes)}</span>
                    </div>
                  ) : (
                    <span className="muted">
                      {a.hasAlpha
                        ? '保留透明原片'
                        : !online
                          ? '离线'
                          : rebuild
                            ? '旧代理需重建 · 使用原片'
                            : '原片'}
                    </span>
                  )}
                  <Button
                    label={(rebuild ? '重建代理 ' : '生成代理 ') + a.name}
                    icon={rebuild ? RotateCw : Plus}
                    disabled={!online || !!run}
                    onClick={() => void act(() => previews.build([a]))}
                  />
                </div>
              )
            })
          )}
        </div>
        {run && (
          <div className="proxy-progress">
            <div className="row">
              <LoaderCircle className="spinner" size={15} />
              <span className="ellipsis">
                {run.cancel ? '正在停止' : '正在生成'} {run.index} / {run.count} · {run.name}
              </span>
              <div className="grow" />
              <b className="mono">{percent}%</b>
              <Button tone="danger" label="取消生成" disabled={!!run.cancel} onClick={previews.cancel}>
                取消生成
              </Button>
            </div>
            <progress aria-label="生成代理进度" value={percent} max={100} />
          </div>
        )}
        {(error || s.issue) && (
          <p className="proxy-issue" role="alert">
            {error || s.issue}
          </p>
        )}
        <div className="row proxy-budget">
          <HardDrive size={16} />
          缓存预算
          <select
            aria-label="代理缓存预算"
            disabled={!!run}
            value={s.budget}
            onChange={(e) => void act(() => budget(+e.target.value))}
          >
            {budgets.map((n) => (
              <option key={n} value={n}>
                {size(n * MIB)}
              </option>
            ))}
          </select>
          <div className="grow" />
          <span className="muted mono">已用 {size(bytes)}</span>
          <Button
            label="清理全部代理"
            icon={Trash2}
            size={14}
            disabled={!bytes || !!run}
            onClick={() => void act(clear)}
          >
            清理
          </Button>
        </div>
        <p className="note">预算包含所有工程和所有尺寸。空间用满后，优先清理较早使用的代理。</p>
      </div>
      <footer>
        <Button tone="primary" label={run ? '在后台继续' : '完成'} onClick={close}>
          {run ? '在后台继续' : '完成'}
        </Button>
      </footer>
    </Popup>
  )
}
