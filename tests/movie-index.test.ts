import { expect, test } from 'vitest'
import { createFile, MP4BoxBuffer } from 'mp4box'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { movieIndex } from '../src/adapters/movieIndex'

const file = (name: string) => Uint8Array.from(readFileSync(name))
function read(data: Uint8Array) {
  return async (at: number, n: number) => data.slice(at, at + n).buffer
}
test('原片 A 和 B 的视频包、配置字节、音频描述均与完整容器解析一致', async () => {
  for (const name of ['A', 'B']) {
    const data = file('fixtures/' + name + '.mp4')
    const old = createFile(false)
    old.appendBuffer(MP4BoxBuffer.fromArrayBuffer(data.buffer.slice(0), 0))
    const { reader, movie, header } = await movieIndex(data.byteLength, read(data))
    const track = movie.videoTracks[0]
    const sample = (s: { offset: number; size: number; cts: number }) => [s.offset, s.size, s.cts]
    const original = old.getTrackSamplesInfo(track.id)
    const index = reader.getTrackSamplesInfo(track.id)
    expect(index.map(sample)).toEqual(original.map(sample))
    expect(index.length).toBe(180)
    expect(movie.audioTracks[0].audio).toEqual(old.getInfo().audioTracks[0].audio)
    const cfg = (s: typeof index, buf: ArrayBuffer) => {
      const box = (s[0].description as unknown as { avcC: { start: number; size: number } }).avcC
      return new Uint8Array(buf, box.start, box.size)
    }
    expect(cfg(index, header)).toEqual(cfg(original, data.buffer))
  }
})

test('PCM 采样表不展开，快启 MOV 的真实视频位置与 ffprobe 一致', async () => {
  mkdirSync('.build/test', { recursive: true })
  const dir = mkdtempSync('.build/test/pcm-index-')
  const path = dir + '/clip.mov'
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-nostdin',
    '-n',
    '-stream_loop',
    '2',
    '-i',
    'fixtures/A.mp4',
    '-c:v',
    'copy',
    '-c:a',
    'pcm_s16le',
    '-movflags',
    '+faststart',
    path,
  ])
  const data = file(path)
  const original = data.slice()
  let n = 0
  const { reader, movie } = await movieIndex(data.length, async (at, bytes) => {
    n += bytes
    return read(data)(at, bytes)
  })
  expect(n).toBeLessThan(data.length / 4)
  expect(Buffer.compare(data, original)).toBe(0)
  const video = movie.videoTracks[0]
  const audio = movie.tracks.find((t) => t.id !== video.id)!
  expect(reader.getTrackSamplesInfo(audio.id).length).toBe(0)
  expect(audio.timescale).toEqual(48000)
  const packets = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pos,size', '-of', 'json', path],
      { encoding: 'utf8' },
    ),
  ).packets
  expect(packets.length).toBe(540)
  expect(reader.getTrackSamplesInfo(video.id).map((s) => [s.offset, s.size])).toEqual(
    packets.map((p: { pos: string; size: string }) => [+p.pos, +p.size]),
  )
  unlinkSync(path)
  rmdirSync(dir)
})

test('无效或超限的外层索引拒绝读越界，不加载媒体负载', async () => {
  const bad = new ArrayBuffer(24)
  const view = new DataView(bad)
  view.setUint32(0, 1)
  view.setUint32(4, 0x6d6f6f76)
  view.setBigUint64(8, 0xffffffffffffffffn)
  await expect(movieIndex(24, async () => bad)).rejects.toThrow('索引')
  await expect(movieIndex(1000000, async () => bad)).rejects.toThrow('索引')
  const truncated = file('fixtures/A.mp4').slice(0, 128)
  await expect(movieIndex(128, read(truncated))).rejects.toThrow('索引')
})
