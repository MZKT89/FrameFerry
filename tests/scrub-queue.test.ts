import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ScrubQueue } from '../src/playback/scrub'
let callback: FrameRequestCallback | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    callback = cb
    return 0
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    callback = undefined
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  callback = undefined
})
it('首个播放头位置即时反馈，刷新前只解最后一帧，唤醒不会重复', async () => {
  const cursor = vi.fn(),
    draw = vi.fn(async () => {}),
    q = new ScrubQueue(cursor, draw)
  for (let i = 0; i < 120; i++) q.move(i)
  expect(cursor.mock.calls).toEqual([[0]])
  expect(draw).not.toHaveBeenCalled()
  callback?.(15)
  expect(cursor.mock.calls).toEqual([[0], [119]])
  q.move(119)
  await vi.advanceTimersByTimeAsync(100)
  expect(draw.mock.calls).toEqual([[119]])
})
it('正在解码时更新指针且只保留最后一个目标，遮挡时有超时唤醒', async () => {
  const cursor = vi.fn(),
    seen: number[] = []
  let finish!: () => void
  const q = new ScrubQueue(cursor, (n) => {
    seen.push(n)
    return new Promise((r) => {
      finish = r
    })
  })
  q.move(40)
  await vi.advanceTimersByTimeAsync(24)
  for (let i = 41; i <= 50; i++) {
    q.move(i)
    callback?.(i)
  }
  expect(seen).toEqual([40])
  expect(cursor).toHaveBeenLastCalledWith(50)
  finish()
  await vi.advanceTimersByTimeAsync(1)
  expect(seen).toEqual([40, 50])
  q.move(51)
  callback?.(51)
  q.close()
  finish()
  q.move(52)
  await vi.advanceTimersByTimeAsync(100)
  expect(seen).toEqual([40, 50])
})
it('未刷新的新位置淘汰已排队的旧位置，关闭后不得再取图', async () => {
  let finish!: () => void
  const draw = vi.fn(
    () =>
      new Promise<void>((r) => {
        finish = r
      }),
  )
  const q = new ScrubQueue(vi.fn(), draw)
  q.move(2)
  callback?.(1)
  q.move(3)
  callback?.(2)
  q.move(4)
  finish()
  await vi.advanceTimersByTimeAsync(1)
  expect(draw.mock.calls).toEqual([[2]])
  q.close()
  expect(callback).toBeUndefined()
  await vi.advanceTimersByTimeAsync(100)
  expect(draw.mock.calls).toEqual([[2]])
})
