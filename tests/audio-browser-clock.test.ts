import { afterEach, expect, it, vi } from 'vitest'
import { Sound } from '../src/playback/audio'

vi.mock('../src/adapters/media', () => ({ desktop: false, resources: new Map() }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('浏览器首次用户操作后才为有声素材准备时钟，准备期间不播放声音', async () => {
  const suspend = vi.fn(async () => {})
  const connect = vi.fn(),
    resume = vi.fn(),
    createBufferSource = vi.fn()
  const create = vi.fn(function () {
    return { suspend, connect, resume, createBufferSource }
  })
  vi.stubGlobal('AudioContext', create)
  const activation = { hasBeenActive: false }
  vi.stubGlobal('navigator', { userActivation: activation })
  const sound = new Sound()
  sound.prepareClock()
  expect(create).not.toHaveBeenCalled()
  activation.hasBeenActive = true
  sound.prepareClock()
  sound.prepareClock()
  await Promise.resolve()
  expect(create).toHaveBeenCalledTimes(1)
  expect(suspend).toHaveBeenCalledTimes(1)
  expect(connect).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
  expect(createBufferSource).not.toHaveBeenCalled()
})

it('浏览器没有用户激活信息时继续在实际播放操作中申请音频时钟', () => {
  const create = vi.fn()
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('AudioContext', create)
  new Sound().prepareClock()
  expect(create).not.toHaveBeenCalled()
})
