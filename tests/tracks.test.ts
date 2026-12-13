import { it, expect, describe } from 'vitest'
import {
  checkProject,
  findClip,
  mainTrack,
  newProject,
  readProject,
  sequence,
  writeProject,
  type Project,
  type Asset,
} from '../src/core/project'
import { split, erase, insertMedia, snapPoint } from '../src/core/edit'
import {
  addTrack,
  changeLayerOrder,
  copySelection,
  deleteTrack,
  detachAudio,
  duplicateTrack,
  moveSelected,
  pasteSelection,
  reattachAudio,
  setLinked,
  toggleTrack,
  trimLinked,
} from '../src/core/tracks'
import { History } from '../src/core/history'
import { T } from '../src/core/time'
import { evaluate } from '../src/render/evaluate'
import { buildPlan } from '../src/render/plan'
const f = 8000
export function testAsset(id: string): Asset {
  return {
    id,
    name: id + '.mp4',
    kind: 'video',
    uri: id + '.mp4',
    duration: 6 * T,
    width: 640,
    height: 360,
    nominalFPS: 30,
    timescale: 15360,
    codec: 'h264',
    audioCodec: 'aac',
    channels: 1,
    sampleRate: 48000,
    bytes: 1,
    modified: 0,
    fingerprint: 'test-' + id,
    rotation: 0,
    timeBase: '1/15360',
    vfr: false,
    hasAlpha: false,
  }
}
const mix = (p: Project) =>
  buildPlan(p, { width: 640, height: 360, bitrate: 5000, fps: 30, hardware: false }).audio
function sample() {
  const p = newProject('剪辑示例', sequence(640, 360))
  p.assets = [testAsset('a'), testAsset('b')]
  const { clipId, trackId } = insertMedia(p, p.assets[0], undefined, 0, { start: T, end: 4 * T })
  return { p, clipId, trackId }
}
describe('多轨编辑', () => {
  it('轨道复制有独立标识，静音、独听、画面开关和层级顺序', () => {
    let { p, trackId } = sample()
    const copy = duplicateTrack(p, trackId)
    expect(copy.mute).toBe(true)
    expect(copy.clips[0].id).not.toBe(mainTrack(p).clips[0].id)
    const audio = addTrack(p, 'audio')
    insertMedia(p, p.assets[1], audio.id, 0)
    expect(evaluate(p, 0).filter((l) => l.visible)).toHaveLength(2)
    expect(mix(p)).toHaveLength(2)
    toggleTrack(p, audio.id, 'solo')
    expect(mix(p)).toHaveLength(1)
    expect(evaluate(p, 0).filter((l) => l.gain)[0].asset.id).toBe('b')
    toggleTrack(p, copy.id, 'hidden')
    expect(evaluate(p, 0).filter((l) => l.visible)).toHaveLength(1)
    changeLayerOrder(p, copy.id, -1)
    expect(p.tracks[1].id).toBe(copy.id)
    deleteTrack(p, copy.id)
    expect(() => deleteTrack(p, trackId)).toThrow('主视频')
    expect(readProject(writeProject(p))).toEqual(p)
  })
  it('分离后原声只响一次，联动切分、拖移和双边修剪可重连', () => {
    let { p, clipId, trackId } = sample()
    const before = mix(p)
    const detached = detachAudio(p, clipId)
    expect(mix(p)).toEqual(before)
    expect(evaluate(p, 0).map((l) => l.gain)).toEqual([1, 0])
    const ids = split(p, [], trackId, T)
    expect(ids).toHaveLength(2)
    expect(findClip(p, ids[1])!.clip.linkId).toBe(findClip(p, ids[0])!.clip.linkId)
    expect(findClip(p, ids[1])!.clip.linkId).not.toBe(mainTrack(p).clips[0].linkId)
    moveSelected(p, [ids[0]], ids[0], trackId, 2 * T)
    trimLinked(p, ids[0], 'left', 2 * T + f)
    trimLinked(p, ids[0], 'right', 4 * T - f)
    const video = findClip(p, ids[0])!.clip,
      audio = findClip(p, ids[1])!.clip
    expect([audio.start, audio.duration, audio.sourceIn]).toEqual([2 * T + f, 2 * T - 2 * f, 2 * T + f])
    expect(video.sourceIn).toBe(audio.sourceIn)
    const cut = mix(p)
    reattachAudio(p, detached.clipId)
    expect(findClip(p, detached.clipId)).toBeUndefined()
    expect(mix(p)).toEqual(cut)
    checkProject(p)
  })
  it('锁轨冲突使事务全部撤回，解除联动后允许声音独立拖动', () => {
    let { p, clipId, trackId } = sample()
    const h = new History(),
      audio = detachAudio(p, clipId)
    toggleTrack(p, audio.trackId, 'locked')
    const before = writeProject(p)
    expect(() => h.commit(p, '拖动', (q) => moveSelected(q, [clipId], clipId, trackId, 2 * T))).toThrow(
      '锁定',
    )
    expect(() =>
      h.commit(p, '修边', (q) => {
        trimLinked(q, clipId, 'right', 2 * T)
      }),
    ).toThrow('锁定')
    expect(() => h.commit(p, '删除', (q) => erase(q, [clipId], true))).toThrow('锁定')
    expect(writeProject(p)).toBe(before)
    toggleTrack(p, audio.trackId, 'locked')
    setLinked(p, [audio.clipId], false)
    moveSelected(p, [audio.clipId], audio.clipId, audio.trackId, T)
    expect(findClip(p, audio.clipId)?.clip.start).toBe(T)
    expect(mainTrack(p).clips[0].start).toBe(0)
  })
  it('剪贴重新分配引用关系，波纹删除、移动与历史往返', () => {
    let { p, clipId, trackId } = sample()
    const h = new History(),
      audio = detachAudio(p, clipId)
    const group = copySelection(p, [clipId], trackId)
    expect(group.items).toHaveLength(2)
    const original = writeProject(p)
    for (let i = 1; i <= 6; i++)
      p = h.commit(p, '粘贴', (q) => {
        pasteSelection(q, group, trackId, 3 * i * T)
      })
    const pairs = mainTrack(p).clips.map((c) => c.pairId)
    expect(new Set(pairs).size).toBe(7)
    p = h.commit(p, '平移', (q) => moveSelected(q, [clipId], clipId, trackId, 21 * T))
    expect(findClip(p, audio.clipId)?.clip.start).toBe(21 * T)
    p = h.undo(p)
    for (let i = 0; i < 6; i++) p = h.commit(p, '波纹', (q) => erase(q, [mainTrack(q).clips[1].id], true))
    expect(writeProject(p)).toBe(original)
    for (let i = 0; i < 12; i++) p = h.undo(p)
    expect(writeProject(p)).toBe(original)
    expect(snapPoint([T], T - 5 * 2400, T, 100, f).time).toBe(T)
    expect(snapPoint([T], T - 5 * 2400, T, 100, f, false).time).not.toBe(T)
  })
})
