import { it, expect } from 'vitest'
import {
  newProject,
  newClip,
  mainTrack,
  sequence,
  readProject,
  writeProject,
  checkProject,
  type Asset,
} from '../src/core/project'
import { T } from '../src/core/time'
import {
  setKey,
  valueAt,
  removeKey,
  moveKey,
  easeNames,
  type Easing,
  setSpatial,
  setValue,
  gainAt,
  hasTransform,
} from '../src/core/animation'
import { geometry, canvasPoint, localPoint } from '../src/render/geometry'
import { evaluate } from '../src/render/evaluate'
import { split, trim } from '../src/core/edit'
import { buildPlan } from '../src/render/plan'
const asset: Asset = {
  id: 'a',
  name: 'A',
  uri: 'A.mp4',
  kind: 'video',
  bytes: 1234,
  duration: 6 * T,
  width: 640,
  height: 360,
  channels: 1,
  nominalFPS: 30,
  timescale: 15360,
  timeBase: '1/15360',
  codec: 'h264',
  audioCodec: 'aac',
  sampleRate: 48000,
  fingerprint: 'test',
  modified: 0,
  rotation: 0,
  hasAlpha: false,
  vfr: false,
}
const f = 8000
function scene() {
  const p = newProject('剪辑示例', sequence(640, 360)),
    t = mainTrack(p)
  p.assets.push(asset)
  const clip = newClip(asset, T, 30, T, 4 * T)
  t.clips.push(clip)
  return { p, t, clip }
}
it('25% 到 75% 的中点是 50%，变换后按 WebGL2 渲染', () => {
  const { p, clip } = scene()
  expect(hasTransform(clip)).toBe(false)
  setKey(clip, 'scale', 0, 25)
  setKey(clip, 'scale', 4 * T, 75)
  expect(valueAt(clip, 'scale', 2 * T)).toBe(50)
  expect(evaluate(p, 3 * T)[0].box?.w).toBe(320)
  expect(
    buildPlan(p, { width: 1920, height: 1080, fps: 30, hardware: false, bitrate: 10000 }).composite,
  ).toBe(true)
  setValue(clip, 'scale', 2 * T, 55)
  expect(clip.keys?.scale).toHaveLength(3)
  moveKey(clip, 'scale', 2 * T, T)
  expect(valueAt(clip, 'scale', T)).toBe(55)
  expect(() => moveKey(clip, 'scale', T, 0)).toThrow('已有')
  removeKey(clip, 'scale', T)
  expect(valueAt(clip, 'scale', 2 * T)).toBe(50)
  expect(readProject(writeProject(p))).toEqual(p)
})
for (const ease of Object.keys(easeNames) as Easing[])
  it('切分与修边保留所有可见帧的' + easeNames[ease] + '曲线', () => {
    const { p, t, clip } = scene()
    setKey(clip, 'scale', 0, 25, ease)
    setKey(clip, 'scale', 4 * T, 75, ease)
    setKey(clip, 'gain', T, -6, ease)
    setKey(clip, 'gain', 3 * T, 2, ease)
    const before = readProject(writeProject(p))
    const [right] = split(p, [clip.id], t.id, T + 71 * f)
    trim(p, clip.id, 'left', T + 4 * f)
    trim(p, right, 'left', T + 73 * f)
    const after = readProject(writeProject(p))
    for (let i = 4; i < 120; i++) {
      if ([71, 72].includes(i)) continue
      const at = T + i * f
      const old = evaluate(before, at)[0],
        next = evaluate(after, at)[0]
      expect(next.sourceTime).toBe(old.sourceTime)
      expect(next.box).toEqual(old.box)
      expect(next.gain).toEqual(old.gain)
    }
  })
it('裁剪、锚点、旋转与镜像的逆映射不受输出分辨率影响', () => {
  const { p, clip } = scene()
  setSpatial(clip, { fit: 'fill', left: 10, right: 20, flipX: true, flipY: true, anchorX: 0, anchorY: 80 })
  setValue(clip, 'rotation', 0, -51)
  setValue(clip, 'x', 0, 45)
  setValue(clip, 'scale', 0, 143)
  const g = geometry(p.sequence, asset, clip, 0)
  expect(g.crop[0]).toBeCloseTo(0.8)
  expect(g.crop[2]).toBeCloseTo(-0.7)
  for (const [x, y] of [
    [0, 0],
    [0, 1],
    [1, 1],
    [0.65, 0.9],
  ]) {
    const screen = canvasPoint(g, x, y)
    const uv = localPoint(g, screen.x, screen.y)
    expect(uv.x).toBeCloseTo(x)
    expect(uv.y).toBeCloseTo(y)
  }
  setSpatial(clip, { left: 80 })
  expect(() => checkProject(p)).toThrow('裁剪')
})
it('音量包络在线性幅度域淡入淡出', () => {
  const { clip } = scene()
  clip.fadeIn = T
  clip.fadeOut = T / 2
  setValue(clip, 'gain', 0, -6)
  expect(gainAt(clip, 0)).toBe(0)
  expect(gainAt(clip, T / 2)).toBeCloseTo(0.25059)
  expect(gainAt(clip, 2 * T)).toBeCloseTo(0.50119)
  expect(gainAt(clip, 4 * T)).toBe(0)
})
it('淡入、淡出中间切两次，选区使用原有的音量包络', () => {
  const { p, t, clip } = scene()
  clip.fadeIn = T
  clip.fadeOut = 2 * T
  setKey(clip, 'gain', 0, -18, 'smooth')
  setKey(clip, 'gain', 3 * T, 2, 'in')
  const original = readProject(writeProject(p))
  const [right] = split(p, [clip.id], t.id, T + T / 2)
  split(p, [right], t.id, 4 * T)
  expect(t.clips.length).toBe(3)
  for (let n = 0; n < 120; n++)
    expect(evaluate(p, T + n * f)[0].gain).toBeCloseTo(evaluate(original, T + n * f)[0].gain, 7)
  const opts = {
    width: 640,
    height: 360,
    fps: 30,
    bitrate: 1000,
    hardware: false,
    range: { start: T + T / 4, end: 4 * T + T / 2 },
  } as const
  const plan = buildPlan(readProject(writeProject(p)), opts)
  expect(plan.audio[0].mix?.offset).toBe(T / 4)
  expect(plan.audio[1].mix?.fadeInOffset).toBe(T / 2)
  expect(plan.audio[1].mix?.fadeOutOffset).toBe(T)
  expect(plan.audio[2].mix?.keys[0].at).toBe(-3 * T)
})
it('动态参数的对象键顺序不影响存档内容', () => {
  const { p, clip } = scene()
  clip.values = { y: 81, opacity: 35, x: 120.22, scale: 52 }
  setKey(clip, 'x', T, 80)
  setKey(clip, 'opacity', 0, 62.4)
  const file = writeProject(p)
  clip.values = { x: 120.22, y: 81, opacity: 35, scale: 52 }
  clip.keys = { opacity: clip.keys!.opacity, x: clip.keys!.x }
  expect(writeProject(p)).toBe(file)
})
