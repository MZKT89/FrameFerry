import { expect, test } from 'vitest'
import { audioHeader } from '../src/adapters/audioHeader'

test('WAV skips odd-sized chunks, rejects incomplete format blocks, and keeps the source rate', async () => {
  const bytes = new Uint8Array(46)
  const fields = new DataView(bytes.buffer)
  fields.setUint32(0, 0x52494646)
  fields.setUint32(4, 38, true)
  fields.setUint32(8, 0x57415645)
  fields.setUint32(12, 0x4a554e4b)
  fields.setUint32(16, 1, true)
  fields.setUint32(22, 0x666d7420)
  fields.setUint32(26, 16, true)
  fields.setUint16(30, 1, true)
  fields.setUint16(32, 2, true)
  fields.setUint32(34, 96000, true)
  const header = new Blob([bytes])
  expect(await audioHeader(header)).toEqual({ channels: 2, sampleRate: 96000, audioCodec: 'pcm' })
  expect(await audioHeader(header.slice(0, 45))).toBeUndefined()
  fields.setUint32(16, 0xffffffff, true)
  expect(await audioHeader(new Blob([bytes]))).toBeUndefined()
})

test('MP3 jumps over ID3v2 artwork and checks two consecutive frame headers', async () => {
  const tag = new Uint8Array(10 + 256 * 1024)
  tag.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 16, 0, 0])
  // Distracting sync pattern in the unparsed tag must never be used.
  tag.set([0xff, 0xfb, 0x94, 0], 32)
  tag.set([0xff, 0xfb, 0x94, 0], 416)
  const frame = new Uint8Array(417)
  frame.set([0xff, 0xfb, 0x90, 0xc0])
  expect(await audioHeader(new Blob([tag, frame, frame]))).toEqual({
    channels: 1,
    sampleRate: 44100,
    audioCodec: 'mp3',
  })
  expect(await audioHeader(new Blob([tag, frame]))).toBeUndefined()
  tag[6] = 128
  expect(await audioHeader(new Blob([tag, frame, frame]))).toBeUndefined()
})

test('MPEG-2 short frames, reserved rates and empty input', async () => {
  const frame = new Uint8Array(209)
  frame.set([0xff, 0xf3, 0x82, 0])
  expect(await audioHeader(new Blob([frame, frame]))).toEqual({
    sampleRate: 22050,
    channels: 2,
    audioCodec: 'mp3',
  })
  frame[2] = 0x8e
  expect(await audioHeader(new Blob([frame, frame]))).toBeUndefined()
  expect(await audioHeader(new Blob())).toBeUndefined()
})
