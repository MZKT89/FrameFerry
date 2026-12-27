import { expect, it, vi } from 'vitest'
import { NextFrames } from '../src/playback/ahead'
import type { Layer } from '../src/render/evaluate'
import type { YuvImage } from '../src/render/yuv'

const first = { id: 'a', asset: { id: 'one' }, sourceTime: 9 } as Layer
const image = {} as YuvImage
const signal = new AbortController().signal

it('同一帧只交给一个使用者，归还责任随帧转移', async () => {
  const free = vi.fn(),
    queue = new NextFrames(free)
  const prepare = vi.fn(async () => image)
  queue.add(first, prepare)
  queue.add(first, prepare)
  const pending = queue.take({ ...first }, signal)
  queue.clear()
  expect(await pending).toBe(image)
  expect(queue.take(first, signal)).toBeUndefined()
  expect(prepare).toHaveBeenCalledTimes(1)
  expect(free).not.toHaveBeenCalled()
})
it('跳转、替换源与重置均取消读取，迟到的帧只归还一次', async () => {
  for (const next of [{ ...first, sourceTime: 10 }, { ...first, asset: { ...first.asset } }, undefined]) {
    const free = vi.fn(),
      queue = new NextFrames(free)
    let end!: (img: YuvImage) => void
    let request!: AbortSignal
    queue.add(first, (s) => {
      request = s
      return new Promise((ok) => {
        end = ok
      })
    })
    if (next) expect(queue.take(next, signal)).toBeUndefined()
    queue.clear()
    expect(request.aborted).toBe(true)
    end(image)
    await vi.waitFor(() => expect(free).toHaveBeenCalledTimes(1))
  }
})
it('两条未完成请求限制并发，失败后允许重新读取', async () => {
  const free = vi.fn(),
    queue = new NextFrames(free)
  const rejected = vi.fn(async () => {
    throw Error('未准备好')
  })
  const second = { ...first, id: 'b' }
  for (const id of ['a', 'b', 'c']) queue.add({ ...first, id }, rejected)
  expect(rejected).toHaveBeenCalledTimes(2)
  expect(await queue.take(first, signal)).toBeUndefined()
  expect(await queue.take(second, signal)).toBeUndefined()
  queue.add(first, async () => image)
  expect(await queue.take(first, signal)).toBe(image)
  expect(free).not.toHaveBeenCalled()
})
it('定位取消也中止已由播放器取走的待解码请求', async () => {
  const queue = new NextFrames(vi.fn()),
    cancel = new AbortController()
  queue.add(
    first,
    (s) => new Promise((_, reject) => s.addEventListener('abort', () => reject(s.reason), { once: true })),
  )
  const promise = queue.take(first, cancel.signal)
  cancel.abort()
  expect(await promise).toBeUndefined()
})

it('同一路按顺序预读两帧，跨过一帧时只返还过期帧', async () => {
  const free = vi.fn(),
    queue = new NextFrames(free)
  let complete!: (value: YuvImage) => void
  const later = { ...first, sourceTime: 10 },
    result = {} as YuvImage
  queue.add(
    first,
    () =>
      new Promise((ok) => {
        complete = ok
      }),
  )
  const read = vi.fn(async () => result)
  queue.add(later, read, true)
  queue.add({ ...later, sourceTime: 11 }, read, true)
  expect(read).not.toHaveBeenCalled()
  complete(image)
  expect(await queue.take(later, signal)).toBe(result)
  expect(read).toHaveBeenCalledTimes(1)
  expect(free).toHaveBeenCalledTimes(1)
  expect(free).toHaveBeenCalledWith(image)
  queue.clear()
  expect(free).toHaveBeenCalledTimes(1)
})
it('同一时间切回原片、启用或更换代理时，旧画面只回收一次', async () => {
  for (const [from, to] of [
    ['old', undefined],
    [undefined, 'new'],
    ['old', 'new'],
  ]) {
    const free = vi.fn(),
      queue = new NextFrames(free)
    queue.add(first, async () => image, false, from)
    expect(queue.take(first, signal, to)).toBeUndefined()
    await vi.waitFor(() => expect(free).toHaveBeenCalledTimes(1))
    queue.add(first, async () => image, false, to)
    expect(await queue.take(first, signal, to)).toBe(image)
    expect(free).toHaveBeenCalledTimes(1)
  }
})
it('下一帧无片段时停止预读，取消的第二帧不创建新窗口', async () => {
  const free = vi.fn(),
    queue = new NextFrames(free)
  let complete!: (value: YuvImage) => void
  const next = vi.fn(async () => image)
  queue.add(
    first,
    () =>
      new Promise((ok) => {
        complete = ok
      }),
  )
  queue.add({ ...first, sourceTime: 10 }, next, true)
  queue.retain([])
  complete(image)
  await vi.waitFor(() => expect(free).toHaveBeenCalledTimes(1))
  expect(next).not.toHaveBeenCalled()
})
