import { reconcileTransitions } from './transitions'
import { sourceEnd } from './source'
import { effectsSchema } from './effects'
import { textSchema } from './text'
import { curvesSchema, valuesSchema, spatialSchema, checkAnimation } from './animation'
import { z } from 'zod'
import { type FPS, type Tick, T, frame, up } from './time'

export const id = () => crypto.randomUUID()
const uid = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/)
const int = z.number().int()
const tick = int.min(0).max(100 * 3600 * T)
const dim = int.min(16).max(8192).multipleOf(2)
const fpsSchema = z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)])
const name = z.string().min(1).max(1024)
const path = z
  .string()
  .min(1)
  .max(16384)
  .refine((p) => !p.includes('\0') && !p.includes('://') && !p.startsWith('//'), '无效的素材路径')
export const assetSchema = z.object({
  id: uid,
  uri: path,
  name,
  kind: z.enum(['video', 'image', 'audio']),
  duration: tick.positive(),
  width: int.min(0).max(65536),
  height: int.min(0).max(65536),
  nominalFPS: z.number().min(0),
  timescale: int.min(0),
  codec: z.string(),
  channels: int.min(0).max(1024),
  sampleRate: int.min(0),
  bytes: int.positive(),
  modified: z.number(),
  fingerprint: z.string().min(1).max(256),
  rotation: z.number().default(0),
  timeBase: z.string().default(''),
  audioCodec: z.string().default(''),
  matrix: z.string().max(32).optional(),
  fullRange: z.boolean().optional(),
  vfr: z.boolean().default(false),
  hasAlpha: z.boolean().default(false),
})
export type Asset = z.infer<typeof assetSchema>
export type MediaInfo = Omit<Asset, 'id'> & { thumbnail?: string }
const ratio = z
  .tuple([int.positive().max(10000), int.positive().max(10000)])
  .refine(([n, d]) => n / d >= 0.25 && n / d <= 4)
export const clipSchema = z.object({
  id: uid,
  assetId: uid.optional(),
  start: tick,
  duration: tick.positive(),
  sourceIn: tick.default(0),
  speed: ratio.default([1, 1]),
  mute: z.boolean().default(false),
  sourceDuration: tick.positive().optional(),
  phase: int.min(-5000).max(5000).optional(),
  reverse: z.boolean().optional(),
  preservePitch: z.boolean().optional(),
  freezeAt: tick.optional(),
  muteBeforeReverse: z.boolean().optional(),
  linkId: uid.optional(),
  pairId: uid.optional(),
  values: valuesSchema.optional(),
  keys: curvesSchema.optional(),
  spatial: spatialSchema.optional(),
  outgoing: z
    .object({ kind: z.enum(['dissolve', 'black', 'push']), next: uid, duration: tick.positive() })
    .optional(),
  effects: effectsSchema.optional(),
  bypass: z.boolean().optional(),
  text: textSchema.optional(),
  fadeIn: tick.optional(),
  fadeOut: tick.optional(),
  fadeInOffset: tick.optional(),
  fadeOutOffset: tick.optional(),
})
export type Clip = z.infer<typeof clipSchema>
const trackSchema = z.object({
  id: uid,
  name,
  kind: z.enum(['video', 'audio', 'caption']),
  locked: z.boolean().default(false),
  hidden: z.boolean().default(false),
  mute: z.boolean().default(false),
  solo: z.boolean().default(false),
  clips: z.array(clipSchema).max(50000),
})
export type Track = z.infer<typeof trackSchema>
export type Kind = Track['kind']
const sequenceSchema = z.object({
  width: dim,
  height: dim,
  fps: z.tuple([fpsSchema, z.literal(1)]),
  sampleRate: z.literal(48000),
})
export type Sequence = z.infer<typeof sequenceSchema>
export const projectSchema = z.object({
  id: uid,
  name,
  schemaVersion: z.literal(1),
  timebase: z.literal(T),
  sequence: sequenceSchema,
  assets: z.array(assetSchema).max(50000),
  tracks: z.array(trackSchema).min(1).max(256),
})
export type Project = z.infer<typeof projectSchema>
export const sizes = [
  [1920, 1080],
  [1080, 1920],
  [1080, 1080],
  [1280, 720],
  [720, 1280],
  [720, 720],
  [640, 360],
] as const
export function aspect(w: number, h: number): string {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
  const g = gcd(w, h)
  return w / g + ':' + h / g
}
export const sequence = (width = 1920, height = 1080, fps: FPS = 30): Sequence => ({
  width,
  height,
  fps: [fps, 1],
  sampleRate: 48000,
})
export const newTrack = (kind: Kind, name: string): Track => ({
  id: id(),
  name,
  kind,
  locked: false,
  hidden: false,
  mute: false,
  solo: false,
  clips: [],
})
export function newProject(name = '未命名项目', settings = sequence()): Project {
  return {
    id: id(),
    name,
    schemaVersion: 1,
    timebase: T,
    sequence: settings,
    assets: [],
    tracks: [
      newTrack('caption', '字幕 1'),
      newTrack('video', '视频 2'),
      newTrack('video', '主视频'),
      newTrack('audio', '音频 1'),
      newTrack('audio', '音频 2'),
    ],
  }
}
export function newClip(a: Asset, start: Tick, fps: FPS, sourceIn = 0, duration?: Tick): Clip {
  const extent = duration ?? up(a.duration - sourceIn, frame(fps))
  const c: Clip = { id: id(), assetId: a.id, start, duration: extent, sourceIn, speed: [1, 1], mute: false }
  if (a.kind !== 'image' && extent > a.duration - sourceIn) c.sourceDuration = a.duration - sourceIn
  return c
}
export const endOf = (c: Clip) => c.start + c.duration
export const trackEnd = (t: Track) => (t.clips.length ? endOf(t.clips[t.clips.length - 1]) : 0)
export const lengthOf = (p: Project) => p.tracks.reduce((d, t) => Math.max(d, trackEnd(t)), 0)
export const mainTrack = (p: Project) => p.tracks.findLast((t) => t.kind === 'video')!
export const assetById = (p: Project, key?: string) => p.assets.find((a) => a.id === key)
export const trackById = (p: Project, key?: string) => p.tracks.find((t) => t.id === key)
export function findClip(p: Project, key?: string) {
  if (key)
    for (const track of p.tracks) {
      const index = track.clips.findIndex((c) => c.id === key)
      if (index >= 0) return { track, index, clip: track.clips[index] }
    }
}
export function checkProject(project: Project): void {
  const ids = new Set<string>()
  const assets = new Map(project.assets.map((a) => [a.id, a]))
  const add = (key: string) => {
    if (ids.has(key)) throw Error('工程包含重复的对象 ID')
    ids.add(key)
  }
  if (!mainTrack(project)) throw Error('工程缺少主视频轨')
  for (const a of project.assets) add(a.id)
  for (const track of project.tracks) {
    add(track.id)
    let end = 0
    for (const clip of track.clips) {
      add(clip.id)
      checkAnimation(clip)
      if (
        clip.effects?.length &&
        (track.kind !== 'video' ||
          clip.effects.length > 16 ||
          new Set(clip.effects.map((e) => e.id)).size !== clip.effects.length)
      )
        throw Error('画面效果无效或数量超限')
      if ((track.kind === 'caption') !== Boolean(clip.text) || (clip.text && clip.text.content.length > 4096))
        throw Error('请检查文字和字幕轨道')
      if (
        clip.start < end ||
        clip.duration <= 0 ||
        clip.sourceIn < 0 ||
        ![clip.start, clip.duration, clip.sourceIn].every(Number.isSafeInteger)
      )
        throw Error('片段重叠或时间越界')
      const a = assets.get(clip.assetId ?? '')
      if ((clip.assetId && !a) || (track.kind !== 'caption' && !a)) throw Error('片段引用了未知素材')
      if (
        a &&
        ((track.kind === 'video' && a.kind === 'audio') ||
          (track.kind === 'audio' && !a.channels) ||
          track.kind === 'caption')
      )
        throw Error('片段与轨道类型不匹配')
      if (
        clip.freezeAt != null &&
        (clip.freezeAt >= (a?.duration ?? 0) || a?.kind !== 'video' || track.kind !== 'video')
      )
        throw Error('定格帧不在有效的源区间')
      if (
        clip.freezeAt == null &&
        a &&
        a.kind !== 'image' &&
        (clip.sourceIn >= a.duration || sourceEnd(clip) > a.duration + frame(project.sequence.fps[0]) * 4)
      )
        throw Error('片段超出源素材时长')
      if (clip.phase != null && Math.abs(clip.phase) * 2 > clip.speed[1]) throw Error('速率余数异常')
      if (endOf(clip) > 100 * 3600 * T) throw Error('片段超出工程时长上限')
      end = endOf(clip)
    }
  }
  reconcileTransitions(project, true)
}
export function readProject(data: unknown): Project {
  const object = typeof data === 'string' ? JSON.parse(data) : data
  if (object?.schemaVersion > 1) throw Error('此工程由较新版本保存，请更新帧渡。原文件未更改。')
  const result = projectSchema.safeParse(object)
  if (!result.success)
    throw Error('工程数据不完整或格式不支持，检查 ' + result.error.issues[0].path.join('.'))
  checkProject(result.data)
  return result.data
}
export function writeProject(p: Project) {
  // serde_json writes dynamic property maps in sorted order. Canonicalize
  // only the unordered maps, keeping layer, effect and keyframe arrays intact.
  return JSON.stringify(
    readProject(p),
    (k, v) => {
      if ((k === 'values' || k === 'keys') && v && !Array.isArray(v))
        return Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      return v
    },
    2,
  )
}
