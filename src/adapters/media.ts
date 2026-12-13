import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { open, save, ask } from '@tauri-apps/plugin-dialog'
import {
  assetSchema,
  type Asset,
  id,
  type MediaInfo,
  type Project,
  readProject,
  writeProject,
} from '../core/project'
import { ticks } from '../core/time'
import type { Movie } from 'mp4box'
import { audioHeader } from './audioHeader'
import { releaseAudio, webAudio } from './webAudio'

export const desktop = isTauri()
export type Input = string | File
export const extensions = [
  'mp4',
  'mov',
  'm4v',
  'mkv',
  'webm',
  'avi',
  'mpg',
  'mpeg',
  'ts',
  'm2ts',
  'wav',
  'mp3',
  'm4a',
  'aac',
  'aiff',
  'aif',
  'ogg',
  'flac',
  'caf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'tiff',
  'heic',
]
export const basename = (path: string) => path.split(/[/\\]/).pop() || path
export const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const describe = (a: Asset) =>
  a.kind === 'audio'
    ? a.sampleRate
      ? a.sampleRate + ' Hz'
      : '音频'
    : [a.width + '×' + a.height, a.nominalFPS && +a.nominalFPS.toFixed(2) + ' fps']
        .filter(Boolean)
        .join(' · ')
export const mediaName = (item: Input) => (typeof item === 'string' ? basename(item) : item.name)
export interface Capabilities {
  ffmpeg: string
  ffprobe: string
  x264: boolean
  aac: boolean
  vt: boolean
}
export interface Resource {
  url: string
  thumb?: string
  file?: File
  offline?: string
}
export const resources = new Map<string, Resource>()
export function freeResource(r?: Resource) {
  if (r?.file) releaseAudio(r.file)
  if (r?.url.startsWith('blob:')) URL.revokeObjectURL(r.url)
}
export const confirmAction = (message: string) =>
  desktop
    ? ask(message, { title: '帧渡', kind: 'warning', okLabel: '确定', cancelLabel: '取消' })
    : Promise.resolve(window.confirm(message))
export function browserPick(accept: string, multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.onchange = () => resolve(Array.from(input.files ?? []))
    input.oncancel = () => resolve([])
    input.click()
  })
}
export async function pickMedia(multiple = true): Promise<Input[]> {
  if (!desktop) return browserPick(extensions.map((x) => '.' + x).join(','), multiple)
  const selection = await open({
    title: '导入素材',
    filters: [{ name: '视频、音频或图片', extensions }],
    multiple,
  })
  return selection ? [selection].flat() : []
}
export async function sampleFiles(): Promise<Input[]> {
  if (desktop) return invoke<string[]>('sample_paths')
  const files = {
    'A.mp4': new URL('../../fixtures/A.mp4', import.meta.url),
    'B.mp4': new URL('../../fixtures/B.mp4', import.meta.url),
  }
  return Promise.all(
    Object.entries(files).map(async ([name, url]) => {
      const res = await fetch(url)
      if (!res.ok || res.headers.get('Content-Type')?.includes('text')) throw Error('缺少示例素材 ' + name)
      return new File([await res.blob()], name, { type: 'video/mp4', lastModified: 0 })
    }),
  )
}

export async function hash(file: File): Promise<string> {
  const step = 524288
  const ranges =
    file.size <= step * 3
      ? [file]
      : [0, Math.floor((file.size - step) / 2), file.size - step].map((start) =>
          file.slice(start, start + step),
        )
  const input = await new Blob([String(file.size), ...ranges]).arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return [...digest].map((v) => v.toString(16).padStart(2, '0')).join('')
}
async function mp4Info(file: File) {
  if (!/\.(mov|mp4|m4a|m4v)$/i.test(file.name)) return
  const { createFile, MP4BoxBuffer } = await import('mp4box')
  const reader = createFile(false)
  let info: Movie | undefined
  reader.onReady = (m) => {
    info = m
  }
  let offset = 0
  for (let i = 0; i < 48 && offset < file.size && !info; i++) {
    const data = await file.slice(offset, offset + 262144).arrayBuffer()
    const next = reader.appendBuffer(MP4BoxBuffer.fromArrayBuffer(data, offset))
    offset = next > offset ? next : offset + data.byteLength
  }
  return info as Movie | undefined
}

export function waitEvent(element: HTMLMediaElement, name: string, timeout = 10000, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      element.removeEventListener(name, success)
      element.removeEventListener('error', fail)
      signal?.removeEventListener('abort', cancel)
    }
    const success = () => {
      stop()
      resolve()
    }
    const fail = () => {
      stop()
      reject(
        Error(
          '媒体解码失败，请检查格式或使用代理。' +
            (element.error?.code ? ' (' + element.error.code + ')' : ''),
        ),
      )
    }
    const cancel = () => {
      stop()
      reject(new DOMException('已停止定位', 'AbortError'))
    }
    const timer = setTimeout(fail, timeout)
    element.addEventListener(name, success)
    element.addEventListener('error', fail)
    signal?.addEventListener('abort', cancel)
    if (signal?.aborted) cancel()
    else if (element.error) fail()
  })
}
export function makeVideo(url: string) {
  const el = document.createElement('video')
  el.crossOrigin = 'anonymous'
  el.muted = true
  el.playsInline = true
  el.preload = 'auto'
  el.src = url
  return el
}
export function disposeVideo(el: HTMLMediaElement) {
  el.pause()
  el.removeAttribute('src')
  el.load()
}
function getThumbnail(source: CanvasImageSource, w: number, h: number) {
  const thumb = document.createElement('canvas')
  const scale = Math.min(320 / w, 320 / h, 1)
  thumb.width = Math.max(1, Math.round(w * scale))
  thumb.height = Math.max(1, Math.round(h * scale))
  thumb.getContext('2d')!.drawImage(source, 0, 0, thumb.width, thumb.height)
  return source instanceof HTMLImageElement
    ? thumb.toDataURL('image/png')
    : thumb.toDataURL('image/jpeg', 0.86)
}
async function webProbe(file: File, url: string): Promise<MediaInfo> {
  const { name, size: bytes } = file
  const image = /\.(png|jpe?g|webp|bmp|tiff|heic)$/i.test(name)
  const fingerprint = await hash(file)
  const common = {
    name,
    bytes,
    fingerprint,
    uri: name,
    modified: file.lastModified / 1000,
    rotation: 0,
    timeBase: '',
    timescale: 0,
    vfr: false,
    hasAlpha: false,
    codec: file.type.split('/')[1] || name.split('.').pop() || '',
    nominalFPS: 0,
    channels: 0,
    sampleRate: 0,
    audioCodec: '',
  }
  if (image) {
    const img = new Image()
    img.src = url
    await img.decode()
    return {
      ...common,
      kind: 'image',
      hasAlpha: /\.(png|webp)$/i.test(name),
      duration: ticks(5),
      width: img.naturalWidth,
      height: img.naturalHeight,
      thumbnail: getThumbnail(img, img.naturalWidth, img.naturalHeight),
    }
  }
  const video = makeVideo(url)
  try {
    if (!video.readyState) await waitEvent(video, 'loadedmetadata')
    if (!Number.isFinite(video.duration) || !video.duration) throw Error('无法读取时长')
    const result = await mp4Info(file).catch(() => undefined)
    const v = result?.videoTracks[0],
      a = result?.audioTracks[0]
    const { videoWidth: width, videoHeight: height } = video
    const timescale = v?.timescale ?? a?.timescale ?? 0
    const nominalFPS = v && v.duration ? (v.nb_samples * v.timescale) / v.duration : 0
    let thumbnail: string | undefined
    if (width) {
      const ready = waitEvent(video, 'seeked')
      video.currentTime = Math.min(0.5, video.duration / 3)
      await ready
      thumbnail = getThumbnail(video, width, height)
    }
    const header = !width && !a ? await audioHeader(file) : undefined
    let channels = header?.channels ?? a?.audio?.channel_count ?? 0
    const sampleRate = header?.sampleRate ?? a?.audio?.sample_rate ?? 0
    // Never insert a silent audio-only asset. For other unindexed containers,
    // try a bounded decode without reporting its resampled rate as the source.
    if (!header && ((!width && !channels) || ((!result || a) && file.size < 8_000_000))) {
      try {
        const decoded = await webAudio(file.size <= 8_000_000 ? file : file.slice(0, 8_000_000))
        channels = decoded.numberOfChannels
      } catch {
        if (!width && !channels) throw Error('无法识别音轨，请尝试在桌面版导入')
      }
    }
    return {
      ...common,
      kind: width ? 'video' : 'audio',
      width,
      height,
      duration: ticks(video.duration),
      nominalFPS,
      timescale,
      timeBase: timescale ? '1/' + timescale : '',
      codec: v?.codec ?? a?.codec ?? common.codec,
      audioCodec: header?.audioCodec ?? a?.codec ?? '',
      sampleRate,
      channels,
      thumbnail,
    }
  } finally {
    disposeVideo(video)
  }
}
export async function probe(file: Input): Promise<{ asset: Asset; resource: Resource }> {
  if (typeof file === 'string') {
    if (!desktop) throw Error('请重新选择本地文件')
    const info = await invoke<MediaInfo>('probe_media', { path: file })
    const asset = assetSchema.parse({ ...info, id: id() })
    return { asset, resource: { url: convertFileSrc(asset.uri), thumb: info.thumbnail || undefined } }
  }
  const url = URL.createObjectURL(file)
  try {
    const info = await webProbe(file, url)
    return { asset: assetSchema.parse({ ...info, id: id() }), resource: { url, thumb: info.thumbnail, file } }
  } catch (e) {
    URL.revokeObjectURL(url)
    throw e
  }
}
// Return in selection order and avoid launching a decoder for every
// item in a folder at once. Browser files own object URLs until released.
export async function* probeFiles(files: readonly Input[]) {
  const width = desktop ? 2 : 1
  for (let start = 0; start < files.length; start += width) {
    const results = await Promise.allSettled(files.slice(start, start + width).map(probe))
    for (const [n, result] of results.entries()) {
      const index = start + n
      yield { index, file: files[index], result }
    }
  }
}
export async function pickProject(): Promise<Input | undefined> {
  if (!desktop) return (await browserPick('.fferry', false))[0]
  const selected = await open({ title: '打开工程', filters: [{ name: '帧渡工程', extensions: ['fferry'] }] })
  return selected ?? undefined
}
export async function loadProject(file: Input, previous = false) {
  if (typeof file === 'string') {
    const result = await invoke<{ project: unknown; revision: string; backup: boolean }>('read_project', {
      path: file,
      previous,
    })
    return { ...result, project: readProject(result.project) }
  }
  return { project: readProject(await file.text()), revision: undefined, backup: false }
}
export function download(name: string, type: string, data: string | Blob) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([data], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
}
export async function saveProject(p: Project, path?: string, expected?: string, exclusive = false) {
  const data = writeProject(p)
  const name = p.name.replace(/[/\\:]/g, '-') + '.fferry'
  if (!desktop) {
    download(name, 'application/json', data)
    return { path: name, revision: undefined }
  }
  const target =
    path ||
    (await save({
      title: '保存工程',
      filters: [{ name: '帧渡工程', extensions: ['fferry'] }],
      defaultPath: name,
    }))
  if (!target) return
  const revision = await invoke<string>('write_project', {
    path: target,
    data,
    expected: expected ?? null,
    exclusive,
  })
  return { path: target, revision }
}

export async function directoryMatches(assets: Asset[], location?: string) {
  const map = new Map<string, Input>()
  if (desktop) {
    const folder = location ?? (await open({ title: '选择要查找的素材文件夹', directory: true }))
    if (!folder) return
    const wanted = assets.map(({ bytes, fingerprint }) => ({ bytes, fingerprint }))
    const files = await invoke<Record<string, string>>('find_assets', { path: folder, wanted })
    for (const [key, path] of Object.entries(files)) map.set(key, path)
  } else {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.webkitdirectory = true
    const files = await new Promise<File[]>((resolve) => {
      input.onchange = () => resolve(Array.from(input.files ?? []))
      input.oncancel = () => resolve([])
      input.click()
    })
    if (!files.length) return
    const lengths = new Set(assets.map((a) => a.bytes))
    for (const f of files) if (lengths.has(f.size)) map.set(await hash(f), f)
  }
  return map
}

// Keep old links until the project closes so undo can restore an offline reference.
const bindings = new Map<string, Resource>()
function identity(a: Asset) {
  return JSON.stringify([a.id, a.uri, a.fingerprint])
}
export function bind(a: Asset, r: Resource) {
  const old = bindings.get(identity(a))
  if (old && old !== r) freeResource(old)
  bindings.set(identity(a), r)
  resources.set(a.id, r)
}
export function syncBindings(project: Project) {
  resources.clear()
  for (const a of project.assets) {
    const r = bindings.get(identity(a))
    if (r) resources.set(a.id, r)
  }
}
export function clearBindings() {
  for (const item of new Set(bindings.values())) freeResource(item)
  resources.clear()
  bindings.clear()
}
