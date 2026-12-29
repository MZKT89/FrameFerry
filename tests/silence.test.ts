import { expect, test } from 'vitest'
import { type Asset, type Clip, newClip } from '../src/core/project'
import { T, frame, rates, up, down } from '../src/core/time'
import { sourceAt, spanOf } from '../src/core/source'
import {
  analysisRange,
  binTicks,
  channelLevel,
  defaults,
  findSilence,
  missingLevel,
  maxCandidates,
} from '../src/core/silence'
const asset = { id: 'a', kind: 'video', duration: 20 * T, channels: 2 } as Asset
const sample = (extra: Partial<Clip> = {}) => ({ ...newClip(asset, T, 30, 3 * T, 2 * T), ...extra })
const signal = (n = 200) => new Uint8Array(n).fill(205)
const instant = { ...defaults, keepStart: 0, keepEnd: 0, minimum: 50 }
const run = (levels: Uint8Array, params = defaults, c = sample()) =>
  findSilence(c, spanOf(c), levels, frame(30), params)

test('反相、单侧、轻声、采样缺口和数字静音分别处理', () => {
  const left = new Float32Array(480).fill(0.25)
  const right = left.map((x) => -x)
  const zero = new Float32Array(480)
  expect(channelLevel([left, right], 0, 480)).toBe(216)
  expect(channelLevel([zero, right], 0, 480)).toBe(216)
  expect(channelLevel([zero], 0, 480)).toBe(0)
  expect(channelLevel([left.map(() => 0.001)], 0, 480)).toBe(121)
  expect(channelLevel([left], 1, 480)).toBe(missingLevel)
  expect(channelLevel([], 0, 480)).toBe(missingLevel)
  expect(channelLevel([new Float32Array([NaN])], 0, 1)).toBe(missingLevel)
})
test('阈值、最短时长和两端留白独立生效，左右都只取完整帧', () => {
  const levels = signal().fill(164, 19, 59).fill(0, 89, 128).fill(165, 150, 200)
  expect(run(levels).ranges).toEqual([{ start: T + 9 * 8000, end: T + 14 * 8000 }])
  expect(run(levels, { ...defaults, threshold: -39 }).ranges).toHaveLength(0)
  expect(run(levels, { ...defaults, threshold: -37 }).ranges).toHaveLength(2)
  expect(run(levels, { ...defaults, keepStart: 50, keepEnd: 150 }).ranges).toEqual([
    { start: T + 8 * 8000, end: T + 13 * 8000 },
  ])
  expect(run(levels, { ...defaults, keepStart: 300 }).ranges).toHaveLength(0)
})
test('不跨越未知区间，不因全静音或过高阈值删掉整段', () => {
  const levels = signal().fill(0, 0, 150).fill(missingLevel, 60, 61)
  const result = run(levels, instant)
  expect(result.incomplete).toBe(true)
  expect(result.ranges).toEqual([
    { start: T, end: T + 18 * 8000 },
    { start: T + 19 * 8000, end: T + 45 * 8000 },
  ])
  expect(run(levels.fill(0))).toMatchObject({ ranges: [], allQuiet: true })
  expect(run(levels.fill(170), { ...defaults, threshold: -12 })).toMatchObject({ ranges: [], allQuiet: true })
  expect(run(signal())).toMatchObject({ ranges: [], allQuiet: false })
})
test('变速、倒放及源入点映射到正确的一侧，时长基于时间线', () => {
  const levels = signal().fill(0, 0, 80).fill(0, 120, 160)
  const c = sample({ speed: [2, 1], duration: T })
  expect(analysisRange(c, asset)).toEqual({ start: 3 * T, duration: 2 * T })
  expect(run(levels, defaults, c).ranges).toEqual([{ start: T + 3 * 8000, end: T + 9 * 8000 }])
  expect(run(levels, instant, { ...c, reverse: true }).ranges).toEqual([
    { start: T + 6 * 8000, end: T + 12 * 8000 },
    { start: T + 18 * 8000, end: 2 * T },
  ])
  expect(run(levels, defaults, sample({ speed: [1, 2], duration: 4 * T })).ranges).toHaveLength(2)
})
test('所有帧率和有余数的分段都只含原始静音采样', () => {
  for (const fps of rates)
    for (const reverse of [false, true])
      for (const phase of [-1, 0, 1]) {
        const c = sample({ speed: [4, 3], duration: 3 * T, phase, reverse })
        const step = frame(fps)
        const levels = signal(400).fill(0, 13, 109).fill(0, 212, 373)
        const { ranges } = findSilence(c, spanOf(c), levels, step, instant)
        expect(ranges.length).toBe(2)
        expect(ranges[0].end).toBeLessThan(ranges[1].start)
        for (const r of ranges) {
          expect(up(r.start, step)).toBe(r.start)
          expect(down(r.end, step)).toBe(r.end)
          for (let at = r.start; at < r.end; at += step) {
            for (const t of [at, at + step - 1]) {
              const p = sourceAt(c, t - c.start, asset.duration) - c.sourceIn
              expect(levels[Math.floor(p / binTicks)]).toBe(0)
            }
          }
        }
      }
})
test('不足整帧的尾段、定格、无音轨及非法参数不产生越界建议', () => {
  expect(analysisRange(sample({ sourceIn: 20 * T - 9 }), asset).duration).toBe(9)
  expect(() => analysisRange(sample({ freezeAt: 0 }), asset)).toThrow('定格')
  expect(() => analysisRange(sample(), { ...asset, channels: 0 })).toThrow('音轨')
  expect(() => run(signal(199))).toThrow('不完整')
  expect(() => run(signal(), { ...defaults, threshold: NaN })).toThrow('阈值')
  expect(() => run(signal(), { ...defaults, minimum: 0 })).toThrow('时长')
  expect(run(signal().fill(0, 199), instant).ranges).toHaveLength(0)
})
test('建议过多时提示调整参数，绝不截取前一批假装全部完成', () => {
  const levels = signal((maxCandidates + 1) * 20)
  for (let i = 0; i < levels.length; i += 20) levels.fill(0, i, i + 15)
  expect(run(levels, instant, sample({ duration: levels.length * binTicks }))).toMatchObject({
    tooMany: true,
    ranges: [],
  })
})
