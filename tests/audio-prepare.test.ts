import { expect, afterEach, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { Sound } from '../src/playback/audio'
import { newClip, newProject, type Asset } from '../src/core/project'
import { T } from '../src/core/time'

vi.mock('../src/adapters/media', () => ({
  desktop: true,
  resources: new Map(['a', 'b', 'c'].map((id) => [id, { url: id }])),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const flush = () => new Promise<void>((ok) => setTimeout(ok, 0))
const media = (id: string) =>
  ({
    id,
    kind: 'video',
    uri: id,
    name: id,
    channels: 2,
    modified: 12,
    fingerprint: id,
    duration: 12 * T,
  }) as Asset
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
it('只读即将播放的两路，不创建音频上下文。重连、修改时间和重置会重新核对', async () => {
  vi.stubGlobal(
    'AudioBuffer',
    class {
      getChannelData() {
        return new Float32Array(1)
      }
    },
  )
  const start = vi.fn()
  vi.stubGlobal('AudioContext', start)
  const p = newProject(),
    sound = new Sound()
  for (const [i, id] of ['a', 'b', 'c'].entries()) {
    const a = media(id)
    p.assets.push(a)
    p.tracks[i + 2].clips.push(newClip(a, 0, 30))
  }
  vi.mocked(invoke).mockResolvedValue(new ArrayBuffer(8))
  sound.prepare(p, T)
  sound.prepare(p, T)
  expect(invoke).toHaveBeenCalledTimes(2)
  await flush()
  sound.prepare(p, T)
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenCalledWith('audio_window', {
    request: expect.objectContaining({ sourceIn: T, duration: 4 * T, path: 'a' }),
  })
  await flush()
  p.assets[0].uri = 'replacement'
  p.assets[1].modified++
  sound.prepare(p, T)
  expect(invoke).toHaveBeenCalledTimes(4)
  await flush()
  sound.reset()
  p.tracks[2].mute = true
  sound.prepare(p, T)
  expect(invoke).toHaveBeenCalledTimes(6)
  expect(invoke).toHaveBeenLastCalledWith('audio_window', { request: expect.objectContaining({ path: 'c' }) })
  expect(start).not.toHaveBeenCalled()
})
it('读取失败不留下错误缓存，离线素材不发起请求', async () => {
  const sound = new Sound(),
    p = newProject(),
    a = media('a')
  vi.mocked(invoke).mockRejectedValue(new Error('取消'))
  sound.prepare(p, 0, a)
  await flush()
  sound.prepare(p, 0, a)
  await flush()
  sound.prepare(p, 0, media('unlinked'))
  expect(invoke).toHaveBeenCalledTimes(2)
})
it('加载有声素材仅配置一个挂起的时钟，不连接设备输出或主动播放', async () => {
  const suspend = vi.fn(async () => {}),
    connect = vi.fn(),
    resume = vi.fn()
  const create = vi.fn(function () {
    return { suspend, connect, resume }
  })
  vi.stubGlobal('AudioContext', create)
  const sound = new Sound()
  sound.prepareClock()
  sound.prepareClock()
  await flush()
  expect(create).toHaveBeenCalledTimes(1)
  expect(create).toHaveBeenCalledWith({ sampleRate: 48000, latencyHint: 'interactive' })
  expect(suspend).toHaveBeenCalledTimes(1)
  expect(connect).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
})
it('音频输出不可用时仍能导入，播放时再试', async () => {
  const fail = vi.fn(function () {
    throw Error('设备不可用')
  })
  vi.stubGlobal('AudioContext', fail)
  const sound = new Sound()
  expect(() => sound.prepareClock()).not.toThrow()
  expect(() => sound.prepareClock()).not.toThrow()
  expect(fail).toHaveBeenCalledTimes(1)
  await expect(sound.start(newProject(), 0)).rejects.toThrow('设备不可用')
  expect(fail).toHaveBeenCalledTimes(2)
})
