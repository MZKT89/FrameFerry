import { afterEach, expect, test, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { audioPeaks, clearAnalysis, deferAnalysis, limitAnalysis } from '../src/adapters/analysis'
import type { Asset } from '../src/core/project'

vi.mock('../src/adapters/media', () => ({ desktop: true }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const asset = { fingerprint: 'audio', uri: 'original.wav' } as Asset
const request = (part: number, signal = new AbortController().signal) =>
  audioPeaks(asset, { url: asset.uri }, part, signal)
afterEach(() => {
  clearAnalysis()
  vi.clearAllMocks()
})
test('嵌套暂停只恢复一次，丢弃已经取消的请求并合并重复请求', async () => {
  vi.mocked(invoke).mockResolvedValue(new Uint8Array([5, 3, 2, 6]).buffer)
  const release = deferAnalysis(),
    resume = deferAnalysis()
  const stale = new AbortController()
  const dropped = request(0, stale.signal)
  stale.abort()
  const a = request(1),
    b = request(1)
  release()
  release()
  expect(invoke).not.toHaveBeenCalled()
  resume()
  await expect(dropped).rejects.toMatchObject({ name: 'AbortError' })
  const [left, right] = await Promise.all([a, b])
  expect(left).toBe(right)
  expect([...left.at(-1)!]).toEqual([5, 6])
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith('analyze_media', {
    path: 'original.wav',
    key: 'audio',
    part: 1,
    wave: true,
  })
})
test('运行中的分析可以完成，释放后才会开始后续工作', async () => {
  let resolve!: (value: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>((done) => {
    resolve = done
  })
  vi.mocked(invoke).mockReturnValueOnce(pending).mockResolvedValue(new ArrayBuffer(2))
  const first = request(2)
  const resume = deferAnalysis()
  const next = request(3)
  resolve(new ArrayBuffer(2))
  await first
  expect(invoke).toHaveBeenCalledTimes(1)
  resume()
  await next
  expect(invoke).toHaveBeenCalledTimes(2)
})
test('播放期间保留一个空闲分析槽，导出暂停优先，结束后恢复两路', async () => {
  const finish = limitAnalysis(),
    resume = deferAnalysis()
  let resolve!: (value: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>((r) => {
    resolve = r
  })
  vi.mocked(invoke).mockReturnValueOnce(pending).mockResolvedValue(new ArrayBuffer(2))
  const a = request(5),
    b = request(6)
  expect(invoke).not.toHaveBeenCalled()
  resume()
  expect(invoke).toHaveBeenCalledTimes(1)
  finish()
  finish()
  expect(invoke).toHaveBeenCalledTimes(2)
  resolve(new ArrayBuffer(2))
  await Promise.all([a, b])
})
