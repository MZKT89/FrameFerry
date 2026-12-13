import { z } from 'zod'
import { clamp, T, type Tick } from './time'
import type { Clip } from './project'

export const props = ['x', 'y', 'scale', 'rotation', 'opacity', 'gain'] as const
export type Param = (typeof props)[number]
export const easeNames = {
  linear: '线性',
  hold: '保持',
  in: '缓入',
  out: '缓出',
  smooth: '缓入缓出',
} as const
export type Easing = keyof typeof easeNames
export const property: Record<
  Param,
  { name: string; unit: string; min: number; max: number; base: number; step: number }
> = {
  x: { name: '位置 X', unit: 'px', min: -48000, max: 48000, base: 0, step: 1 },
  y: { name: '位置 Y', unit: 'px', min: -48000, max: 48000, base: 0, step: 1 },
  scale: { name: '缩放', unit: '%', min: 1, max: 2000, base: 100, step: 0.5 },
  rotation: { name: '旋转', unit: '°', min: -36000, max: 36000, base: 0, step: 0.5 },
  opacity: { name: '不透明度', unit: '%', min: 0, max: 100, base: 100, step: 0.5 },
  gain: { name: '音量', unit: 'dB', min: -60, max: 18, base: 0, step: 0.2 },
}
const keySchema = z.object({
  at: z
    .number()
    .int()
    .min(-T * 360000)
    .max(T * 360000),
  value: z.number().min(-48000).max(48000),
  ease: z.enum(['linear', 'hold', 'in', 'out', 'smooth']).default('linear'),
})
export type Key = z.infer<typeof keySchema>
export const curvesSchema = z.partialRecord(z.enum(props), z.array(keySchema).max(10000))
export const valuesSchema = z.partialRecord(z.enum(props), z.number())
export type Values = z.infer<typeof valuesSchema>
export const spatialSchema = z.object({
  fit: z.enum(['fit', 'fill']),
  flipX: z.boolean(),
  flipY: z.boolean(),
  anchorX: z.number().min(0).max(100),
  anchorY: z.number().min(0).max(100),
  left: z.number().min(0).max(99),
  right: z.number().min(0).max(99),
  top: z.number().min(0).max(99),
  bottom: z.number().min(0).max(99),
})
export type Spatial = z.infer<typeof spatialSchema>
export const neutral: Spatial = {
  fit: 'fit',
  flipX: false,
  flipY: false,
  anchorX: 50,
  anchorY: 50,
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
}
export function checkAnimation(c: Clip) {
  const area = c.spatial
  if (area && (area.left + area.right > 99 || area.top + area.bottom > 99))
    throw Error('裁剪至少需要保留 1% 的画面')
  if (!c.values && !c.keys) return
  for (const prop of props) {
    const { min, max } = property[prop]
    const valid = (v: number) => Number.isFinite(v) && v >= min && v <= max
    if (c.values?.[prop] != null && !valid(c.values[prop])) throw Error(property[prop].name + ' 超出范围')
    const list = c.keys?.[prop] ?? []
    for (const [i, k] of list.entries()) {
      if (!Number.isSafeInteger(k.at) || (i > 0 && k.at <= list[i - 1].at) || !valid(k.value))
        throw Error('关键帧位置重复、乱序或值超出范围')
    }
  }
}
export function easing(ease: Easing, t: number) {
  switch (ease) {
    case 'hold':
      return t >= 1 ? 1 : 0
    case 'in':
      return t * t
    case 'out':
      return 1 - (1 - t) * (1 - t)
    case 'smooth':
      return t * t * (3 - 2 * t)
    default:
      return t
  }
}
export function evaluateCurve(keys: Key[], t: Tick) {
  if (t <= keys[0].at) return keys[0].value
  if (t >= keys[keys.length - 1].at) return keys[keys.length - 1].value
  let lo = 0,
    hi = keys.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (keys[mid].at > t) hi = mid
    else lo = mid
  }
  const a = keys[lo],
    b = keys[hi]
  return a.value + (b.value - a.value) * easing(a.ease, (t - a.at) / (b.at - a.at))
}
export function valueAt(clip: Clip | undefined, prop: Param, local: Tick) {
  const keys = clip?.keys?.[prop]
  if (keys?.length) return evaluateCurve(keys, local)
  return clip?.values?.[prop] ?? property[prop].base
}
export const gainFactor = (db: number) => (db <= -60 ? 0 : Math.pow(10, db / 20))
export function gainAt(clip: Clip, local: Tick) {
  const fadeIn = clip.fadeIn ? clamp((local + (clip.fadeInOffset ?? 0)) / clip.fadeIn, 0, 1) : 1
  const fadeOut = clip.fadeOut
    ? clamp((clip.duration - local + (clip.fadeOutOffset ?? 0)) / clip.fadeOut, 0, 1)
    : 1
  return gainFactor(valueAt(clip, 'gain', local)) * fadeIn * fadeOut
}
export const boundValue = (p: Param, v: number) => clamp(v, property[p].min, property[p].max)
export function setKey(clip: Clip, p: Param, at: Tick, value: number, ease?: Easing) {
  const set = (clip.keys ??= {})
  const list = (set[p] ??= [])
  const t = clamp(Math.round(at), 0, clip.duration)
  const existing = list.find((k) => k.at === t)
  const n = boundValue(p, value)
  if (existing) {
    existing.value = n
    if (ease) existing.ease = ease
  } else {
    list.push({ at: t, value: n, ease: ease ?? list.findLast((k) => k.at < t)?.ease ?? 'linear' })
    list.sort((a, b) => a.at - b.at)
  }
}
export function setValue(c: Clip, p: Param, t: Tick, v: number) {
  if (c.keys?.[p]?.length) setKey(c, p, t, v)
  else (c.values ??= {})[p] = boundValue(p, v)
}
export function removeKey(c: Clip, p: Param, at: Tick) {
  const list = c.keys?.[p]
  if (!list) return
  const index = list.findIndex((k) => k.at === at)
  if (index < 0) return
  if (list.length === 1) {
    ;(c.values ??= {})[p] = list[0].value
    delete c.keys![p]
  } else list.splice(index, 1)
}
export function moveKey(c: Clip, p: Param, at: Tick, to: Tick) {
  const list = c.keys?.[p]
  const existing = list?.find((k) => k.at === at)
  if (!list || !existing) return
  const t = clamp(Math.round(to), 0, c.duration)
  if (list.some((k) => k.at !== at && k.at === t)) throw Error('该时间已有关键帧')
  existing.at = t
  list.sort((a, b) => a.at - b.at)
}
export function setSpatial(c: Clip, values: Partial<Spatial>) {
  c.spatial = { ...neutral, ...c.spatial, ...values }
}
export function resetProperty(c: Clip, p: Param) {
  if (c.keys) delete c.keys[p]
  if (c.values) delete c.values[p]
}
export function resetTransform(c: Clip) {
  delete c.spatial
  for (const p of props) if (p !== 'gain') resetProperty(c, p)
}
export function hasTransform(c: Clip) {
  return (
    (c.spatial &&
      Object.keys(neutral).some((k) => c.spatial![k as keyof Spatial] !== neutral[k as keyof Spatial])) ||
    props.some(
      (p) =>
        p !== 'gain' && (c.keys?.[p]?.length || (c.values?.[p] != null && c.values[p] !== property[p].base)),
    )
  )
}
/** Preserve the original segment on each side of a cut, including its curve
 * outside the visible range. This keeps even non-linear easing exactly intact. */
export function shiftedKeys(c: Clip, delta: Tick) {
  if (!c.keys) return
  const keys: NonNullable<Clip['keys']> = {}
  for (const prop of props) {
    const list = c.keys[prop]
    if (list) keys[prop] = list.map((k) => ({ ...k, at: k.at - delta }))
  }
  return keys
}
export function visibleKeys(c: Clip, p: Param) {
  return c.keys?.[p]?.filter((k) => k.at >= 0 && k.at <= c.duration) ?? []
}

export type Fade = 'fadeIn' | 'fadeOut'
export function setFade(c: Clip, side: Fade, t: Tick) {
  const v = clamp(Math.round(t), 0, c.duration)
  if (v) c[side] = v
  else delete c[side]
  if (side === 'fadeIn') delete c.fadeInOffset
  else delete c.fadeOutOffset
}
export function splitFades(c: Clip, tail: Clip, dt: Tick) {
  if (c.fadeIn) {
    const offset = dt + (c.fadeInOffset ?? 0)
    if (offset >= c.fadeIn) setFade(tail, 'fadeIn', 0)
    else tail.fadeInOffset = offset
  }
  if (c.fadeOut) {
    const offset = tail.duration + (c.fadeOutOffset ?? 0)
    if (offset >= c.fadeOut) setFade(c, 'fadeOut', 0)
    else c.fadeOutOffset = offset
  }
}
export function mixFor(c: Clip, offset: Tick) {
  if (!c.fadeIn && !c.fadeOut && !c.keys?.gain?.length && !c.values?.gain) return
  return {
    gain: c.values?.gain ?? 0,
    keys: c.keys?.gain ?? [],
    length: c.duration,
    offset,
    fadeIn: c.fadeIn ?? 0,
    fadeOut: c.fadeOut ?? 0,
    fadeInOffset: c.fadeInOffset ?? 0,
    fadeOutOffset: c.fadeOutOffset ?? 0,
  }
}
export type Mix = NonNullable<ReturnType<typeof mixFor>>
