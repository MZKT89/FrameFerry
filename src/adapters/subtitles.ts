import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { parseSrt, toSrt } from '../core/captions'
import type { Project } from '../core/project'
import { type Input, browserPick, desktop, download } from './media'

const filters = [{ name: 'SubRip · UTF-8 字幕', extensions: ['srt'] }]
export async function loadSrt(source?: Input) {
  const file =
    source ?? (desktop ? await open({ title: '导入字幕', filters }) : (await browserPick('.srt', false))[0])
  if (!file) return
  if (typeof file === 'string') return parseSrt(await invoke<string>('read_subtitles', { path: file }))
  if (file.size > 8388608) throw Error('字幕文件超过 8 MB')
  const bytes = await file.arrayBuffer()
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw Error('请先将字幕另存为 UTF-8 编码')
  }
  return parseSrt(raw)
}
export async function saveSrt(p: Project, destination?: string) {
  const data = toSrt(p)
  const name = p.name.replace(/[/\\:]/g, '-') + ' 字幕.srt'
  if (!desktop) {
    download(name, 'application/x-subrip;charset=utf-8', data)
    return name
  }
  const path = destination ?? (await save({ title: '另存 UTF-8 字幕', filters, defaultPath: name }))
  if (!path) return
  await invoke('write_subtitles', { path, data })
  return path
}
