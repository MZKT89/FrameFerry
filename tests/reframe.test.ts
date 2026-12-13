import { expect, it } from 'vitest'
import {
  newProject,
  findClip,
  mainTrack,
  readProject,
  writeProject,
  newClip,
  type Asset,
} from '../src/core/project'
import { insertText } from '../src/core/captions'
import { setKey } from '../src/core/animation'
import { defaultText } from '../src/core/text'
import { reframe } from '../src/core/reframe'
import { T } from '../src/core/time'
import { History } from '../src/core/history'
const a: Asset = {
  id: 'a',
  name: '演示',
  kind: 'video',
  uri: 'a.mov',
  duration: T,
  width: 1920,
  height: 1080,
  nominalFPS: 30,
  timescale: 240000,
  channels: 0,
  sampleRate: 0,
  codec: 'h264',
  rotation: 0,
  audioCodec: '',
  timeBase: '1/240000',
  vfr: false,
  bytes: 100,
  modified: 10,
  fingerprint: 'file',
  hasAlpha: false,
}
const portrait = { width: 1080, height: 1920, main: 'fill', subtitles: true } as const
it('画幅切换重算位置和关键帧，锁定轨与时间保持不变，撤销完整恢复', () => {
  const p = newProject(),
    c = newClip(a, 0, 30),
    locked = newClip(a, 0, 30)
  p.assets.push(a)
  mainTrack(p).clips.push(c)
  p.tracks[1].clips.push(locked)
  p.tracks[1].locked = true
  locked.values = { x: 400, y: 40 }
  c.values = { x: 320, y: 54, rotation: 35 }
  setKey(c, 'x', 0, 192)
  setKey(c, 'x', T, -192, 'out')
  const cue = findClip(p, insertText(p, defaultText('subtitle'), 0).id)!.clip
  cue.values = { x: 33, y: 460 }
  const original = writeProject(p)
  const h = new History()
  const q = h.commit(p, '竖屏', (draft) => reframe(draft, portrait))
  const v = mainTrack(q).clips[0]
  expect(v.values).toEqual({ x: 180, y: 96, rotation: 35 })
  expect(v.keys?.x?.map((k) => k.value)).toEqual([108, -108])
  expect(v.spatial?.fit).toBe('fill')
  expect(q.tracks[1].clips[0]).toEqual(locked)
  expect(q.tracks[0].clips[0].values).toEqual({ x: 0, y: 634 })
  expect(q.tracks[0].clips[0].text?.style.lineWidth).toBe(80)
  expect(writeProject(h.undo(q))).toBe(original)
  const restored = readProject(writeProject(h.redo(p)))
  expect(restored.sequence).toEqual(q.sequence)
  expect(restored.tracks).toEqual(q.tracks)
})
it('动画字幕保持原动效，画幅奇数与越界拒绝', () => {
  const p = newProject()
  const cue = findClip(p, insertText(p, defaultText('subtitle'), 0).id)!.clip
  setKey(cue, 'y', 0, 270)
  setKey(cue, 'y', T, 135)
  reframe(p, portrait)
  expect(cue.keys?.y?.map((k) => k.value)).toEqual([480, 240])
  expect(cue.text?.style.lineWidth).toBe(88)
  expect(() => reframe(p, { ...portrait, width: 721 })).toThrow()
  expect(() => reframe(p, { ...portrait, height: 0 })).toThrow()
})
