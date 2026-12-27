import { it, expect } from 'vitest'
import { clipWindow } from '../src/core/clip-window'
import type { Clip } from '../src/core/project'
import { T } from '../src/core/time'
const clips = Array.from({ length: 1000 }, (_, n) => ({ start: n * T * 2, duration: T }) as Clip)
it('横向窗口在空隙、切点和最小像素宽度下与完整扫描相同', () => {
  for (const zoom of [0.25, 1, 84, 1200])
    for (const offset of [-10, 0, 1, 2, 84, 91, 168, 301, 50001, 2500000]) {
      const visible = clips.filter(
        (c) => (c.start / T) * zoom + Math.max(zoom, 2) >= offset && (c.start / T) * zoom <= offset + 4,
      )
      expect(clipWindow(clips, zoom, offset, offset + 4)).toEqual(visible)
    }
})
it('在视口外保留两端转场相邻片段', () => {
  expect(clipWindow(clips, 100, 200, 299, 1)).toEqual(clips.slice(0, 3))
  expect(clipWindow([], 100, 0, 100, 1)).toEqual([])
})
