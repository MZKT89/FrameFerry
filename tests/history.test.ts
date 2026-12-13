import { it, expect } from 'vitest'
import { History } from '../src/core/history'
import { newProject, mainTrack, writeProject, readProject } from '../src/core/project'
import { insertMedia, trim } from '../src/core/edit'
import { evaluate } from '../src/render/evaluate'
import { T } from '../src/core/time'

it('50 次编辑、撤销、重做、存档、分叉的文档和求值一致', () => {
  let p = newProject()
  p.assets.push({
    id: 'x',
    name: 'one',
    kind: 'video',
    uri: 'one.mp4',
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
    fingerprint: '1',
    rotation: 0,
    timeBase: '1/15360',
    vfr: false,
    hasAlpha: false,
  })
  const { clipId } = insertMedia(p, p.assets[0])
  const history = new History()
  const versions = [writeProject(p)]
  for (let i = 1; i <= 50; i++) {
    p = history.commit(p, '修边 ' + i, (d) => trim(d, clipId, 'left', i * 8000))
    expect(mainTrack(p).clips[0].sourceIn).toBe(i * 8000)
    const copy = readProject(writeProject(p))
    expect(evaluate(copy, 3 * T)).toEqual(evaluate(p, 3 * T))
    versions.push(writeProject(p))
    if (i === 25) history.markSaved()
  }
  for (let i = 49; i >= 0; i--) {
    p = history.undo(p)
    expect(writeProject(p)).toBe(versions[i])
    expect(history.dirty).toBe(i !== 25)
  }
  expect(history.undoName).toBeUndefined()
  for (let i = 1; i <= 50; i++) {
    p = history.redo(p)
    expect(writeProject(p)).toBe(versions[i])
    expect(history.dirty).toBe(i !== 25)
  }
  p = history.undo(p)
  p = history.commit(p, '新分支', (d) => {
    d.name = '分支'
  })
  expect(history.redoName).toBeUndefined()
  expect(history.redo(p)).toBe(p)
  expect(history.revision).toBe(51)
})
