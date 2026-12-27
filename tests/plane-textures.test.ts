import { expect, it, vi } from 'vitest'
import { ColorConverter } from '../src/render/yuv'

vi.mock('../src/render/program', () => ({ createProgram: () => ({}) }))

it('画中画交替尺寸复用平面，格式改变淘汰最旧项，4K 只留一套，关闭全部释放', () => {
  const make = vi.fn(() => ({})),
    free = vi.fn(),
    upload = vi.fn(),
    replace = vi.fn()
  const gl = new Proxy(
    { createTexture: make, deleteTexture: free, texImage2D: upload, texSubImage2D: replace },
    {
      get: (target, key) => Reflect.get(target, key) ?? (() => {}),
    },
  ) as unknown as WebGL2RenderingContext
  const view = new ColorConverter(gl)
  const push = (width: number, count = 3) =>
    view.convert(
      {
        width,
        height: (width * 9) / 16,
        planes: Array.from({ length: count }, () => new Uint8Array(1)),
        full: false,
        hd: true,
      },
      {} as WebGLTexture,
      true,
    )
  push(1920)
  push(640)
  push(1920)
  push(640)
  expect(upload).toHaveBeenCalledTimes(6)
  expect(replace).toHaveBeenCalledTimes(6)
  expect(make).toHaveBeenCalledTimes(6)
  push(640, 2)
  expect(free).toHaveBeenCalledTimes(3)
  push(640, 2)
  expect(replace).toHaveBeenCalledTimes(8)
  push(3840)
  expect(free).toHaveBeenCalledTimes(9)
  view.close()
  expect(free).toHaveBeenCalledTimes(12)
  expect(new Set(free.mock.calls.map((row: unknown[]) => row[0])).size).toBe(12)
})
