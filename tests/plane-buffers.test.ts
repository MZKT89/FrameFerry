import { expect, it } from 'vitest'
import { PlaneBuffers } from '../src/render/yuv'

const image = (n: number) => {
  const pixels = new Uint8Array(n)
  return { width: 2, height: 2, hd: true, full: false, planes: [pixels.subarray(0, 4), pixels.subarray(4)] }
}

it('不同图层独占写入区，回收不能重复登记', () => {
  const pool = new PlaneBuffers()
  const frame = image(6)
  pool.recycle(frame)
  pool.recycle(frame)
  expect(pool.take(12).byteLength).toBe(12)
  expect(pool.take(6).buffer).toBe(frame.planes[0].buffer)
  expect(pool.take(6).buffer).not.toBe(frame.planes[0].buffer)
  expect(pool.hits).toBe(1)
})

it('空闲画面最多三份且总计不超过 16 MiB', () => {
  const pool = new PlaneBuffers()
  for (const n of [6, 12, 18, 24]) pool.recycle(image(n))
  pool.take(6)
  expect(pool.hits).toBe(0)
  const n = 9 * 1024 ** 2
  pool.recycle(image(n))
  pool.recycle(image(n))
  pool.take(n)
  pool.take(n)
  expect(pool.hits).toBe(1)
})
