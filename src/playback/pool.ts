import { readPlanes, type YuvImage } from '../render/yuv'
import { AvcReader } from './avc'
import { activeEffects } from '../core/effects'
import { previews } from '../adapters/preview'
import { textRaster } from '../render/text'
import { invoke } from '@tauri-apps/api/core'
import type { RawFrame } from '../render/compositor'
import { desktop, disposeVideo, makeVideo, resources, waitEvent } from '../adapters/media'
import type { Layer } from '../render/evaluate'
import { seconds } from '../core/time'

/** WebKit may emit seeked before the new frame becomes available and it
 * only emits loadeddata once per resource. Re-check readiness on every signal. */
function seekFrame(el: HTMLVideoElement, t: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let guard = 0
    const events = ['seeked', 'loadeddata', 'canplay', 'timeupdate', 'error']
    const begin = performance.now()
    function stop() {
      clearTimeout(guard)
      for (const event of events) el.removeEventListener(event, changed)
      signal.removeEventListener('abort', abort)
    }
    function abort() {
      stop()
      reject(new DOMException('已取消', 'AbortError'))
    }
    function changed() {
      clearTimeout(guard)
      if (signal.aborted) {
        abort()
        return
      }
      if (el.error || performance.now() - begin > 8000) {
        stop()
        reject(
          Error(
            '无法定位视频 ' +
              t.toFixed(3) +
              ' s，解码状态 ' +
              el.readyState +
              ' / ' +
              el.currentTime.toFixed(3) +
              ' s' +
              (el.seeking ? ' · 定位超时' : '') +
              '，请检查素材或开启代理',
          ),
        )
      } else if (!el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - t) < 0.005) {
        stop()
        resolve()
      } else guard = window.setTimeout(changed, 20)
    }
    for (const event of events) el.addEventListener(event, changed)
    signal.addEventListener('abort', abort, { once: true })
    try {
      el.currentTime = t
      guard = window.setTimeout(changed, 20)
    } catch (e) {
      stop()
      reject(e)
    }
  })
}
interface Slot {
  url: string
  el: HTMLVideoElement | HTMLImageElement
  load: Promise<void>
  abort?: AbortController
  current?: number
  used: number
  playing?: boolean
}
export class MediaPool {
  constructor(private preview = false) {}
  quality = 1080
  private avc = new Map<string, AvcReader>()
  private rejected = new Set<string>()
  diagnostics = { decoded: 0, fallback: 0, reason: '', format: '', colors: '' }
  private async readAvc(
    key: string,
    path: string,
    bytes: number,
    width: number,
    height: number,
    layer: Layer,
    playing: boolean,
    signal: AbortSignal,
  ) {
    if (this.rejected.has(key)) return
    let reader = this.avc.get(key)
    if (reader) this.avc.delete(key)
    else
      reader = new AvcReader({
        path,
        bytes,
        width,
        height,
        exportFPS: !this.preview && layer.asset.kind === 'video' ? layer.asset.nominalFPS : undefined,
      })
    this.avc.set(key, reader)
    if (this.avc.size > 5) {
      const [key, old] = this.avc.entries().next().value!
      old.close()
      this.avc.delete(key)
    }
    try {
      const picture = await reader.frame(layer.sourceTime, playing, layer.rate < 0, signal, layer.id)
      const a = layer.asset
      this.diagnostics.format = picture.format ?? 'unknown'
      if (a.kind === 'video' && key === a.fingerprint) {
        try {
          // VideoToolbox can expand limited H.264 into full-range I420.
          // Use the decoded plane range, retaining the source matrix when
          // the platform guesses BT.709 for an untagged BT.601 source.
          const range = picture.colorSpace?.fullRange ?? !!a.fullRange
          const image = await readPlanes(picture, a.matrix === 'bt709', range)
          if (import.meta.env.DEV && !this.diagnostics.colors) {
            this.diagnostics.colors = [
              a.matrix || 'untagged',
              a.fullRange ? 'pc' : 'tv',
              range ? 'pc' : 'tv',
            ].join('/')
          }
          if (!this.preview && (image.width !== width || image.height !== height))
            throw Error('视频显示尺寸发生变化')
          this.diagnostics.decoded++
          return image
        } finally {
          picture.close()
        }
      }
      this.diagnostics.decoded++
      return picture
    } catch (err) {
      if (signal.aborted || this.avc.get(key) !== reader) throw err
      reader.close()
      this.avc.delete(key)
      this.rejected.add(key)
      this.diagnostics.reason = String(err).slice(0, 100)
      this.diagnostics.fallback++
    }
  }
  private slots = new Map<string, Slot>()
  private pool = crypto.randomUUID()
  private requested = new Map<string, Promise<RawFrame>>()
  private expire = 0
  private cache = new Map<string, { stamp: string; frame: RawFrame }>()
  private release() {
    clearTimeout(this.expire)
    if (desktop) void invoke('release_decoder', { pool: this.pool }).catch(() => {})
    this.pool = crypto.randomUUID()
    this.requested.clear()
    this.cache.clear()
  }
  private async decode(layer: Layer, signal: AbortSignal): Promise<RawFrame> {
    const a = layer.asset,
      pool = this.pool
    if (a.kind === 'text') throw Error('文字层无需解码')
    const ratio = Math.min(
      1,
      4096 / Math.max(a.width, a.height),
      this.preview ? this.quality / Math.min(a.width, a.height) : 1,
    )
    const width = Math.max(1, Math.round(a.width * ratio)),
      height = Math.max(1, Math.round(a.height * ratio))
    const request = {
      path: a.uri,
      pool,
      slot: layer.id + '-' + a.fingerprint,
      tick: layer.sourceTime,
      width,
      height,
      reverse: layer.rate < 0,
    }
    const stamp = [request.slot, request.tick, width, height].join('|')
    const cached = this.cache.get(layer.id)
    if (cached?.stamp === stamp) return cached.frame
    const previous = this.requested.get(layer.id)
    const task = (async () => {
      if (previous) await previous.catch(() => {})
      signal.throwIfAborted()
      if (this.pool !== pool) throw new DOMException('已停止定位', 'AbortError')
      const bytes = await invoke<ArrayBuffer>('decode_frame', { request })
      signal.throwIfAborted()
      if (bytes.byteLength !== width * height * 4) throw Error('收到不完整的视频画面')
      const frame = { width, height, pixels: new Uint8Array(bytes) }
      if (pool === this.pool) {
        this.cache.delete(layer.id)
        this.cache.set(layer.id, { stamp, frame })
        while (this.cache.size > 3) this.cache.delete(this.cache.keys().next().value!)
      }
      return frame
    })()
    this.requested.set(layer.id, task)
    clearTimeout(this.expire)
    try {
      return await task
    } finally {
      if (this.requested.get(layer.id) === task) this.requested.delete(layer.id)
      if (!this.requested.size) this.expire = window.setTimeout(() => this.release(), 15000)
    }
  }
  private slotFor(layer: Layer) {
    const url = resources.get(layer.asset.id)?.url
    if (!url) return
    const key = layer.id
    let slot = this.slots.get(key)
    if (slot?.url !== url) {
      if (slot) this.remove(key, slot)
      const el = layer.asset.kind === 'image' ? new Image() : makeVideo(url)
      let load: Promise<void>
      if (el instanceof HTMLImageElement) {
        el.crossOrigin = 'anonymous'
        el.src = url
        load = el.decode()
      } else {
        load = el.readyState >= 2 ? Promise.resolve() : waitEvent(el, 'loadeddata')
      }
      slot = { el, url, load, used: 0 }
      this.slots.set(key, slot)
    }
    slot.used = performance.now()
    return slot
  }
  async get(
    layer: Layer,
    playing: boolean,
    signal: AbortSignal,
  ): Promise<
    HTMLImageElement | HTMLVideoElement | HTMLCanvasElement | VideoFrame | RawFrame | YuvImage | undefined
  > {
    if (layer.asset.kind === 'text') return textRaster(layer.asset.text, layer.canvas).canvas
    if (!resources.get(layer.asset.id)?.url) return
    const a = layer.asset
    const proxy = this.preview && desktop && a.kind === 'video' ? previews.selected(a) : undefined
    if (proxy && a.kind === 'video') {
      const fast = await this.readAvc(
        proxy.token,
        proxy.path,
        proxy.bytes,
        proxy.width,
        proxy.height,
        layer,
        playing,
        signal,
      )
      if (fast) return fast
      const item = {
        ...layer,
        asset: { ...a, uri: proxy.path, fingerprint: proxy.hash, width: proxy.width, height: proxy.height },
      }
      try {
        return await this.decode(item, signal)
      } catch (err) {
        if (signal.aborted) throw err
        previews.invalidate(proxy.token)
      }
    }
    if (
      layer.rate > 0 &&
      desktop &&
      a.kind === 'video' &&
      a.codec === 'h264' &&
      !a.rotation &&
      !a.hasAlpha &&
      /\.(mp4|mov|m4v)$/i.test(a.uri)
    ) {
      // For HD export only read compressed original samples when both the
      // colour conversion and presentation times are known. Effect pipelines
      // keep FFmpeg's exact RGB values, especially at colour-key thresholds.
      const originalHD =
        !this.preview &&
        !a.vfr &&
        a.matrix === 'bt709' &&
        a.fullRange === false &&
        Math.min(a.width, a.height) >= 720 &&
        Math.max(a.width, a.height) <= 4096 &&
        a.width % 2 === 0 &&
        a.height % 2 === 0 &&
        a.nominalFPS > 0 &&
        !activeEffects(layer.clip).length
      if ((playing && this.preview) || originalHD) {
        const fast = await this.readAvc(a.fingerprint, a.uri, a.bytes, a.width, a.height, layer, true, signal)
        if (fast) return fast
      }
    }
    return this.read(layer, playing, signal)
  }
  private async read(layer: Layer, playing: boolean, signal: AbortSignal) {
    if (layer.asset.kind === 'text') throw Error('文字层无需媒体流')
    if (desktop && layer.asset.kind === 'video') return this.decode(layer, signal)
    playing = playing && layer.rate > 0
    const slot = this.slotFor(layer)
    if (!slot) return
    await slot.load
    signal.throwIfAborted()
    const el = slot.el
    if (el instanceof HTMLImageElement) return el
    const offset = Math.min(0.001, 0.1 / Math.max(1, layer.asset.nominalFPS))
    const t = Math.max(
      0,
      Math.min(el.duration - offset, seconds(layer.sourceTime) + (layer.rate < 0 ? -offset : offset)),
    )
    const fast = playing && slot.playing && !el.paused && Math.abs(el.currentTime - t) < 0.075
    if (!fast && (el.seeking || Math.abs(el.currentTime - t) > 0.0005 || el.readyState < 2)) {
      el.pause()
      await seekFrame(el, t, signal)
    }
    signal.throwIfAborted()
    if (playing && slot.playing && el.playbackRate !== layer.rate) el.playbackRate = layer.rate
    if ((playing && !slot.playing) || (playing && el.paused)) {
      el.playbackRate = layer.rate
      void el.play().catch(() => {
        slot.playing = false
      })
    }
    if (!playing) el.pause()
    slot.playing = playing
    slot.current = t
    return el
  }
  pause(active = new Set<string>()) {
    for (const reader of this.avc.values()) reader.releaseInactive(active)
    for (const [id, slot] of this.slots)
      if (!active.has(id)) {
        if (slot.el instanceof HTMLVideoElement) slot.el.pause()
        slot.playing = false
      }
    if (this.slots.size > 8) {
      for (const [id, slot] of Array.from(this.slots).sort((a, b) => a[1].used - b[1].used)) {
        if (this.slots.size <= 8) break
        if (!active.has(id)) this.remove(id, slot)
      }
    }
  }
  private remove(id: string, slot: Slot) {
    slot.abort?.abort()
    if (slot.el instanceof HTMLVideoElement) disposeVideo(slot.el)
    this.slots.delete(id)
  }
  close() {
    this.release()
    for (const reader of this.avc.values()) reader.close()
    this.avc.clear()
    this.rejected.clear()
    for (const [id, slot] of this.slots) this.remove(id, slot)
  }
}
