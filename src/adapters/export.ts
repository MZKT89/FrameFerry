import { Channel, invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { videoDir, join } from '@tauri-apps/api/path'
import { desktop, resources, confirmAction } from './media'
import { type Project } from '../core/project'
import { PackingUnavailable, canPack } from '../render/nv12'
import { renderFrames } from '../render/offline'
import { type Settings, buildPlan } from '../render/plan'

export interface ExportRequest {
  project: string
  output: string
  hardware: boolean
  bitrate: number | null
}
export const finishExportRequest = (error?: string) =>
  invoke<void>('finish_export_request', { error: error ?? null })
export interface Progress {
  phase: 'check' | 'compose' | 'encode' | 'verify' | 'fallback' | 'cancel'
  done: number
  total: number
}
export interface Report {
  frames: number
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
const active = new Map<string, AbortController>()
export async function exportMovie(
  project: Project,
  settings: Settings,
  path: string,
  jobId: string,
  onProgress: (v: Progress) => void,
  existing: 'confirm' | 'reject' = 'confirm',
) {
  if (!desktop) throw Error('本地 MP4 导出需要在帧渡桌面版运行。')
  if (!/\.mp4$/i.test(path)) throw Error('文件名应以 .mp4 结尾')
  if (project.assets.some((a) => a.uri === path)) throw Error('输出不能覆盖源素材，请更换位置')
  const plan = buildPlan(project, settings)
  plan.nv12 = plan.composite && canPack(plan.width, plan.height)
  for (const a of project.assets) {
    if (plan.sources.some((s) => s.path === a.uri) && !resources.get(a.id)?.url)
      throw Error('请先重新链接离线素材「' + a.name + '」')
  }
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
    const attempt = async (hardware: boolean) => {
      if (signal.aborted) throw Error('已取消导出')
      const task = new AbortController()
      const stop = () => task.abort()
      signal.addEventListener('abort', stop, { once: true })
      let writing: Promise<void> | undefined, writerError: unknown
      const progress = new Channel<Progress>((state) => {
        if (signal.aborted) {
          void invoke('cancel_job', { jobId }).catch(() => {})
          return
        }
        if (task.signal.aborted) return
        onProgress(state)
        if (signal.aborted) return
        if (state.phase === 'compose' && !writing) {
          writing = renderFrames(project, settings.range?.start ?? 0, plan, jobId, task.signal, (done) => {
            if (!signal.aborted) onProgress({ phase: 'compose', total: plan.duration, done })
          }).catch(async (err) => {
            if (!task.signal.aborted) {
              writerError = err
              await invoke('cancel_job', { jobId }).catch(() => {})
            }
          })
        }
      })
      try {
        return await invoke<Report>('render_movie', {
          jobId,
          plan: { ...plan, hardware },
          path,
          replace,
          progress,
        })
      } catch (err) {
        if (signal.aborted) throw Error('已取消导出')
        throw writerError ?? err
      } finally {
        signal.removeEventListener('abort', stop)
        task.abort()
        await writing
      }
    }
    const encode = async (hardware: boolean) => {
      try {
        return await attempt(hardware)
      } catch (error) {
        if (!plan.nv12 || signal.aborted || !(error instanceof PackingUnavailable)) throw error
        plan.nv12 = false
        return await attempt(hardware)
      }
    }
    try {
      return await encode(plan.hardware)
    } catch (error) {
      if (
        !plan.hardware ||
        !plan.composite ||
        signal.aborted ||
        !String(error).match(/编码器|FFmpeg 编码|编码任务已结束/)
      )
        throw error
      onProgress({ phase: 'fallback', total: plan.duration, done: 0 })
      return await encode(false)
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
