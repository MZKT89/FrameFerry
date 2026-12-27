import { invoke } from '@tauri-apps/api/core'
import { desktop, makeVideo, disposeVideo, waitEvent, type Resource } from './media'
import type { Asset } from '../core/project'
import { seconds } from '../core/time'
import { webAudio } from './webAudio'

export const samplesPerSecond = 300
export const peakSeconds = 30
export const tileSeconds = 12
const tileWidth = 112,
  tileHeight = 64
type Picture = HTMLImageElement | HTMLCanvasElement
export type Peaks = Uint8Array[]
type Part = Peaks | Picture
interface Request {
  start: () => void
  needed: () => boolean
  skip: () => void
}
const pending: Request[] = []
let active = 0
let paused = 0
let playing = 0
// Do not start two new thumbnail/waveform transcodes while the viewer is
// following the audio clock. Existing jobs and cached hits are unaffected.
export function limitAnalysis() {
  playing++
  let released = false
  return () => {
    if (released) return
    released = true
    playing--
    pump()
  }
}
export function analysisIdle() {
  return !active && !pending.length
}
/** Yield pending thumbnail and waveform jobs during native export. Keep
 * in-flight results and honor cancelled waiters when scheduling resumes. */
export function deferAnalysis() {
  paused++
  let released = false
  return () => {
    if (released) return
    released = true
    paused--
    pump()
  }
}
function pump() {
  while (!paused && active < (playing ? 1 : 2) && pending.length) {
    const next = pending.shift()!
    if (!next.needed()) {
      next.skip()
      continue
    }
    active++
    next.start()
  }
}
type Entry = { waiters: Set<AbortSignal>; value: Promise<Part>; bytes?: number }
const cache = new Map<string, Entry>()
const budget = 32 * 1024 ** 2
let retained = 0
function weight(part: Part) {
  if (Array.isArray(part)) return part.reduce((sum, p) => sum + p.byteLength, 0)
  return 'naturalWidth' in part ? part.naturalWidth * part.naturalHeight * 4 : part.width * part.height * 4
}
export function clearAnalysis() {
  cache.clear()
  retained = 0
  for (const request of pending.splice(0)) request.skip()
}
function cached<P extends Part>(key: string, signal: AbortSignal, run: () => Promise<P>) {
  let entry = cache.get(key)
  if (entry) cache.delete(key)
  else {
    const waiters = new Set<AbortSignal>()
    const value = new Promise<Part>((resolve, reject) => {
      pending.push({
        needed: () => [...waiters].some((s) => !s.aborted),
        skip: () => reject(new DOMException('已跳过', 'AbortError')),
        start: () =>
          void run()
            .then(resolve, reject)
            .finally(() => {
              active--
              pump()
            }),
      })
    })
    entry = { waiters, value }
    const record = entry
    value.then(
      (part) => {
        record.waiters.clear()
        if (cache.get(key) !== record) return
        record.bytes = weight(part)
        retained += record.bytes
        for (const [id, old] of cache) {
          if (cache.size <= 96 && retained <= budget) break
          if (old.bytes === undefined) continue
          cache.delete(id)
          retained -= old.bytes
        }
      },
      () => {
        if (cache.get(key) === record) cache.delete(key)
      },
    )
  }
  cache.set(key, entry)
  if (entry.bytes === undefined) entry.waiters.add(signal)
  pump()
  return entry.value as Promise<P>
}
async function webPeaks(resource: Resource, part: number) {
  if (!resource.file || resource.file.size > 150_000_000) throw Error('请在桌面版中分析较大的素材')
  const buffer = await webAudio(resource.file)
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
  const offset = part * buffer.sampleRate * peakSeconds
  const length = Math.min(buffer.length - offset, buffer.sampleRate * peakSeconds)
  const stride = buffer.sampleRate / samplesPerSecond
  const peaks = new Uint8Array(Math.max(0, Math.ceil(length / stride)) * 2)
  for (let i = 0; i < length; i++) {
    const p = 2 * Math.floor(i / stride)
    for (const samples of channels) {
      const v = Math.min(255, Math.max(-255, Math.trunc(samples[offset + i] * 256)))
      if (v > peaks[p]) peaks[p] = v
      if (-v > peaks[p + 1]) peaks[p + 1] = -v
    }
  }
  return peaks
}
export function peakLevels(bytes: Uint8Array) {
  const levels = [bytes]
  while (bytes.length > 2) {
    const next = new Uint8Array(Math.ceil(bytes.length / 4) * 2)
    for (let i = 0; i < next.length; i += 2) {
      next[i] = Math.max(bytes[2 * i], bytes[2 * i + 2] ?? 0)
      next[i + 1] = Math.max(bytes[2 * i + 1], bytes[2 * i + 3] ?? 0)
    }
    levels.push(next)
    bytes = next
  }
  return levels
}
function analyze(a: Asset, part: number, wave: boolean) {
  return invoke<ArrayBuffer>('analyze_media', { path: a.uri, key: a.fingerprint, part, wave })
}
export function audioPeaks(a: Asset, r: Resource, part: number, signal: AbortSignal) {
  return cached('a:' + a.fingerprint + ':' + part, signal, async () =>
    peakLevels(desktop ? new Uint8Array(await analyze(a, part, true)) : await webPeaks(r, part)),
  )
}
async function webStrip(a: Asset, r: Resource, part: number) {
  const view = makeVideo(r.url)
  const out = document.createElement('canvas')
  out.width = tileWidth * tileSeconds * 2
  out.height = tileHeight
  const g = out.getContext('2d')!
  const scale = Math.min(tileWidth / a.width, tileHeight / a.height)
  const w = a.width * scale,
    h = a.height * scale
  try {
    if (!view.readyState) await waitEvent(view, 'loadedmetadata')
    for (let i = 0; i < tileSeconds * 2; i++) {
      const start = part * tileSeconds + i / 2
      if (start >= seconds(a.duration)) break
      const ready = waitEvent(view, 'seeked')
      view.currentTime = Math.min(start + 0.24, view.duration - 0.001)
      await ready
      g.drawImage(view, i * tileWidth + (tileWidth - w) / 2, (tileHeight - h) / 2, w, h)
    }
    return out
  } finally {
    disposeVideo(view)
  }
}
export function atlas(a: Asset, r: Resource, part: number, signal: AbortSignal) {
  return cached<Picture>('v:' + a.fingerprint + ':' + part, signal, async () => {
    if (!desktop) return webStrip(a, r, part)
    const data = await analyze(a, part, false)
    const img = new Image()
    img.src = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }))
    try {
      await img.decode()
      return img
    } finally {
      URL.revokeObjectURL(img.src)
    }
  })
}
