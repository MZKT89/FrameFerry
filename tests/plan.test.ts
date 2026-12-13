import { it, expect } from 'vitest'
import { type Asset, newProject, newTrack, newClip, mainTrack, sequence } from '../src/core/project'
import { T, frame } from '../src/core/time'
import { setKey, setSpatial } from '../src/core/animation'
import { buildPlan } from '../src/render/plan'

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
    expect(plan.video).toEqual([])
    expect(plan.overlays).toEqual([])
    expect(plan.audio.length).toBe(2)
  }
})
