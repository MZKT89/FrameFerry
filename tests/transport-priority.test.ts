import { afterEach, expect, test, vi } from 'vitest'
import { newProject, newClip, mainTrack, type Asset } from '../src/core/project'
import { T } from '../src/core/time'
import { Transport } from '../src/playback/transport'

const { picture, audio, prepare, draw } = vi.hoisted(() => ({
  picture: vi.fn(),
  audio: vi.fn(),
  prepare: vi.fn(),
  draw: vi.fn(),
}))
vi.mock('../src/adapters/media', () => ({ desktop: true, reason: String }))
vi.mock('../src/render/compositor', () => ({
  Compositor: class {
    draw = draw
    close() {}
  },
}))
vi.mock('../src/playback/pool', () => ({
  MediaPool: class {
    get = picture
    prepare = prepare
    pause() {}
    close() {}
  },
}))
vi.mock('../src/playback/audio', () => ({
  Sound: class {
    prepare = audio
    stop() {}
  },
}))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

test('冷读取图时不抢跑预读，切换目标和关闭监看都会作废旧预热', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const p = newProject()
  const a = { id: 'a', kind: 'video', duration: T * 6, name: 'sample', width: 640, height: 360 } as Asset
  p.assets.push(a)
  mainTrack(p).clips.push(newClip(a, 0, 30))
  const deck = new Transport(p, () => true)
  picture.mockResolvedValue(undefined)
  const off = deck.attach({} as HTMLCanvasElement)
  await vi.advanceTimersByTimeAsync(0)
  draw.mockClear()
  let release!: () => void
  picture.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)))
  const task = deck.seek(T)
  await vi.advanceTimersByTimeAsync(220)
  expect(deck.snapshot().waiting).toBe(true)
  expect(audio).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
  release()
  await task
  expect(draw).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(38)
  await deck.seek(2 * T)
  await vi.advanceTimersByTimeAsync(40)
  expect(audio).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(16)
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(audio).toHaveBeenCalledExactlyOnceWith(p, 2 * T, undefined)
  await deck.seek(3 * T)
  off()
  await vi.advanceTimersByTimeAsync(4000)
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(audio).toHaveBeenCalledTimes(1)
})
