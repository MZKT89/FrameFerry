import { resolutions, type Quality } from '../playback/quality'
import { Channel, invoke } from '@tauri-apps/api/core'
import { useSyncExternalStore } from 'react'
import { type Asset, id } from '../core/project'
import type { Progress } from './export'
import { desktop, reason, resources } from './media'

export interface Preview {
  path: string
  token: string
  asset: string
  edge: number
  width: number
  height: number
  bytes: number
  hash: string
  sdr709?: boolean
}
export const MIB = 1024 * 1024
const storageKey = 'frameferry.preview.v1'
export const qualities = resolutions
export const proxySizes = [360, 540, 720] as const
export const budgets = [256, 512, 1024, 2048, 4096, 8192, 16384] as const
interface Options {
  enabled: boolean
  quality: Quality
  edge: number
  budget: number
}
interface State extends Options {
  entries: Preview[]
  run?: { name: string; index: number; count: number; progress?: Progress; cancel?: boolean }
  issue?: string
  invalidated?: string
}
function settings(): Options {
  const base: Options = { enabled: true, quality: 1080, edge: 360, budget: 2048 }
  try {
    const p = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    if (typeof p.enabled === 'boolean') base.enabled = p.enabled
    if (p.quality === 'auto' || qualities.includes(p.quality)) base.quality = p.quality
    if (proxySizes.includes(p.edge)) base.edge = p.edge
    if (budgets.includes(p.budget)) base.budget = p.budget
  } catch {
    /* Local settings are optional. */
  }
  return base
}
class PreviewStore {
  private state: State = { ...settings(), entries: [] }
  private ticket = 0
  private running?: string
  private stopped = false
  private listeners = new Set<() => void>()
  private matches = new Map<string, Preview>()
  private sources: string[] = []
  get s() {
    return this.state
  }
  snapshot = () => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private patch(delta: Partial<State>) {
    this.state = { ...this.state, ...delta }
    if ('entries' in delta || 'edge' in delta) {
      this.matches = new Map()
      for (const r of this.state.entries)
        if (r.sdr709 && r.edge === this.state.edge) this.matches.set(r.asset, r)
    }
    this.listeners.forEach((fn) => fn())
  }
  set(delta: Partial<Options>) {
    this.patch(delta)
    const { enabled, edge, quality, budget } = this.s
    try {
      localStorage.setItem(storageKey, JSON.stringify({ enabled, edge, quality, budget }))
    } catch {
      /* private window */
    }
  }
  find(a: Asset) {
    return this.matches.get(a.fingerprint)
  }
  selected(a: Asset) {
    return this.s.enabled && a.kind === 'video' && !a.hasAlpha && resources.get(a.id)?.url
      ? this.find(a)
      : undefined
  }
  invalidate(token: string) {
    this.patch({
      entries: this.s.entries.filter((v) => v.token !== token),
      invalidated: token,
      issue: '代理失效，监看已切回原片。可重新生成代理。',
    })
  }
  async refresh(limit?: number) {
    if (!desktop) return
    const current = ++this.ticket
    try {
      const entries = await invoke<Preview[]>('preview_catalog', { active: this.sources, limit })
      if (current === this.ticket) this.patch({ entries })
    } catch (err) {
      if (current === this.ticket) {
        this.patch({ entries: [], issue: reason(err) })
        throw err
      }
    }
  }
  sourceList(assets: Asset[]) {
    const sources = assets.filter((v) => v.kind === 'video').map((v) => v.fingerprint)
    if (sources.length === this.sources.length && this.sources.every((v, i) => v === sources[i])) return
    this.sources = sources
    if (sources.length) void this.refresh().catch(() => {})
  }
  async resize(budget: number) {
    if (this.s.run) return
    await this.refresh(budget * MIB)
    this.set({ budget })
  }
  async clear() {
    if (this.s.run) return
    await this.refresh(0)
    this.patch({ issue: undefined })
  }
  cancel = () => {
    this.stopped = true
    if (this.s.run) this.patch({ run: { ...this.s.run, cancel: true } })
    if (this.running) void invoke('cancel_preview', { jobId: this.running }).catch(() => {})
  }
  async build(list: Asset[]) {
    if (this.s.run || !desktop) return
    const { edge, budget } = this.s
    const queue = [
      ...new Map(
        list
          .filter((v) => v.kind === 'video' && !v.hasAlpha && resources.get(v.id)?.url)
          .map((v) => [v.fingerprint, v]),
      ).values(),
    ]
    if (!queue.length) throw Error('请先导入可读取的视频')
    this.stopped = false
    this.patch({ issue: undefined })
    let success = 0
    const faults: string[] = []
    try {
      for (const [index, a] of queue.entries()) {
        if (this.stopped) break
        const jobId = (this.running = id())
        const run = { index: index + 1, count: queue.length, name: a.name }
        this.patch({ run })
        const progress = new Channel<Progress>((v) => {
          if (this.running !== jobId) return
          if (this.stopped) {
            this.cancel()
            return
          }
          this.patch({ run: { ...run, progress: v } })
        })
        try {
          await invoke<Preview>('build_preview', {
            jobId,
            request: { path: a.uri, asset: a.fingerprint, edge, limit: MIB * budget },
            progress,
          })
          success++
          await this.refresh()
        } catch (err) {
          if (!this.stopped) faults.push(a.name + ' · ' + reason(err))
        }
      }
      if (success) this.set({ enabled: true })
      if (faults.length) this.patch({ issue: faults.slice(0, 3).join(' / ') })
      else if (this.stopped) this.patch({ issue: '已取消生成，仍可使用原片。' })
      else if (queue.some((v) => !this.find(v)))
        this.patch({ issue: '代理总大小超过预算，较早的代理已按缓存设置清理。' })
      return success
    } finally {
      this.running = undefined
      this.patch({ run: undefined })
    }
  }
}
export const previews = new PreviewStore()
export const usePreviews = () => useSyncExternalStore(previews.subscribe, previews.snapshot)
