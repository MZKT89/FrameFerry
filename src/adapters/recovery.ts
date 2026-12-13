import { invoke } from '@tauri-apps/api/core'
import { id, type Project, readProject, writeProject } from '../core/project'
import { desktop } from './media'

export interface RestoreItem {
  key: string
  name: string
  at: number
}
export interface Recent {
  path: string
  name: string
  at: number
}
const recentKey = 'frameferry.recent.1'
const prefix = 'frameferry.recovery.1.'
export function recentFiles(): Recent[] {
  if (!desktop) return []
  try {
    const rows = JSON.parse(localStorage.getItem(recentKey) ?? '[]')
    return Array.isArray(rows)
      ? rows
          .filter((v) => typeof v?.name === 'string' && typeof v.path === 'string' && Number.isFinite(v.at))
          .slice(0, 12)
      : []
  } catch {
    return []
  }
}
export function remember(path?: string, name?: string) {
  const files =
    path && name
      ? [{ path, name, at: Date.now() }, ...recentFiles().filter((v) => v.path !== path)].slice(0, 12)
      : []
  if (desktop)
    try {
      localStorage.setItem(recentKey, JSON.stringify(files))
    } catch {
      /* recent list is best effort */
    }
  return files
}
export async function listRecovery(): Promise<RestoreItem[]> {
  if (desktop) return invoke('recovery_list')
  const items: RestoreItem[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!
    if (!key.startsWith(prefix)) continue
    try {
      const { at, project } = JSON.parse(localStorage.getItem(key)!)
      items.push({ key: key.slice(prefix.length), at, name: readProject(project).name })
    } catch {
      /* corrupted copies are not presented as usable */
    }
  }
  return items.sort((a, b) => b.at - a.at)
}
export async function getRecovery(key: string): Promise<{ project: Project; cursor: number }> {
  const result = desktop
    ? await invoke<{ project: unknown; cursor: number }>('load_recovery', { key })
    : JSON.parse(localStorage.getItem(prefix + key) ?? '{}')
  return { project: readProject(result.project), cursor: Math.max(0, Number(result.cursor) || 0) }
}
async function persist(key: string, at: number, cursor: number, p?: Project) {
  const data = p ? writeProject(p) : null
  if (desktop) await invoke('save_recovery', { key, data, at, cursor })
  else if (data) localStorage.setItem(prefix + key, JSON.stringify({ project: JSON.parse(data), at, cursor }))
  else localStorage.removeItem(prefix + key)
}
export const forget = (key: string) => persist(key, 0, 0)
export class Recovery {
  private key: string = id()
  private timer?: number
  private since = 0
  private pending = Promise.resolve()
  private token = 0
  private hasCopy = false
  private latest?: { p: Project; cursor: () => number }
  constructor(private changed: (at?: number, e?: unknown) => void) {}
  private enqueue(fn: () => Promise<void>, version = this.token) {
    this.pending = this.pending.then(fn).catch((e) => {
      if (version === this.token) this.changed(undefined, e)
    })
    return this.pending
  }
  get active() {
    return this.key
  }
  reload(key?: string) {
    this.clear()
    this.key = key ?? id()
    this.hasCopy = !!key
  }
  clear() {
    clearTimeout(this.timer)
    this.token++
    this.since = 0
    this.latest = undefined
    const key = this.key
    if (!this.hasCopy) return this.pending
    this.hasCopy = false
    return this.enqueue(() => forget(key))
  }
  schedule(p: Project, cursor: () => number) {
    this.token++
    clearTimeout(this.timer)
    this.latest = { p, cursor }
    const now = Date.now()
    if (!this.since) this.since = now
    this.timer = window.setTimeout(
      () => this.flush(),
      Math.max(0, Math.min(3000, 30000 - (now - this.since))),
    )
  }
  flush() {
    clearTimeout(this.timer)
    const latest = this.latest
    if (!latest) return this.pending
    const key = this.key,
      token = this.token
    this.since = 0
    this.latest = undefined
    this.hasCopy = true
    const position = latest.cursor(),
      at = Date.now()
    return this.enqueue(async () => {
      await persist(key, at, position, latest.p)
      if (this.token === token) this.changed(at)
    }, token)
  }
}
