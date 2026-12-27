import { it, expect } from 'vitest'
import { type Asset, newProject, newTrack, newClip, mainTrack, sequence } from '../src/core/project'
import { T, frame } from '../src/core/time'
import { setKey, setSpatial } from '../src/core/animation'
import { buildPlan, compositeTimes, fullComposite } from '../src/render/plan'
import { setTransition } from '../src/core/transitions'
import { addEffect, createEffect } from '../src/core/effects'
import { canPack } from '../src/render/nv12'
import { insertText } from '../src/core/captions'
import { defaultStyle } from '../src/core/text'

it('默认打包保留高度保护和 NV12 字节对齐约束', () => {
  expect(canPack(3840, 2160)).toBe(true)
  expect(canPack(2160, 3840)).toBe(false)
  expect(canPack(1080, 2730)).toBe(true)
  expect(canPack(1080, 2732)).toBe(false)
  expect(canPack(1918, 1080)).toBe(false)
  expect(canPack(1920, 1079)).toBe(false)
})

const a: Asset = {
  id: 'a',
  name: 'a',
  uri: 'A.mp4',
  kind: 'video',
  bytes: 1234,
  duration: 600 * T,
  width: 1920,
  height: 1080,
  channels: 2,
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
const b: Asset = { ...a, id: 'b', uri: 'B.mov', width: 640, height: 360 }
const settings = { width: 1920, height: 1080, fps: 30, bitrate: 7200, hardware: false } as const
it('十分钟工程的三秒标题只合成 90 帧，保持音轨与原有直接剪接一致', () => {
  const p = newProject('三秒标题')
  p.assets.push(a)
  mainTrack(p).clips.push(newClip(a, 0, 30, 0, 600 * T))
  const cut = buildPlan(p, settings)
  expect(cut.composite).toBe(false)
  expect([...compositeTimes(cut)]).toEqual([])
  insertText(p, { role: 'title', content: '帧渡', style: defaultStyle }, 300 * T, undefined, 3 * T)
  const full = buildPlan(p, settings)
  expect(full.composite).toBe(true)
  expect(full.duration / frame(30)).toBe(18000)
  expect(full.compositeRanges).toEqual([{ startFrame: 9000, endFrame: 9090, reasons: ['text'] }])
  expect([...compositeTimes(full)]).toEqual(Array.from({ length: 90 }, (_, i) => (9000 + i) * frame(30)))
  expect(full.audio).toEqual(cut.audio)
  expect(full.video).toEqual(cut.video)
  const retry = fullComposite(full)
  expect(retry.audio).toBe(full.audio)
  expect(retry.sources).toBe(full.sources)
  expect(retry.video).toEqual([])
  expect(retry.compositeRanges).toBeUndefined()
  expect([...compositeTimes(retry)]).toHaveLength(18000)
  const segment = (start: number, end: number) =>
    buildPlan(p, { ...settings, range: { start: start * T, end: end * T } }).composite
  expect([segment(0, 300), segment(300, 303), segment(303, 600)]).toEqual([false, true, false])
})
function scene() {
  const project = newProject('画中画', sequence())
  project.assets.push(a, b)
  const clip = newClip(b, T, 30, T, 2 * T)
  clip.values = { scale: 25, x: 636, y: -329 }
  project.tracks[1].clips.push(clip)
  mainTrack(project).clips.push(newClip(a, 0, 30, 0, 6 * T))
  return { project, clip }
}

it('连续取样的片段按画面、声音分别合并，保留间隙与音量切点', () => {
  const p = newProject()
  p.assets.push(a)
  const clips = mainTrack(p).clips
  for (let i = 0; i < 100; i++) clips.push(newClip(a, i * 6 * T, 30, i * 6 * T, 6 * T))
  clips[41].values = { gain: -6 }
  clips[42].values = { gain: -6 }
  clips[60].fadeIn = T
  clips[75].sourceIn = 72 * 6 * T
  clips.splice(50, 1)
  const plan = buildPlan(p, settings)
  expect(plan.composite).toBe(false)
  expect(plan.duration).toBe(600 * T)
  expect(plan.video.map((v) => [v.start / T, v.duration / T, v.sourceIn / T])).toEqual([
    [0, 300, 0],
    [306, 144, 306],
    [450, 6, 432],
    [456, 144, 456],
  ])
  expect(plan.audio.map((v) => v.duration / T)).toEqual([246, 12, 42, 54, 6, 84, 6, 144])
  expect(plan.audio[1].mix).toMatchObject({ gain: -6, length: 12 * T, offset: 0 })
  expect(plan.audio[4].mix?.fadeIn).toBe(T)
  expect(clips[0].duration).toBe(6 * T)
})
it('静态偶数像素画中画在选区内保持顺序、起点与源时间', () => {
  const { project: p } = scene()
  const top = newTrack('video', '顶层')
  p.tracks.unshift(top)
  const layer = newClip(a, 0, 30, 10 * T, 4 * T)
  layer.values = { scale: 50 }
  top.clips.push(layer)
  const plan = buildPlan(p, { ...settings, range: { start: T / 2, end: 2 * T } })
  expect(plan.composite).toBe(false)
  expect(plan.video).toHaveLength(1)
  expect(plan.overlays).toHaveLength(2)
  expect(plan.overlays[0]).toMatchObject({
    x: 1356,
    y: 76,
    width: 480,
    height: 270,
    start: T / 2,
    duration: T,
    sourceIn: T,
  })
  expect(plan.overlays[1]).toMatchObject({
    x: 480,
    y: 270,
    width: 960,
    height: 540,
    start: 0,
    duration: T * 1.5,
    sourceIn: T * 10.5,
  })
})
it('小数位置、翻转、关键帧、透明或变帧率交给逐帧渲染', () => {
  for (const change of ['fraction', 'flip', 'motion', 'alpha', 'vfr', 'opacity', 'phase', 'subframe']) {
    const { project: p, clip: c } = scene()
    if (change === 'fraction') c.values!.x = 636.25
    if (change === 'flip') setSpatial(c, { flipX: true })
    if (change === 'motion') setKey(c, 'x', T, 0)
    if (change === 'alpha') p.assets[1] = { ...b, hasAlpha: true }
    if (change === 'vfr') p.assets[1] = { ...b, vfr: true }
    if (change === 'opacity') c.values!.opacity = 45
    if (change === 'phase') c.sourceIn += 1
    if (change === 'subframe') c.start += frame(60)
    const plan = buildPlan(p, settings)
    expect(plan.composite, change).toBe(true)
    expect(plan.video).toHaveLength(1)
    expect(plan.compositeRanges).toMatchObject([
      { startFrame: change === 'subframe' ? 31 : 30, endFrame: change === 'subframe' ? 91 : 90 },
    ])
    expect(plan.overlays).toEqual([])
    expect(plan.audio.length).toBe(2)
  }
})

const title = { role: 'title' as const, content: '帧渡', style: defaultStyle }
it('按工程画布计算取整后的输出尺寸，竖素材仍保持原比例', () => {
  const p = newProject('画布取整', sequence(1920, 1080))
  const tall = { ...b, width: 1080, height: 1920 }
  p.assets.push(a, tall)
  mainTrack(p).clips.push(newClip(a, 0, 30, 0, 3 * T), newClip(tall, 3 * T, 30, 0, 3 * T))
  insertText(p, title, T, undefined, T)
  const resized = buildPlan(p, { ...settings, width: 638, height: 360 })
  expect(resized.compositeRanges).toHaveLength(1)
  expect(resized.video.map((c) => c.canvasSize)).toEqual([
    [638, 360],
    [202, 360],
  ])
  expect(resized.audio.every((c) => !c.canvasSize)).toBe(true)
  expect(buildPlan(p, settings).video.map((c) => c.canvasSize)).toEqual([undefined, [608, 1080]])
  const hd = buildPlan(p, { ...settings, width: 1280, height: 720 })
  expect(hd.video[1].canvasSize).toEqual([405, 720])
})

it('横片放入竖画布时分别取整两端边缘，允许奇数起点或奇数尺寸', () => {
  const p = newProject('竖画布', sequence(1080, 1920))
  p.assets.push(a)
  mainTrack(p).clips.push(newClip(a, 0, 30, 0, 6 * T))
  insertText(p, title, T, undefined, T)
  for (const [width, height, h] of [
    [360, 640, 202],
    [720, 1280, 405],
    [1080, 1920, 608],
  ]) {
    const plan = buildPlan(p, { ...settings, width, height })
    expect(plan.video[0].canvasSize).toEqual([width, h])
    expect(plan.compositeRanges).toHaveLength(1)
  }
})

it('重叠或首尾相接的图层只合成一次，选区与隐藏轨道不扩展范围', () => {
  const { project: p, clip } = scene()
  addEffect(clip, createEffect('blur'))
  insertText(p, title, 2 * T, undefined, 2 * T)
  insertText(p, title, 4 * T, undefined, frame(30))
  const opts = { ...settings, range: { start: 3 * T, end: 6 * T } }
  const selection = buildPlan(p, opts)
  expect(selection.compositeRanges).toEqual([{ startFrame: 0, endFrame: 31, reasons: ['text'] }])
  expect([...compositeTimes(selection)]).toHaveLength(31)
  p.tracks[0].hidden = true
  expect(buildPlan(p, opts).composite).toBe(false)
  p.tracks[0].hidden = false
  mainTrack(p).clips[0].duration = 9 * T
  const merged = buildPlan(p, settings)
  expect(merged.compositeRanges).toEqual([{ startFrame: 30, endFrame: 121, reasons: ['effect', 'text'] }])
  expect(merged.overlays).toEqual([])
})

it('转场中心前后保留两端素材和余量，即使选区不含切点另一侧', () => {
  const p = newProject()
  p.assets.push(a, b)
  const left = newClip(a, 0, 30, T, 4 * T),
    right = newClip(b, 4 * T, 30, T, 4 * T)
  mainTrack(p).clips.push(left, right)
  const step = frame(30)
  expect(setTransition(p, left.id, 'push', 20 * step)).toBe(20 * step)
  for (const [start, end, lo, hi] of [
    [0, 240, 110, 130],
    [90, 118, 20, 28],
    [122, 160, 0, 8],
  ]) {
    const plan = buildPlan(p, { ...settings, range: { start: start * step, end: end * step } })
    expect(plan.compositeRanges).toEqual([{ startFrame: lo, endFrame: hi, reasons: ['transition'] }])
    expect(plan.sources.map((s) => s.path)).toEqual([a.uri, b.uri])
    expect([...compositeTimes(plan)]).toEqual(Array.from({ length: hi - lo }, (_, i) => (lo + i) * step))
  }
})

for (const fps of [24, 25, 30, 60] as const)
  it(fps + ' fps 从选区首帧取样，稀疏字幕与逐帧可见性一致', () => {
    const p = newProject()
    p.assets.push(a)
    mainTrack(p).clips.push(newClip(a, 0, 30, 0, 40 * T))
    let seed = 13147
    const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) % 30
    for (let i = 0; i < 20; i++)
      insertText(p, title, (60 * i + random()) * frame(30), undefined, (1 + random()) * frame(30))
    const start = frame(30) * 5
    const plan = buildPlan(p, { ...settings, fps, range: { start, end: 39 * T } })
    const expected = []
    for (let tick = 0; tick < plan.duration; tick += frame(fps)) {
      if (p.tracks[0].clips.some((c) => c.start <= start + tick && start + tick < c.start + c.duration))
        expected.push(tick)
    }
    expect(expected.length).toBeGreaterThan(20)
    expect([...compositeTimes(plan)]).toEqual(expected)
  })

it('密集或过度碎片化的合成采用整片路径，保留自动化混音与素材', () => {
  const p = newProject()
  p.assets.push(a)
  const clip = newClip(a, 0, 30, 0, 300 * T)
  mainTrack(p).clips.push(clip)
  setKey(clip, 'gain', T, -3)
  const cut = buildPlan(p, settings)
  insertText(p, title, 0, undefined, 151 * T)
  const dense = buildPlan(p, settings)
  expect(dense.compositeRanges).toBeUndefined()
  expect(dense.composite).toBe(true)
  expect(dense.audio).toEqual(cut.audio)
  p.tracks[0].clips = []
  for (let i = 0; i < 65; i++) insertText(p, title, i * 4 * T, undefined, T)
  const scattered = buildPlan(p, settings)
  expect(scattered.compositeRanges).toBeUndefined()
  expect(scattered.video).toEqual([])
  expect(scattered.sources).toEqual(cut.sources)
})
