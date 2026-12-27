import type { Project } from '../core/project'
import { frame } from '../core/time'
import { Nv12Surface } from './nv12'
import { PlaneBuffers } from './yuv'
import { Compositor } from './compositor'
import { evaluate } from './evaluate'
import { compositeTimes, type Plan } from './plan'
import { MediaPool } from '../playback/pool'

/** Freeze the project and sample at the exact output cadence, outside the playback clock. */
export async function renderFrames(
  project: Project,
  start: number,
  plan: Plan,
  signal: AbortSignal,
  report: (done: number) => void,
  submit: (bytes: Uint8Array, index: number) => Promise<void>,
) {
  const planes = new PlaneBuffers()
  const pool = new MediaPool(false, planes)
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
  let lastUpdate = 0
  const write = async (bytes: Uint8Array, index: number, done: number) => {
    await submit(bytes, index)
    if (!signal.aborted && (performance.now() - lastUpdate > 100 || done >= duration)) {
      lastUpdate = performance.now()
      report(done)
    }
  }
  const drain = async () => {
    if (!writing) return
    await writing
    writing = undefined
    signal.throwIfAborted()
  }
  try {
    if (plan.nv12) packed = new Nv12Surface(gl, width, height)
    let index = 0
    for (const t of compositeTimes(plan)) {
      signal.throwIfAborted()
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
      const bytes = buffers[index % buffers.length]
      if (buffers.length === 1) await drain()
      view.draw(frames, width, height, undefined, packed?.source)
      for (const { image } of frames) if ('planes' in image) planes.recycle(image)
      if (packed) packed.read(bytes)
      else gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
        throw Error('GPU 合成失败，请关闭其他高负载应用并重试')
      if (writing) await drain()
      signal.throwIfAborted()
      writing = write(bytes, index++, t + step)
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
