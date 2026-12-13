import { it, expect } from 'vitest'
import { overlapAdd } from '../src/playback/stretch'
for (const rate of [0.25, 0.5, 1.75, 2, 4])
  it('浏览器 ' + rate + ' 倍速保音调，立体声相位保持', () => {
    const count = 48000
    const input = Float32Array.from({ length: Math.round(count * rate) }, (_, i) =>
      Math.sin((2 * Math.PI * i * 330) / 48000),
    )
    const l = new Float32Array(count),
      r = new Float32Array(count)
    overlapAdd([input, input.map((v) => -0.5 * v)], [l, r], rate)
    let peak = 0,
      crossings = 0
    for (let n = 1; n < count; n++) {
      peak = Math.max(peak, Math.abs(l[n] + r[n] * 2))
      if (l[n - 1] < 0 && l[n] >= 0) crossings++
    }
    expect(peak).toBeLessThan(0.0001)
    expect(Math.abs(crossings - 330)).toBeLessThan(5)
  })
