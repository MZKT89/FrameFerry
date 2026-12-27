import { expect, it } from 'vitest'
import { videoBeat, CatchUp } from '../src/playback/clock'
import { T, frame, rates, seconds } from '../src/core/time'

it('提前量有界，音频启动前保留起点，阻塞后直接追随当前时钟', () => {
  for (const fps of rates) {
    const step = frame(fps)
    const start = 5 * T
    const beat = (elapsed: number, preview = true) => videoBeat(start, step, start + 4 * T, elapsed, preview)!
    expect(beat(-0.055).time).toBe(start)
    const limit = seconds(step) * 0.25
    expect(beat(seconds(step) - limit - 0.0001).time).toBe(start)
    expect(beat(seconds(step) - 0.003).time).toBe(start + step)
    expect(beat(seconds(step) - 0.003, false).time).toBe(start)
    expect(beat(2).time).toBe(start + 2 * T)
    expect(beat(2).wait).toBeGreaterThan(4)
    expect(beat(4)).toBeUndefined()
  }
})

it('最后一帧不提前结束，保留非整帧长度', () => {
  const step = frame(30)
  for (const length of [step, step + 1000, step * 2]) {
    const beat = videoBeat(0, step, length, seconds(length) - 0.001, true)!
    expect(beat.time).toBe(length > step ? step : 0)
    expect(beat.wait).toBe(4)
    expect(videoBeat(0, step, length, seconds(length), true)).toBeUndefined()
  }
})
it('唤醒已晚时保留仍在展示期内的当前帧，追上后恢复提前量', () => {
  const step = frame(30)
  expect(videoBeat(0, step, T, 0.064, true, 0)?.time).toBe(step)
  expect(videoBeat(0, step, T, 0.064, true, step)?.time).toBe(2 * step)
  expect(videoBeat(0, step, T, 0.067, true, 0)?.time).toBe(2 * step)
})
it('迟到一帧的结果直接淘汰，持续慢解码也不会永久跳过画面', () => {
  const step = frame(30),
    start = 5 * T
  const recovery = new CatchUp(start, step)
  expect(recovery.expired(start + step, 0.066)).toBe(false)
  expect(recovery.expired(start + 2 * step, 0.1)).toBe(true)
  expect(recovery.expired(start + 3 * step, 0.17)).toBe(false)
  expect(recovery.expired(start + 5 * step, 0.2)).toBe(true)
  expect(recovery.expired(start + 6 * step, 0.21)).toBe(false)
})
