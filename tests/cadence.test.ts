import { test, expect } from 'vitest'
import { matchesCadence } from '../src/playback/avc'

test('固定速率与 30000/1001 的实际显示时刻严格对齐时允许原片压缩分块', () => {
  expect(matchesCadence([{ tick: 0 }, { tick: 8000 }, { tick: 16000 }], 30)).toBe(true)
  expect(matchesCadence([{ tick: 0 }, { tick: 8008 }, { tick: 16016 }], 30000 / 1001)).toBe(true)
  expect(matchesCadence([{ tick: 0 }, { tick: 10010 }, { tick: 20020 }], 24000 / 1001)).toBe(true)
})
test('开头偏移、重复、缺帧、变帧率和无效时间回退到 FFmpeg', () => {
  for (const ticks of [[1, 8001, 16001], [0, 0, 8000], [0, 16000], [0, 8000, 16001], [0, NaN], []]) {
    expect(
      matchesCadence(
        ticks.map((tick) => ({ tick })),
        30,
      ),
    ).toBe(false)
  }
  for (const fps of [-1, 0, Infinity, NaN, 481]) expect(matchesCadence([{ tick: 0 }], fps)).toBe(false)
})
