import { invoke } from '@tauri-apps/api/core'
import type { Project } from '../core/project'
import { frame } from '../core/time'
import { Nv12Surface } from './nv12'
import { Compositor } from './compositor'
import { evaluate } from './evaluate'
import type { Plan } from './plan'
import { MediaPool } from '../playback/pool'

/** Timings are collected only by a development build. */
const empty = () => ({
  frames: 0,
  decodeMs: 0,
  gpuMs: 0,
  writeMs: 0,
  blockedMs: 0,
  bytes: 0,
  fast: 0,
  failed: 0,
  format: '',
  colors: '',
})
export const renderStats = empty()

/** Freeze the project and sample at the exact output cadence, outside the playback clock. */
export async function renderFrames(
  project: Project,
  start: number,
  plan: Plan,
  jobId: string,
  signal: AbortSignal,
  report: (done: number) => void,
) {
  const pool = new MediaPool()
  const view = new Compositor(document.createElement('canvas'))
  const { gl } = view
  const { width, height, duration, fps } = plan
  const size = width * height * (plan.nv12 ? 1.5 : 4)
  // Let FFmpeg consume one buffer while we produce the next. A second
  // large CPU allocation is avoided for uncommon oversized fallback frames.
  const buffers = [new Uint8Array(size)]
  if (size <= 4 * 1024 * 1024) buffers.push(new Uint8Array(size))
  let writing: Promise<void> | undefined
  let packed: Nv12Surface | undefined
  const step = frame(fps)
  if (import.meta.env.DEV) Object.assign(renderStats, empty())
  let lastUpdate = 0
  const write = async (bytes: Uint8Array, index: number, done: number) => {
    const send = import.meta.env.DEV ? performance.now() : 0
    await invoke('supply_frame', bytes, { headers: { 'x-job-id': jobId, 'x-frame-index': String(index) } })
    if (import.meta.env.DEV) {
      renderStats.frames++
      renderStats.writeMs += performance.now() - send
      renderStats.bytes += bytes.length
    }
    if (!signal.aborted && (performance.now() - lastUpdate > 100 || done >= duration)) {
      lastUpdate = performance.now()
      report(done)
    }
  }
  const drain = async () => {
    if (!writing) return
    const before = import.meta.env.DEV ? performance.now() : 0
    await writing
    writing = undefined
    if (import.meta.env.DEV) renderStats.blockedMs += performance.now() - before
    signal.throwIfAborted()
  }
  try {
    if (plan.nv12) packed = new Nv12Surface(gl, width, height)
    for (let t = 0, index = 0; t < duration; t += step, index++) {
      signal.throwIfAborted()
      const before = import.meta.env.DEV ? performance.now() : 0
      const layers = evaluate(project, start + t).filter((l) => l.visible)
      const active = new Set(layers.map((l) => l.id))
      pool.pause(active)
      const frames = await Promise.all(
        layers.map(async (layer) => {
          const image = await pool.get(layer, false, signal)
          if (!image) throw Error('缺少画面素材「' + layer.asset.name + '」')
          return { layer, image }
        }),
      )
      signal.throwIfAborted()
      const ready = import.meta.env.DEV ? performance.now() : 0
      const bytes = buffers[index % buffers.length]
      if (buffers.length === 1) await drain()
      const drawing = import.meta.env.DEV ? performance.now() : 0
      view.draw(frames, width, height, undefined, packed?.source)
      if (packed) packed.read(bytes)
      else gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
        throw Error('GPU 合成失败，请关闭其他高负载应用并重试')
      if (import.meta.env.DEV) {
        renderStats.decodeMs += ready - before
        renderStats.gpuMs += performance.now() - drawing
        renderStats.fast = pool.diagnostics.decoded
        renderStats.failed = pool.diagnostics.fallback
        renderStats.format = pool.diagnostics.format
        renderStats.colors = pool.diagnostics.colors
      }
      if (writing) await drain()
      signal.throwIfAborted()
      writing = write(bytes, index, t + step)
      // Observe failures during concurrent decoding. drain() still rethrows
      // the original error before any subsequent frame can enter the pipe.
      void writing.catch(() => {})
    }
    if (writing) await writing
  } finally {
    pool.close()
    packed?.close()
    view.close()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
