import { it, expect, describe } from 'vitest'
import {
  newProject,
  checkProject,
  sequence,
  mainTrack,
  type Asset,
  endOf,
  readProject,
  writeProject,
} from '../src/core/project'
import { insertMedia, split, trim, move, erase } from '../src/core/edit'
import { evaluate } from '../src/render/evaluate'
import { frame, T, mark, rates } from '../src/core/time'
import { History } from '../src/core/history'
export const media = (id: string): Asset => ({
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
})
describe('编辑事务', () => {
  it('选段与全片分割、删除、移动等价', () => {
    const p = newProject('剪辑示例', sequence(640, 360)),
      q = newProject('整段')
    const f = frame(30)
    for (const doc of [p, q]) doc.assets = [media('A'), media('B')]
    for (const [i, a] of p.assets.entries()) {
      const range = mark(
        mark({ start: 0, end: 6 * T }, 'i', (30 + i * 30) * f, 6 * T, f),
        'o',
        (119 + i * 30) * f,
        6 * T,
        f,
      )
      insertMedia(p, a, undefined, undefined, range)
      insertMedia(q, a)
    }
    const t = mainTrack(q)
    for (const s of [1, 4, 8, 11]) split(q, [], t.id, s * T)
    erase(
      q,
      t.clips.filter((c) => ![T, 8 * T].includes(c.start)).map((c) => c.id),
    )
    move(q, t.clips[0].id, t.id, 0)
    move(q, t.clips[1].id, t.id, 3 * T)
    for (let i = 0; i < 180; i++)
      for (const doc of [p, q]) {
        const [l] = evaluate(doc, i * f)
        expect(l.asset.id).toBe(i < 90 ? 'A' : 'B')
        expect(l.sourceTime).toBe((i < 90 ? i + 30 : i - 30) * f)
      }
    expect(evaluate(q, 180 * f)).toHaveLength(0)
  })
  it('有种子的切分和帧级修边往返', () => {
    let seed = 24680
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % n
    }
    for (const fps of rates)
      for (let i = 0; i < 60; i++) {
        const p = newProject('试验', sequence(640, 360, fps)),
          f = frame(fps),
          n = fps * 6
        p.assets = [media('A')]
        const { clipId, trackId } = insertMedia(p, p.assets[0])
        const k = 2 + random(n - 4)
        split(p, [], trackId, k * f)
        let [a, b] = mainTrack(p).clips
        expect(a.duration + b.duration).toBe(n * f)
        expect(b.sourceIn).toBe(k * f)
        expect(endOf(a)).toBe(b.start)
        trim(p, clipId, 'left', random(k) * f)
        expect(a.start).toBe(a.sourceIn)
        trim(p, b.id, 'right', 100 * T)
        expect(endOf(b)).toBe(n * f)
        checkProject(p)
        expect(readProject(writeProject(p))).toEqual(p)
      }
  })
  it('阻止静默重叠，并保留可撤销的上一步', () => {
    let p = newProject()
    p.assets = [media('A')]
    const h = new History()
    p = h.commit(p, '插入', (d) => {
      insertMedia(d, p.assets[0])
    })
    expect(() =>
      h.commit(p, '覆盖', (d) => {
        insertMedia(d, p.assets[0], undefined, T)
      }),
    ).toThrow('已有片段')
    expect(h.undoName).toBe('插入')
    expect(mainTrack(h.undo(p)).clips).toHaveLength(0)
  })
})
