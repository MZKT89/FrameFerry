import { describe, expect, it } from 'vitest'
import { PreviewResolution } from '../src/playback/quality'
import { T } from '../src/core/time'

describe('automatic monitor quality', () => {
  function setup(fps = 30, edge = 1080) {
    const level = new PreviewResolution()
    let time = 11 * T
    const step = T / fps
    level.start(edge, time)
    return {
      level,
      second: (missed = 0, late = 0) => {
        time += missed * step
        for (let i = missed; i < fps; i++) level.record((time += step), step, i - missed < late ? step : 0)
        return level.edge
      },
    }
  }
  it('keeps a single slow frame sharp and stabilizes before upgrading', () => {
    const { second } = setup()
    expect(second(1)).toBe(1080)
    expect(second(0, 2)).toBe(720)
    expect(second(2)).toBe(540)
    expect(second(4)).toBe(360)
    expect(second(9)).toBe(360)
    for (let i = 0; i < 5; i++) expect(second()).toBe(360)
    expect(second(1)).toBe(360)
    for (let i = 0; i < 5; i++) expect(second()).toBe(360)
    expect(second()).toBe(540)
  })
  it('respects small sources and resets on each play', () => {
    const { level, second } = setup(24, 630)
    expect(second()).toBe(630)
    expect(second(3)).toBe(540)
    expect(second(7)).toBe(360)
    level.start(2160, 0)
    expect(level.edge).toBe(1080)
    level.start(240, T)
    level.record(3 * T, T / 25, T)
    expect(level.edge).toBe(240)
  })
  it('scales with frame rate and ignores replayed times', () => {
    const { level, second } = setup(60)
    level.record(T, T / 60, T)
    expect(second(2)).toBe(1080)
    expect(second(3)).toBe(720)
  })
})
