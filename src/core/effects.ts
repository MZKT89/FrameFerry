import { z } from 'zod'
import type { Clip } from './project'

const pct = z.number().min(0).max(100)
const signed = z.number().min(-100).max(100)
const base = {
  id: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_-]+$/),
  enabled: z.boolean(),
}
export const effectSchema = z.discriminatedUnion('kind', [
  z.object({
    ...base,
    kind: z.literal('color'),
    exposure: z.number().min(-3).max(3),
    contrast: signed,
    saturation: signed,
    temperature: signed,
    tint: signed,
    highlights: signed,
    shadows: signed,
  }),
  z.object({
    ...base,
    kind: z.literal('mask'),
    shape: z.enum(['rect', 'ellipse']),
    inverted: z.boolean(),
    x: z.number().min(-50).max(150),
    y: z.number().min(-50).max(150),
    width: z.number().min(1).max(200),
    height: z.number().min(1).max(200),
    angle: z.number().min(-360).max(360),
    feather: pct,
  }),
  z.object({
    ...base,
    kind: z.literal('key'),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    threshold: pct,
    softness: pct,
    spill: pct,
  }),
  z.object({ ...base, kind: z.literal('blur'), radius: z.number().min(0).max(64) }),
  z.object({ ...base, kind: z.literal('vignette'), amount: pct, radius: pct, softness: pct }),
])
export type Effect = z.infer<typeof effectSchema>
export type EffectKind = Effect['kind']
export type OfKind<K extends EffectKind> = Extract<Effect, { kind: K }>
export type ColorParameter = Exclude<keyof OfKind<'color'>, 'id' | 'enabled' | 'kind'>
export const colorLabels: Record<ColorParameter, string> = {
  exposure: '曝光',
  contrast: '对比度',
  saturation: '饱和度',
  temperature: '色温',
  tint: '色调',
  highlights: '高光',
  shadows: '阴影',
}
export type Preset = { name: string; values: Partial<Record<ColorParameter, number>> }
export const grades: Preset[] = [
  { name: '清晨', values: { temperature: 12, tint: 3, shadows: 20, highlights: -18, saturation: 8 } },
  { name: '冷调', values: { temperature: -22, tint: -5, contrast: 15, shadows: -6, saturation: -12 } },
  { name: '黑白', values: { saturation: -100, contrast: 14, highlights: -12 } },
]
export const effectsSchema = z.array(effectSchema).max(16)
export const effectNames: Record<EffectKind, string> = {
  color: '基础调色',
  mask: '蒙版',
  key: '色度抠像',
  blur: '高斯模糊',
  vignette: '暗角',
}
export function effectName(v: Effect) {
  return v.kind === 'mask' ? (v.shape === 'rect' ? '矩形蒙版' : '椭圆蒙版') : effectNames[v.kind]
}
export function createEffect<K extends EffectKind>(kind: K, key: string = crypto.randomUUID()): OfKind<K> {
  const defaults = {
    color: { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, highlights: 0, shadows: 0 },
    mask: { shape: 'ellipse', inverted: false, x: 50, y: 50, width: 70, height: 70, angle: 0, feather: 12 },
    key: { color: '#00ff00', threshold: 22, softness: 10, spill: 32 },
    blur: { radius: 12 },
    vignette: { amount: 60, radius: 42, softness: 65 },
  } as const
  return { id: key, enabled: true, kind, ...defaults[kind] } as unknown as OfKind<K>
}
export function addEffect(c: Clip, effect: Effect) {
  if ((c.effects?.length ?? 0) >= 16) throw Error('每个片段最多可添加 16 个效果')
  if (c.effects?.some((v) => v.id === effect.id)) throw Error('效果编号重复')
  ;(c.effects ??= []).push(effectSchema.parse(effect))
}
export function reorderEffect(c: Clip, key: string, delta: -1 | 1) {
  const list = c.effects
  if (!list) return
  const i = list.findIndex((v) => v.id === key)
  if (i < 0 || !list[i + delta]) return
  const [item] = list.splice(i, 1)
  list.splice(i + delta, 0, item)
}
export function removeEffect(c: Clip, key: string) {
  const list = c.effects,
    i = list?.findIndex((v) => v.id === key) ?? -1
  if (list && i >= 0) list.splice(i, 1)
}
export function activeEffects(c?: Clip) {
  if (!c?.effects?.length || c.bypass) return []
  return c.effects.filter((v) => {
    if (!v.enabled) return false
    if (v.kind === 'color') return Object.keys(colorLabels).some((k) => v[k as ColorParameter] !== 0)
    if ((v.kind === 'blur' && v.radius === 0) || (v.kind === 'vignette' && v.amount === 0)) return false
    return true
  })
}
