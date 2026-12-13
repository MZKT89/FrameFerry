/** Project times are safe integer ticks. Rounding happens only on a boundary. */
export const T = 240_000
export const sampleRate = 48_000
export const sampleStep = T / sampleRate
export type Tick = number
export const rates = [24, 25, 30, 60] as const
export type FPS = (typeof rates)[number]
export type Ratio = [number, number]
export const frame = (fps: FPS) => T / fps
export const seconds = (ticks: Tick) => ticks / T
export const ticks = (s: number) => Math.round(s * T)
export const nearest = (t: Tick, step: number) => Math.sign(t) * Math.round(Math.abs(t) / step) * step || 0
export const down = (t: Tick, step: number) => Math.floor(t / step) * step
export const up = (t: Tick, step: number) => Math.ceil(t / step) * step
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))
export const last = (duration: Tick, step: number) => Math.max(0, up(duration, step) - step)
export const pad = (v: number, len = 2) => String(v).padStart(len, '0')
export function code(t: Tick, fps: FPS, compact = false): string {
  const n = Math.max(0, Math.floor(t / frame(fps)))
  const s = Math.floor(n / fps)
  return (
    (compact && s < 3600 ? '' : pad(Math.floor(s / 3600)) + ':') +
    pad(Math.floor(s / 60) % 60) +
    ':' +
    pad(s % 60) +
    ':' +
    pad(n % fps)
  )
}
export function parseCode(value: string, fps: FPS): Tick | undefined {
  const fields = value.trim().replaceAll('：', ':').split(':').reverse()
  if (fields.length > 4 || fields.some((v) => !/^\d+$/.test(v))) return
  const [f, s = 0, m = 0, h = 0] = fields.map(Number)
  if (fields.length === 1) return f < 100 * 3600 * fps ? f * frame(fps) : undefined
  if (f >= fps || s >= 60 || m >= 60 || h >= 100) return
  return (h * 3600 + m * 60 + s) * T + f * frame(fps)
}
export const halfOpen = (start: Tick, duration: Tick, t: Tick) => start <= t && t < start + duration
export function scaleTime(t: Tick, [n, d]: Ratio): Tick {
  if (Number.isSafeInteger(t * n)) return Math.round((t * n) / d)
  return Number((BigInt(t) * BigInt(n) * 2n + BigInt(d)) / (2n * BigInt(d)))
}
export function parseRate(n: number): Ratio {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  const num = Math.round(n * 1000),
    g = gcd(num, 1000)
  return [num / g, 1000 / g]
}
export interface Range {
  start: Tick
  end: Tick
}
export function mark(range: Range, side: 'i' | 'o', at: Tick, duration: Tick, step: Tick): Range {
  const t = clamp(nearest(at, step), 0, last(duration, step))
  const limit = up(duration, step)
  if (side === 'i') return { start: t, end: range.end > t ? range.end : limit }
  return { start: range.start <= t ? range.start : 0, end: Math.min(t + step, limit) }
}
