import { describe, expect, it } from 'vitest'
import type { Layer } from '../src/render/evaluate'
import { jumpCut, playbackStreams } from '../src/playback/streams'

const layer = (id: string, fingerprint: string, sourceTime = 0) =>
  ({ id, asset: { kind: 'video', fingerprint }, sourceTime }) as Layer

describe('预览解码流', () => {
  it('连续剪切使用相同游标并且保持剪辑和取样时间独立', () => {
    const left = layer('left', 'movie', 9200),
      right = layer('right', 'movie', 17200)
    const a = playbackStreams([left])[0],
      b = playbackStreams([right])[0]
    expect(a.id).toBe(b.id)
    expect([left.id, right.id]).toEqual(['left', 'right'])
    expect([a.sourceTime, b.sourceTime]).toEqual([9200, 17200])
  })
  it('同素材多层与叠化可并行，插入其他媒体不会清空原片预读', () => {
    const a = layer('a', 'one'),
      b = layer('b', 'one'),
      other = layer('c', 'two')
    const [left, middle, right] = playbackStreams([a, other, b])
    expect(new Set([left.id, middle.id, right.id]).size).toBe(3)
    expect(playbackStreams([a, b]).map((l) => l.id)).toEqual([left.id, right.id])
    expect(playbackStreams([{ ...a, asset: other.asset }])[0].id).not.toEqual(left.id)
  })
  it('文字和静帧继续用原图层标识', () => {
    const layers = [
      { id: 'title', asset: { kind: 'text' } },
      { id: 'image', asset: { kind: 'image' } },
    ] as Layer[]
    expect(playbackStreams(layers)).toEqual(layers)
  })
})

it('只提前准备同素材的硬跳切，连续窗口、换源、变速和叠化不预热', () => {
  const a = layer('video-a', 'one', 900)
  const b = { ...a, sourceTime: 1230 }
  a.rate = b.rate = 1
  a.clip = { id: 'a', start: 0, duration: 600 } as Layer['clip']
  b.clip = { id: 'b', start: 600, duration: 600 } as Layer['clip']
  expect(jumpCut([a], 600, 10, () => [b])).toBe(b)
  expect(jumpCut([a], 600, 10, () => [{ ...b, sourceTime: 20 }])?.sourceTime).toBe(20)
  for (const at of [590, 610])
    expect(
      jumpCut([a], at, 10, () => {
        throw Error('越过窗口')
      }),
    ).toBeUndefined()
  for (const other of [
    { ...b, sourceTime: 960 },
    { ...b, rate: -1 },
    { ...b, asset: { ...b.asset } },
    { ...b, transition: { kind: 'black' } },
  ]) {
    expect(jumpCut([a], 600, 10, () => [other as Layer])).toBeUndefined()
  }
})
