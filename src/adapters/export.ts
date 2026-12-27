import { Channel, invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { videoDir, join } from '@tauri-apps/api/path'
import { desktop, resources, confirmAction } from './media'
import { type Project } from '../core/project'
import { PackingUnavailable, canPack } from '../render/nv12'
import { renderFrames } from '../render/offline'
import { type Settings, type Plan, buildPlan, fullComposite } from '../render/plan'

export interface ExportRequest {
  project: string
  output: string
  hardware: boolean
  bitrate: number | null
}
export const finishExportRequest = (error?: string) =>
  invoke<void>('finish_export_request', { error: error ?? null })
export interface Progress {
  phase: 'check' | 'compose' | 'encode' | 'verify' | 'fallback' | 'retry' | 'cancel'
  partial?: boolean
  fullRetry?: boolean
  done: number
  total: number
}
export interface Report {
  frames: number
  compositedFrames: number
  fullRetry?: boolean
  bytes: number
  seconds: number
  encoder: string
}
export async function defaultPath(p: Project) {
  const name = p.name.replace(/[/\\:]/g, '-') + '.mp4'
  if (!desktop) return name
  return join(await videoDir(), name)
}
export const pickOutput = (path: string) =>
  save({ defaultPath: path, filters: [{ name: 'MP4 视频', extensions: ['mp4'] }], title: '选择导出位置' })
type ProgressHandler = (v: Progress) => void
const active = new Map<string, AbortController>()
export async function exportMovie(
  project: Project,
  settings: Settings,
  path: string,
  jobId: string,
  onProgress: ProgressHandler,
  existing: 'confirm' | 'reject' = 'confirm',
) {
  if (!desktop) throw Error('本地 MP4 导出需要在帧渡桌面版运行。')
  if (!/\.mp4$/i.test(path)) throw Error('文件名应以 .mp4 结尾')
  if (project.assets.some((a) => a.uri === path)) throw Error('输出不能覆盖源素材，请更换位置')
  const initial = buildPlan(project, settings)
  initial.nv12 = initial.composite && canPack(initial.width, initial.height)
  const start = settings.range?.start ?? 0
  const snapshot = initial.compositeRanges ? structuredClone(project) : project
  for (const a of project.assets) {
    if (!initial.sources.some((s) => s.path === a.uri)) continue
    const url = resources.get(a.id)?.url
    if (!url) throw Error('请先重新链接离线素材「' + a.name + '」')
  }
  if (active.has(jobId)) throw Error('导出任务已在运行')
  const controller = new AbortController()
  const { signal } = controller
  active.set(jobId, controller)
  async function run() {
    const replace = await invoke<string | null>('inspect_output', {
      path,
      protected: project.assets.map((a) => a.uri),
    })
    if (signal.aborted) throw Error('已取消导出')
    if (replace && existing === 'reject') throw Error('目标文件已存在，请另选输出文件')
    if (replace && !(await confirmAction('目标文件已存在。确认在编码成功后替换「' + path + '」？'))) return
    if (signal.aborted) throw Error('已取消导出')
    const began = performance.now()
    const attempt = async (plan: Plan) => {
      if (signal.aborted) throw Error('已取消导出')
      const fullRetry = !!initial.compositeRanges && !plan.compositeRanges
      const update = (state: Progress) => onProgress(fullRetry ? { ...state, fullRetry } : state)
      const task = new AbortController()
      const stop = () => task.abort()
      signal.addEventListener('abort', stop, { once: true })
      let writing: Promise<void> | undefined, writerError: unknown
      let pending: Promise<void> | undefined
      const submit = (bytes: Uint8Array, index: number) => {
        pending = invoke<void>('supply_frame', bytes, {
          headers: { 'x-job-id': jobId, 'x-frame-index': String(index) },
        })
        return pending
      }
      const progress = new Channel<Progress>((state) => {
        if (signal.aborted) {
          void invoke('cancel_job', { jobId }).catch(() => {})
          return
        }
        if (task.signal.aborted) return
        update(plan.compositeRanges && state.phase === 'compose' ? { ...state, partial: true } : state)
        if (signal.aborted) return
        if (state.phase === 'compose' && !writing) {
          const advance = (done: number) => {
            if (!plan.compositeRanges && !signal.aborted)
              update({ phase: 'compose', total: plan.duration, done })
          }
          writing = renderFrames(snapshot, start, plan, task.signal, advance, submit).catch(async (err) => {
            if (!task.signal.aborted) {
              // A closed pipe means the child has already stopped reading. Let
              // Rust report the cause (in particular disk or permission errors).
              if (plan.compositeRanges && (err === '编码器已停止接收画面' || err === '编码任务已结束')) return
              writerError = err
              await invoke('cancel_job', { jobId }).catch(() => {})
            }
          })
        }
      })
      try {
        const result = await invoke<Report>('render_movie', {
          jobId,
          plan,
          path,
          replace,
          progress,
        })
        return fullRetry ? { ...result, fullRetry, seconds: (performance.now() - began) / 1000 } : result
      } catch (err) {
        if (signal.aborted) throw Error('已取消导出')
        throw writerError ?? err
      } finally {
        signal.removeEventListener('abort', stop)
        task.abort()
        await writing
        // A failed decode may leave the previous write blocked behind a long
        // direct interval. Stop FFmpeg first, then drain IPC before a retry.
        await pending?.catch(() => {})
      }
    }
    let plan = initial
    for (;;) {
      try {
        return await attempt(plan)
      } catch (error) {
        if (signal.aborted) throw Error('已取消导出')
        if (plan.nv12 && error instanceof PackingUnavailable) {
          plan = { ...plan, nv12: false }
        } else if (plan.compositeRanges && error === 'retry-full-composite') {
          plan = fullComposite(plan)
          onProgress({ phase: 'retry', total: plan.duration, done: 0 })
        } else if (
          plan.hardware &&
          plan.composite &&
          /编码器|FFmpeg 编码|编码任务已结束/.test(String(error))
        ) {
          plan = { ...plan, hardware: false }
          onProgress({ phase: 'fallback', total: plan.duration, done: 0 })
        } else throw error
      }
    }
  }
  try {
    return await run()
  } finally {
    active.delete(jobId)
  }
}
export function cancelExport(jobId: string) {
  active.get(jobId)?.abort()
  return invoke<void>('cancel_job', { jobId })
}
export const revealMovie = (path: string, reveal = true) => invoke<void>('show_movie', { path, reveal })
