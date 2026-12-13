import { describe, it, expect } from 'vitest'
import { T, frame, rates, sampleStep, code, parseCode, mark, halfOpen, nearest } from '../src/core/time'
import { newProject, writeProject, readProject } from '../src/core/project'

describe('240000 tick 工程', () => {
  for (const fps of rates)
    it(fps + ' fps 帧号、时码、采样对齐', () => {
      const step = frame(fps)
      expect(step * fps).toBe(T)
      expect(step % sampleStep).toBe(0)
      for (let n = 0; n < 1234567; n += 1537) {
        const t = n * step
        expect(parseCode(code(t, fps), fps)).toBe(t)
        expect(parseCode(String(n), fps)).toBe(t)
        expect(nearest(t + 123, step)).toBe(t)
      }
      expect(parseCode('00:00:00:99', fps)).toBeUndefined()
    })
  it('O 包含当前帧，切点归右片', () => {
    const f = frame(30)
    const a = mark(mark({ start: 0, end: 6 * T }, 'i', 30 * f, 6 * T, f), 'o', 119 * f, 6 * T, f)
    expect(a).toEqual({ start: T, end: 4 * T })
    expect(halfOpen(0, 3 * T, 89 * f)).toBe(true)
    expect(halfOpen(0, 3 * T, 90 * f)).toBe(false)
    expect(halfOpen(3 * T, 3 * T, 90 * f)).toBe(true)
  })
  it('JSON 无损往返、版本与标识拒绝', () => {
    const p = newProject()
    expect(readProject(writeProject(p))).toEqual(p)
    expect(() => readProject({ ...p, schemaVersion: 2 })).toThrow('较新版本')
    expect(() => readProject({ ...p, tracks: [...p.tracks, p.tracks[0]] })).toThrow('重复')
  })
})
