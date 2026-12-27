import { useEffect, useRef, useState } from 'react'
import { Folder, Film, CheckCircle2, Play, ArrowUpFromLine, AlertCircle, FolderOpen } from 'lucide-react'
import { Button, Popup } from './common'
import { editor as E, useEditor } from '../editor'
import { type FPS, code, seconds, rates, frame, up } from '../core/time'
import { id, lengthOf, aspect } from '../core/project'
import { desktop, reason, basename } from '../adapters/media'
import {
  defaultPath,
  finishExportRequest,
  exportMovie,
  cancelExport,
  pickOutput,
  revealMovie,
  type Report,
  type Progress,
} from '../adapters/export'
import './export.css'

const phases = {
  compose: '正在合成画面和编码',
  check: '检查媒体与写入权限',
  encode: '正在编码视频',
  fallback: '硬件不可用，切换软件编码',
  retry: '局部合成不可用，正在从头合成整片',
  verify: '正在验证成片',
  cancel: '停止编码并清理临时文件',
}
export function ExportDialog() {
  const s = useEditor(),
    p = s.project,
    seq = p.sequence
  const request = s.exportRequest
  const initialized = useRef(false)
  const location = useRef<HTMLInputElement>(null)
  const [path, setPath] = useState(request?.output ?? '')
  const [size, setSize] = useState('project')
  const [fps, setFps] = useState<FPS>(seq.fps[0])
  const [bitrate, setBitrate] = useState(request?.bitrate ?? (seq.height <= 720 ? 5000 : 12000))
  const [selection, setSelection] = useState(false)
  const [hardware, setHardware] = useState(!!s.engine?.vt && (!!request?.hardware || !s.engine.x264))
  const [error, fail] = useState('')
  const [job, setJob] = useState('')
  const [report, setReport] = useState<Report>()
  const [progress, show] = useState<Progress>()
  const range = selection ? s.marks.sequence : undefined
  const duration = up(Math.min(range?.end ?? Infinity, lengthOf(p)) - (range?.start ?? 0), frame(fps))
  const estimated = (seconds(duration) * (bitrate + 192)) / 8000
  const ratio = seq.width / seq.height
  const short = Number(size)
  const width =
    size === 'project' ? seq.width : Math.max(16, Math.round((ratio > 1 ? short * ratio : short) / 2) * 2)
  const height =
    size === 'project' ? seq.height : Math.max(16, Math.round((ratio < 1 ? short / ratio : short) / 2) * 2)
  const percent = progress
    ? Math.min(progress.phase === 'verify' ? 100 : 99, Math.floor((progress.done / progress.total) * 100))
    : 0
  useEffect(() => {
    // Keep the name of the output visible even for deep project folders.
    const field = location.current
    if (field && field !== document.activeElement) field.scrollLeft = field.scrollWidth
  }, [path, job])
  useEffect(() => {
    if (request) {
      if (!initialized.current) {
        initialized.current = true
        void run()
      }
    } else
      void defaultPath(p)
        .then((value) => setPath((current) => current || value))
        .catch((e) => fail(reason(e)))
  }, [request, p])
  const close = () => {
    if (!job) E.patch({ modal: undefined })
  }
  async function run() {
    if (job) return
    fail('')
    const jobId = id()
    setJob(jobId)
    show({ phase: 'check', total: duration, done: 0 })
    E.patch({ busy: '导出中' })
    let errorMessage: string | undefined
    try {
      const result = await exportMovie(
        p,
        { width, height, fps, range, hardware, bitrate },
        path,
        jobId,
        show,
        request ? 'reject' : 'confirm',
      )
      if (result) setReport(result)
      else if (request) throw Error('未能创建成片')
    } catch (e) {
      errorMessage = reason(e)
      fail(errorMessage)
    } finally {
      if (request) {
        try {
          await finishExportRequest(errorMessage)
        } catch (e) {
          fail(reason(e))
          E.patch({ exportRequest: undefined })
        }
      }
      show(undefined)
      setJob('')
      E.patch({ busy: undefined })
    }
  }
  function cancel() {
    if (progress) show({ ...progress, phase: 'cancel' })
    void cancelExport(job).catch((e) => fail(reason(e)))
  }
  return (
    <Popup
      title={report ? '导出完成' : job ? '导出视频' : '导出设置'}
      close={job || request ? undefined : close}
      className="export"
    >
      <div className="export-meta">
        <div className="export-icon">{report ? <CheckCircle2 size={24} /> : <Film size={24} />}</div>
        <div className="grow">
          <h3 className="ellipsis">{report || job ? basename(path) : p.name}</h3>
          <div className="muted">
            {width} × {height}　·　{fps} fps　·　{code(duration, fps)}　·　MP4
          </div>
        </div>
      </div>
      {report ? (
        <div className="form">
          <p className="note">
            已验证 {report.frames} 帧 · {(report.bytes / 1000000).toFixed(2)} MB · 用时{' '}
            {report.seconds.toFixed(1)} 秒 ·{' '}
            {report.encoder === 'h264_videotoolbox'
              ? 'VideoToolbox 硬件编码'
              : report.encoder === 'libx264'
                ? 'H.264 软件编码'
                : report.encoder}
          </p>
          {report.compositedFrames > 0 && report.compositedFrames < report.frames && (
            <div className="muted">
              局部合成 {report.compositedFrames} 帧 · 直接剪接 {report.frames - report.compositedFrames} 帧
            </div>
          )}
          {report.fullRetry && <div className="muted">局部合成不可用，已用整片合成完成导出</div>}
          <p className="file-path">{path}</p>
        </div>
      ) : job && progress ? (
        <div className="form">
          <div className="progress-top">
            <span>
              {progress.phase === 'compose' && progress.partial
                ? '正在按区间合成和编码'
                : progress.phase === 'compose' && progress.fullRetry
                  ? phases.retry
                  : phases[progress.phase]}
            </span>
            <b>{percent}%</b>
          </div>
          <div
            className="progress-meter"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <i style={{ width: percent + '%' }} />
          </div>
          <div className="mono muted">
            {code(progress.done, fps)} / {code(duration, fps)}
          </div>
          <p className="file-path">{path}</p>
        </div>
      ) : (
        <div className="form">
          <div className="field">
            <span>保存位置</span>
            <div className="row">
              <input
                ref={location}
                aria-label="保存位置"
                onBlur={(event) => {
                  const field = event.currentTarget
                  field.scrollLeft = field.scrollWidth
                }}
                value={path}
                onChange={(e) => setPath(e.target.value)}
                onFocus={(e) => e.target.select()}
                title={path}
                className="grow"
              />
              {desktop && (
                <Button
                  label="另选位置"
                  tone="solid"
                  icon={Folder}
                  onClick={() =>
                    void pickOutput(path)
                      .then((v) => {
                        if (v) setPath(v)
                      })
                      .catch((e) => fail(reason(e)))
                  }
                />
              )}
            </div>
          </div>
          <label>
            分辨率
            <select aria-label="导出分辨率" value={size} onChange={(e) => setSize(e.target.value)}>
              <option value="project">
                源尺寸（工程）　{seq.width} × {seq.height}
              </option>
              <option value="1080">1080p　·　{aspect(seq.width, seq.height)}</option>
              <option value="720">720p　·　{aspect(seq.width, seq.height)}</option>
            </select>
          </label>
          <label>
            帧率
            <select aria-label="导出帧率" value={fps} onChange={(e) => setFps(+e.target.value as FPS)}>
              {rates.map((n) => (
                <option key={n} value={n}>
                  {n} fps
                </option>
              ))}
            </select>
          </label>
          <label>
            编码方式
            <select value={hardware ? 'vt' : 'sw'} onChange={(e) => setHardware(e.target.value === 'vt')}>
              <option value="sw" disabled={desktop && !s.engine?.x264}>
                H.264 · 软件编码
              </option>
              {s.engine?.vt && <option value="vt">H.264 · Apple VideoToolbox</option>}
            </select>
          </label>
          <label>
            视频码率
            <div className="row">
              <input
                aria-label="视频码率"
                type="number"
                min="300"
                max="150000"
                step="100"
                value={bitrate}
                onChange={(e) => setBitrate(Math.round(+e.target.value))}
              />{' '}
              kbps
            </div>
          </label>
          <label>
            导出范围
            <select
              value={selection ? 'selected' : 'all'}
              onChange={(e) => setSelection(e.target.value === 'selected')}
            >
              <option value="all">完整时间线</option>
              <option value="selected" disabled={!s.marks.sequence}>
                时间线入点至出点
              </option>
            </select>
          </label>
          <div className="note">AAC · 48 kHz 立体声　/　预计大小 {Math.max(0, estimated).toFixed(1)} MB</div>
          {!desktop && (
            <p className="note">浏览器可编辑、预览和保存工程。导出 MP4 请在帧渡桌面版中打开工程。</p>
          )}
        </div>
      )}
      {(error || s.engineError) && (
        <div className="export-error" role="alert">
          <AlertCircle size={16} />
          {error || s.engineError}
        </div>
      )}
      <footer>
        {report ? (
          <>
            <Button
              label="在访达中显示"
              icon={FolderOpen}
              tone="solid"
              onClick={() => void revealMovie(path).catch((e) => fail(reason(e)))}
            >
              在访达中显示
            </Button>
            <Button
              label="播放成片"
              icon={Play}
              tone="solid"
              onClick={() => void revealMovie(path, false).catch((e) => fail(reason(e)))}
            >
              播放成片
            </Button>
            <div className="grow" />
            <Button label="完成" tone="primary" onClick={close}>
              完成
            </Button>
          </>
        ) : job ? (
          <Button tone="danger" label="取消导出" onClick={cancel} disabled={progress?.phase === 'cancel'}>
            取消导出
          </Button>
        ) : (
          <>
            <Button label="取消" onClick={close}>
              取消
            </Button>
            {desktop && (
              <Button
                label={error ? '重新导出' : '开始导出'}
                icon={ArrowUpFromLine}
                tone="primary"
                onClick={() => void run()}
                disabled={
                  !path ||
                  duration <= 0 ||
                  bitrate < 300 ||
                  bitrate > 150000 ||
                  !s.engine?.aac ||
                  !(hardware || s.engine.x264)
                }
              >
                {error ? '重新导出' : '开始导出'}
              </Button>
            )}
          </>
        )}
      </footer>
    </Popup>
  )
}
