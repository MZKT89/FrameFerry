import { expect, test } from 'vitest'
import {
  assetSchema,
  checkProject,
  newClip,
  newProject,
  mainTrack,
  lengthOf,
  findClip,
  readProject,
  writeProject,
  type Clip,
  type Project,
} from '../src/core/project'
import { inspectRoughCut, applyRoughCut } from '../src/core/rough-cut'
import { detachAudio, reattachAudio, setLinked } from '../src/core/tracks'
import { importCues } from '../src/core/captions'
import { setKey, gainAt, valueAt } from '../src/core/animation'
import { setTransition } from '../src/core/transitions'
import { sourceAt } from '../src/core/source'
import { clipAt } from '../src/render/evaluate'
import { History } from '../src/core/history'
import { frame, T } from '../src/core/time'

const f = frame(30)
const gap = (i: number, j: number) => ({ start: i * f, end: j * f })
function sample() {
  const p = newProject()
  const asset = assetSchema.parse({
    id: 'a',
    name: 'input.mp4',
    uri: 'input.mp4',
    kind: 'video',
    duration: 100 * T,
    width: 640,
    height: 360,
    nominalFPS: 30,
    timescale: 15360,
    codec: 'h264',
    channels: 2,
    sampleRate: 48000,
    bytes: 100,
    modified: 1,
    fingerprint: 'test',
  })
  p.assets.push(asset)
  const c = newClip(asset, 0, 30, T, 6 * T)
  mainTrack(p).clips.push(c)
  return { p, c, asset }
}
const cuts = [gap(10, 22), gap(34, 55), gap(88, 151)]
function run(p: Project, c: Clip, ranges = cuts) {
  return applyRoughCut(p, inspectRoughCut(p, c.id, ranges))
}

test('分离音频跟随画面只收拢一次，后续字幕保持毫秒偏移，重开和单次撤销重做一致', () => {
  const { p, c, asset } = sample()
  const { trackId } = detachAudio(p, c.id)
  const later = newClip(asset, 6 * T, 30, 0, T)
  mainTrack(p).clips.push(later)
  const [caption] = importCues(p, [{ start: 7 * T + 240, end: 8 * T, content: '后续字幕' }]).ids
  const plan = inspectRoughCut(p, c.id, cuts)
  expect(plan.conflict).toBe('')
  expect(plan.members.size).toBe(2)
  expect(plan.moved).toBe(2)
  expect(plan.duration).toBe(96 * f)
  const old = writeProject(p)
  const h = new History()
  const next = applyRoughCut(p, plan)
  expect(writeProject(p)).toEqual(old)
  const result = h.commit(p, '智能粗剪', (q) => {
    q.tracks = next.tracks
  })
  const visual = mainTrack(result).clips
  const audio = result.tracks.find((t) => t.id === trackId)!.clips
  expect(audio).toHaveLength(4)
  expect(new Set(audio.map((v) => v.linkId)).size).toBe(4)
  for (const [i, a] of audio.entries()) {
    const v = visual[i]
    expect([v.start, v.duration, v.sourceIn, v.pairId, v.linkId]).toEqual([
      a.start,
      a.duration,
      a.sourceIn,
      a.pairId,
      a.linkId,
    ])
  }
  expect(visual[4].start).toBe(6 * T - plan.duration)
  expect(findClip(result, caption)?.clip.start).toBe(7 * T + 240 - plan.duration)
  const after = writeProject(result)
  expect(writeProject(readProject(after))).toBe(after)
  const back = h.undo(result)
  expect(writeProject(back)).toBe(old)
  expect(h.undoName).toBeUndefined()
  expect(writeProject(h.redo(back))).toBe(after)
  const restored = readProject(after)
  reattachAudio(restored, visual[1].id)
  checkProject(restored)
  expect(restored.tracks.find((t) => t.id === trackId)?.clips).toHaveLength(0)
})
test('保留帧的源时刻、非线性动画、淡入淡出和音量相同，包含倒放和分数变速', () => {
  for (const reverse of [true, false]) {
    const { p, c, asset } = sample()
    c.speed = [4, 3]
    c.phase = -1
    c.reverse = reverse
    c.fadeIn = T * 3
    c.fadeInOffset = f
    c.fadeOut = T * 4
    c.fadeOutOffset = 2 * f
    for (let i = 0; i <= 180; i += 20) {
      setKey(c, 'gain', i * f, -i / 6, 'in')
      setKey(c, 'x', i * f, i * 4, 'smooth')
    }
    const result = run(p, c)
    const pieces = mainTrack(readProject(writeProject(result))).clips
    let newTime = 0
    for (let time = 0; time < 6 * T; time += f) {
      if (cuts.some((r) => r.start <= time && time < r.end)) continue
      const piece = clipAt(pieces, newTime)!
      const local = newTime - piece.start
      expect(sourceAt(piece, local, asset.duration)).toBe(sourceAt(c, time, asset.duration))
      expect(valueAt(piece, 'x', local)).toBeCloseTo(valueAt(c, 'x', time), 8)
      expect(gainAt(piece, local)).toBeCloseTo(gainAt(c, time), 8)
      newTime += f
    }
    expect(lengthOf(result)).toBe(newTime)
  }
})
test('跨区字幕按半开区间逐段拦截，未选冲突项可继续', () => {
  const { p, c } = sample()
  importCues(p, [
    { ...gap(22, 34), content: '相邻' },
    { ...gap(54, 65), content: '跨越' },
  ])
  const original = writeProject(p)
  const plan = inspectRoughCut(p, c.id, cuts)
  expect([...plan.blocked]).toEqual([cuts[1]])
  expect(() => applyRoughCut(p, plan)).toThrow('字幕')
  expect(writeProject(p)).toBe(original)
  const ok = run(p, c, [cuts[0], cuts[2]])
  expect(ok.tracks[0].clips.map((v) => v.start)).toEqual([10 * f, 42 * f])
  mainTrack(p).locked = true
  const locked = inspectRoughCut(p, c.id, cuts)
  expect(locked.blocked.size).toBe(3)
  expect(locked.conflict).toContain('已锁定')
})
test('锁定后续轨、未对齐联动、跨轨相对位置、旧快照均不能被静默破坏', () => {
  const { p, c, asset } = sample()
  const other = newClip(asset, 8 * T, 30, 0, T)
  p.tracks[1].clips.push(other)
  p.tracks[1].locked = true
  expect(() => run(p, c)).toThrow('已锁定')
  p.tracks[1].locked = false
  setLinked(p, [c.id, other.id], true)
  expect(() => run(p, c)).toThrow('没有对齐')
  setLinked(p, [c.id], false)
  const sibling = newClip(asset, 0, 30, 0, 5 * f)
  p.tracks[1].clips.unshift(sibling)
  setLinked(p, [sibling.id, other.id], true)
  expect(() => run(p, c)).toThrow('相对位置')
  const plan = inspectRoughCut(p, c.id, cuts)
  expect(() => applyRoughCut({ ...p }, plan)).toThrow('已改变')
})
test('保留原片头尾转场，余量不足提前阻止', () => {
  const { p, c, asset } = sample()
  const next = newClip(asset, 6 * T, 30, T, 2 * T)
  mainTrack(p).clips.push(next)
  setTransition(p, c.id, 'dissolve', 12 * f)
  const q = run(p, c)
  expect(mainTrack(q).clips.at(-2)?.outgoing).toEqual(c.outgoing)
  expect(() => run(p, c, [gap(152, 175)])).toThrow('转场')
  const key = next.id
  expect(() => applyRoughCut(p, inspectRoughCut(p, key, [gap(184, 192)]))).toThrow('片头转场')
})
test('首尾和相邻区间允许合拢，拒绝非整帧、乱序、重叠、越界及删空', () => {
  const { p, c } = sample()
  const q = run(p, c, [gap(0, 10), gap(10, 31), gap(150, 180)])
  expect(mainTrack(q).clips).toMatchObject([{ id: c.id, sourceIn: T + 31 * f, start: 0, duration: 119 * f }])
  for (const bad of [
    [],
    [gap(0, 180)],
    [gap(0.5, 10)],
    [gap(-1, 10)],
    [gap(120, 181)],
    [gap(20, 50), gap(40, 65)],
    [gap(10, 11), gap(2, 3)],
  ])
    expect(() => run(p, c, bad)).toThrow()
})

test('一千处切口同时处理音画，保留必要的动画邻点，后续片段仅移动一次', () => {
  const { p, c, asset } = sample()
  c.duration = 90 * T
  const ranges = Array.from({ length: 1000 }, (_, i) => gap(i * 2 + 1, i * 2 + 2))
  c.keys = { x: ranges.map(({ start }, i) => ({ at: start, value: i, ease: 'linear' })) }
  const { trackId } = detachAudio(p, c.id)
  mainTrack(p).clips.push(newClip(asset, c.duration, 30, 0, T))
  const result = run(p, c, ranges)
  const visual = mainTrack(result).clips
  const audio = result.tracks.find((t) => t.id === trackId)!.clips
  expect(audio).toHaveLength(1001)
  expect(visual).toHaveLength(1002)
  expect(visual.at(-1)?.start).toBe(90 * T - 1000 * f)
  expect(visual.reduce((n, v) => n + (v.keys?.x?.length ?? 0), 0)).toBeLessThanOrEqual(2002)
  expect(visual.slice(0, -1).map((v) => [v.linkId, v.start, v.duration, v.sourceIn])).toEqual(
    audio.map((a) => [a.linkId, a.start, a.duration, a.sourceIn]),
  )
  expect(visual[1000].sourceIn).toBe(c.sourceIn + 2000 * f)
  expect(valueAt(visual[615], 'x', 0)).toBe(valueAt(c, 'x', 1230 * f))
  checkProject(result)
})
