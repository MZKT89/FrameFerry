import { it, expect } from 'vitest'
import {
  type Asset,
  newProject,
  newClip,
  mainTrack,
  sequence,
  writeProject,
  readProject,
  lengthOf,
  endOf,
  findClip,
} from '../src/core/project'
import { T, type FPS, frame, rates } from '../src/core/time'
import { setKey } from '../src/core/animation'
import { addEffect, createEffect, reorderEffect, removeEffect, activeEffects } from '../src/core/effects'
import { sourceAt, sourceEnd, handles } from '../src/core/source'
import { split, trim } from '../src/core/edit'
import { detachAudio } from '../src/core/tracks'
import { History } from '../src/core/history'
import { setSpeed, reverseClip, freezeFrame } from '../src/core/speed'
import { evaluate, clipAt } from '../src/render/evaluate'
import { buildPlan } from '../src/render/plan'

const a: Asset = {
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
  fingerprint: 'ok',
  modified: 0,
  rotation: 0,
  hasAlpha: false,
  vfr: false,
}
const settings = { width: 640, height: 360, fps: 30, bitrate: 5000, hardware: false } as const
function scene(fps: FPS = 30) {
  const p = newProject('效果', sequence(640, 360, fps))
  p.assets.push(a)
  const t = mainTrack(p),
    clip = newClip(a, 0, fps, T, 2 * T),
    after = newClip(a, 2 * T, fps, 3 * T, 2 * T)
  t.clips.push(clip, after)
  return { p, t, clip, after, step: frame(fps) }
}
it('中性调色保持直出，换序、旁路、撤销和存档保持一致', () => {
  const { p, clip } = scene()
  const color = createEffect('color')
  addEffect(clip, color)
  expect(buildPlan(p, settings).composite).toBe(false)
  const key = createEffect('key')
  addEffect(clip, key)
  expect(buildPlan(p, settings).composite).toBe(true)
  addEffect(clip, createEffect('blur'))
  reorderEffect(clip, key.id, 1)
  expect(activeEffects(clip).map((e) => e.kind)).toEqual(['blur', 'key'])
  const history = new History()
  const next = history.commit(p, '旁路', (q) => {
    findClip(q, clip.id)!.clip.bypass = true
  })
  expect(buildPlan(next, settings).composite).toBe(false)
  expect(readProject(writeProject(history.undo(next)))).toEqual(p)
  const changed = history.commit(p, '删', (q) => removeEffect(findClip(q, clip.id)!.clip, key.id))
  expect(activeEffects(findClip(changed, clip.id)?.clip)).toHaveLength(1)
})
it('两秒改二倍后 30 帧，后续联动，倒放和复原，原声不重叠', () => {
  const { p, clip, after } = scene()
  const { clipId } = detachAudio(p, clip.id)
  setSpeed(p, clip.id, 2)
  expect(clip.duration).toBe(30 * 8000)
  expect(after.start).toBe(T)
  expect(sourceEnd(clip)).toBe(3 * T)
  expect(findClip(p, clipId)?.clip.duration).toBe(T)
  reverseClip(p, clip.id)
  expect(sourceAt(clip, 0, a.duration)).toBe(3 * T - 1)
  expect(findClip(p, clipId)!.clip.mute).toBe(true)
  expect(evaluate(p, 0).every((l) => l.gain === 0)).toBe(true)
  reverseClip(p, clip.id)
  setSpeed(p, clip.id, 1)
  expect(clip.duration).toBe(2 * T)
  expect(evaluate(p, 0).filter((l) => l.gain > 0)).toHaveLength(1)
  expect(writeProject(readProject(writeProject(p)))).toBe(writeProject(p))
})
it('定格在播放头插入静帧，关键帧、原声和后续帧位置均保留', () => {
  const { p, t, clip, after } = scene()
  setKey(clip, 'scale', 0, 10)
  setKey(clip, 'scale', 2 * T, 90)
  const sound = detachAudio(p, clip.id)
  const key = freezeFrame(p, clip.id, T, T)
  expect(t.clips.length).toBe(4)
  const still = findClip(p, key)!.clip
  expect(still.values?.scale).toBe(50)
  for (let i = 0; i < 30; i++) {
    const layers = evaluate(p, T + i * 8000)
    expect(layers).toHaveLength(1)
    expect(layers[0].sourceTime).toBe(2 * T)
    expect(layers[0].gain).toBe(0)
  }
  expect(after.start).toBe(3 * T)
  expect(findClip(p, sound.clipId)?.track.clips[1].start).toBe(2 * T)
  expect(evaluate(p, T * 2)[0].sourceTime).toBe(2 * T)
  expect(lengthOf(readProject(writeProject(p)))).toBe(T * 5)
})
it('切点占用、锁轨或无效速率会原子退回', () => {
  const { p, clip } = scene(),
    history = new History()
  const pair = detachAudio(p, clip.id)
  expect(() => history.commit(p, '无效', (q) => setSpeed(q, clip.id, 5))).toThrow()
  expect(() => history.commit(p, '重叠', (q) => setSpeed(q, clip.id, 0.5, false))).toThrow()
  findClip(p, pair.clipId)!.track.locked = true
  expect(() => history.commit(p, '锁定', (q) => setSpeed(q, clip.id, 1.5))).toThrow(/已锁定/)
  expect(history.dirty).toBe(false)
})
for (const fps of rates)
  it(fps + ' fps 有种子倍速、倒放、切分与修边不改变可见源时刻', () => {
    let seed = 8675309
    const next = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32
    for (const rate of [0.25, 0.333, 0.75, 1.125, 1.777, 2, 2.201, 4])
      for (const reverse of [false, true]) {
        const { p, t, clip, step } = scene(fps)
        setSpeed(p, clip.id, rate)
        if (reverse) reverseClip(p, clip.id)
        const before = structuredClone(clip)
        expect(handles(before, a.duration).head).toBe(
          Math.floor(((reverse ? 3 * T : T) * clip.speed[1]) / clip.speed[0]),
        )
        const at = step * (2 + Math.floor(next() * (clip.duration / step - 4)))
        const [id] = split(p, [clip.id], t.id, at)
        trim(p, clip.id, 'left', step)
        trim(p, id, 'right', endOf(before) - step)
        const q = readProject(writeProject(p))
        for (let u = step; u < endOf(before) - step; u += step) {
          const current = clipAt(mainTrack(q).clips, u)!
          expect(sourceAt(current, u - current.start, a.duration)).toEqual(sourceAt(before, u, a.duration))
        }
      }
  })

import { capacity, setTransition } from '../src/core/transitions'
import { duplicateTrack, pasteSelection, copySelection } from '../src/core/tracks'
import { move } from '../src/core/edit'

it('余量按帧限制，切点前后各取一侧延展，声音和总长不变', () => {
  const { p, t, clip, after, step } = scene()
  after.sourceIn = 4 * step
  p.assets.push({ ...a, id: 'b', uri: 'B.mp4' })
  after.assetId = 'b'
  expect(capacity(p, clip, after)).toMatchObject({ tail: 3 * T, head: 4 * step, max: 8 * step })
  expect(setTransition(p, clip.id, 'dissolve', T)).toBe(8 * step)
  for (let i = -5; i <= 4; i++) {
    const at = 2 * T + i * step
    const layers = evaluate(p, at)
    const audible = layers.filter((l) => l.gain > 0)
    expect(audible).toHaveLength(1)
    expect(audible[0].id).toBe(i < 0 ? clip.id : after.id)
    if (i >= -4 && i < 4) {
      expect(layers.map((l) => l.sourceTime)).toEqual([3 * T + i * step, (i + 4) * step])
      expect(layers[0].transition?.progress).toEqual((i + 4) / 8)
      const plan = buildPlan(p, { ...settings, range: { start: at, end: at + step } })
      expect(plan.composite).toBe(true)
      expect(plan.sources.map((a) => a.path).sort()).toEqual(['A.mp4', 'B.mp4'])
      expect(plan.audio.length).toBe(1)
    } else expect(layers).toHaveLength(1)
  }
  expect(lengthOf(readProject(writeProject(p)))).toBe(4 * T)
  const copy = duplicateTrack(p, t.id)
  expect(copy.clips[0].outgoing?.next).toBe(copy.clips[1].id)
  const ids = pasteSelection(p, copySelection(p, [clip.id, after.id], t.id), t.id, 4 * T)
  expect(t.clips[2].outgoing?.next).toBe(ids[1])
  expect(() => readProject(p)).not.toThrow()
})
it('禁止无素材余量、破坏邻接或损坏转场，移位与撤销原子化', () => {
  const { p, t, clip, after, step } = scene()
  after.sourceIn = 0
  expect(() => setTransition(p, clip.id, 'push', T)).toThrow(/余量/)
  after.sourceIn = T
  setTransition(p, clip.id, 'black', 2 * T)
  expect(clip.outgoing?.duration).toBe(2 * T)
  const invalid = structuredClone(p)
  mainTrack(invalid).clips[0].outgoing!.duration += step
  expect(() => readProject(invalid)).toThrow(/转场/)
  const h = new History()
  const q = h.commit(p, '移开', (draft) => move(draft, after.id, t.id, 3 * T))
  expect(mainTrack(q).clips[0].outgoing).toBeUndefined()
  const restored = h.undo(q)
  expect(restored).toEqual(p)
  const splitProject = h.commit(restored, '切', (q) => {
    split(q, [clip.id], t.id, T)
  })
  const [first, second] = mainTrack(splitProject).clips
  expect(first.outgoing).toBeUndefined()
  expect(second.outgoing).toEqual({ kind: 'black', next: after.id, duration: T })
  expect(() => readProject(splitProject)).not.toThrow()
})
it('倒放、变速和静态帧的余量与方向匹配', () => {
  const { p, clip, after } = scene()
  reverseClip(p, clip.id)
  setSpeed(p, clip.id, 2)
  expect(capacity(p, clip, after)).toMatchObject({ tail: T / 2, head: 3 * T, max: T })
  setTransition(p, clip.id, 'push', 2 * T)
  const [left, right] = evaluate(p, T + 8000)
  expect(left.sourceTime).toBe(T - 16001)
  expect(right.sourceTime).toBe(3 * T + 8000)
  after.freezeAt = 12000
  expect(capacity(p, clip, after).head).toBe(Infinity)
})
