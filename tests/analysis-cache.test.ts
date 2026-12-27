import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { atlas, clearAnalysis } from '../src/adapters/analysis'
import type { Resource } from '../src/adapters/media'
import type { Asset } from '../src/core/project'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../src/adapters/media', () => ({ desktop: true }))
const read = vi.mocked(invoke)
const load = (part: number) =>
  atlas({ fingerprint: 'synthetic' } as Asset, {} as Resource, part, new AbortController().signal)
function fixture() {
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 112 * 24
      naturalHeight = 64
      async decode() {}
    },
  )
  read.mockResolvedValue(new ArrayBuffer(1))
}
afterEach(() => {
  clearAnalysis()
  vi.unstubAllGlobals()
  read.mockReset()
})

it('按解码尺寸保留最近访问的 48 份图集', async () => {
  fixture()
  for (let i = 0; i < 48; i++) await load(i)
  await load(0)
  await load(48)
  await load(0)
  expect(read).toHaveBeenCalledTimes(49)
  await load(1)
  expect(read).toHaveBeenCalledTimes(50)
  clearAnalysis()
  await load(0)
  expect(read).toHaveBeenCalledTimes(51)
})

it('切换工程时跳过还没启动的请求，旧任务返回不覆盖新工程', async () => {
  fixture()
  let finish!: (value: ArrayBuffer) => void
  const delayed = new Promise<ArrayBuffer>((resolve) => {
    finish = resolve
  })
  read.mockReturnValueOnce(delayed).mockReturnValueOnce(delayed)
  const first = load(0)
  const second = load(1)
  const queued = load(2)
  clearAnalysis()
  const next = load(0)
  finish(new ArrayBuffer(1))
  await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
  await Promise.all([first, second, next])
  expect(load(0)).toBe(next)
  expect(read).toHaveBeenCalledTimes(3)
})
