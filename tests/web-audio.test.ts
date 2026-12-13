import { afterEach, expect, test, vi } from 'vitest'
import { webAudio, releaseAudio } from '../src/adapters/webAudio'

// Exercise lifetime and promise ordering. Actual Web Audio decoding is
// measured independently in the browser against the generated sound files.
function spyOnDecode() {
  const decode = vi.fn(async () => ({ length: 100, numberOfChannels: 2 }))
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = decode
    },
  )
  return decode
}

afterEach(() => vi.unstubAllGlobals())

test('playback and analysis coalesce reads, and a released file will be read again', async () => {
  const decode = spyOnDecode()
  const file = new Blob([new Uint8Array(8)])
  const first = webAudio(file)
  expect(webAudio(file)).toBe(first)
  const decoded = await first
  expect(await webAudio(file)).toBe(decoded)
  expect(decode).toHaveBeenCalledTimes(1)
  releaseAudio(file)
  expect(await webAudio(file)).not.toBe(decoded)
  expect(decode).toHaveBeenCalledTimes(2)
  releaseAudio(file)
})

test('discarded in-flight reads and prior errors never replace the current buffer', async () => {
  const decode = spyOnDecode()
  decode.mockRejectedValueOnce(Error('decode'))
  const file = new Blob()
  await expect(webAudio(file)).rejects.toThrow('decode')
  const stale = webAudio(file)
  releaseAudio(file)
  const fresh = webAudio(file)
  expect(await stale).not.toBe(await fresh)
  expect(await webAudio(file)).toBe(await fresh)
  expect(decode).toHaveBeenCalledTimes(3)
  releaseAudio(file)
})
