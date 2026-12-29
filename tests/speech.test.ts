import { expect, it } from 'vitest'
import { type Asset, newProject, newClip, mainTrack } from '../src/core/project'
import { detachAudio, addTrack } from '../src/core/tracks'
import { speechCues, type SpeechResult } from '../src/core/speech'
import { frame, T, rates } from '../src/core/time'
import { speechPlan } from '../src/render/speech'
import { buildPlan } from '../src/render/plan'
import { modelOrder, recommendedModel, preferredModel, type ModelCatalog } from '../src/adapters/speech'
import models from '../scripts/speech-models.json'

it('桌面模型选项与离线校验清单一致，不会把其它量化版识别成推荐文件', () => {
  expect([...modelOrder].sort()).toEqual(models.map((m) => m.name).sort())
  expect(modelOrder[0]).toBe(recommendedModel)
  expect(new Set(models.map((m) => m.bytes)).size).toBe(models.length)
  for (const model of models) {
    expect(model.ggml).toMatch(/^[0-9a-f]{64}$/)
    expect(model.openai).toMatch(/^[0-9a-f]{64}$/)
    if (model.converted) expect(model.converted).toMatch(/^[0-9a-f]{64}$/)
  }
})

const source: Asset = {
  id: 'v',
  name: 'take',
  uri: '/take.mp4',
  kind: 'video',
  duration: 2700 * T,
  channels: 2,
  bytes: 2345,
  width: 1920,
  height: 1080,
  nominalFPS: 30,
  timescale: 30000,
  timeBase: '1/30000',
  codec: 'h264',
  audioCodec: 'aac',
  sampleRate: 48000,
  fingerprint: 'v1',
  modified: 12,
  rotation: 0,
  hasAlpha: false,
  vfr: false,
}
const setup = () => {
  const p = newProject()
  p.assets.push(source)
  const v = mainTrack(p)
  const clip = newClip(source, T, 30, 3 * T, 6 * T)
  v.clips.push(clip)
  return { p, v, clip }
}
it('只取选中片段或指定轨道的实际原声，分离后不重复，不把音乐传给人声模型', () => {
  const { p, v, clip } = setup()
  const music = { ...source, id: 'music', uri: '/bed.mp3', kind: 'audio' as const }
  p.assets.push(music)
  const t = addTrack(p, 'audio')
  t.clips.push(newClip(music, 0, 30, 0, 20 * T))
  const { trackId, clipId } = detachAudio(p, clip.id)
  const voice = p.tracks.find((t) => t.id === trackId)!
  const scope = { source: 'selection', clips: [clip.id] } as const
  const selected = speechPlan(p, { source: scope.source, clips: [...scope.clips] })
  expect(selected.sources.map((s) => s.path)).toEqual([source.uri])
  expect(selected.windows[0].pieces[0].audio).toEqual([
    { source: 0, start: 0, duration: 6 * T, sourceIn: 3 * T },
  ])
  expect(speechPlan(p, { source: 'track', track: v.id })).toEqual(selected)
  expect(speechPlan(p, { source: 'selection', clips: [clip.id, clipId] })).toEqual(selected)
  clip.duration = 2 * T
  expect(speechPlan(p, { source: 'selection', clips: [clip.id] }).windows[0].duration).toBe(2 * T)
  t.solo = true
  expect(speechPlan(p, { source: 'mix' }).sources).toHaveLength(1)
  expect(() => speechPlan(p, { source: 'track', track: v.id })).toThrow(/独听/)
  t.solo = false
  voice.mute = true
  expect(() => speechPlan(p, { source: 'selection', clips: [clip.id] })).toThrow(/静音/)
  voice.mute = false
  voice.clips[0].mute = true
  t.mute = true
  expect(() => speechPlan(p, { source: 'mix' })).toThrow()
})
it('范围内的倒放、变速、关键帧和淡入参数逐项等于同区间导出', () => {
  const { p, clip } = setup()
  Object.assign(clip, {
    speed: [2, 1],
    reverse: true,
    fadeIn: 2 * T,
    keys: {
      gain: [
        { time: 0, value: -8 },
        { time: 4 * T, value: -1 },
      ],
    },
  })
  const range = { start: 2 * T, end: 5 * T }
  const movie = buildPlan(p, { width: 1920, height: 1080, fps: 30, range, bitrate: 8000, hardware: false })
  const plan = speechPlan(p, { source: 'mix', range })
  expect(plan.windows[0].start).toBe(range.start)
  expect(plan.windows[0].pieces[0].audio).toEqual(movie.audio)
  expect(movie.audio[0]).toMatchObject({
    sourceIn: 7 * T,
    tempo: { reverse: true, input: 6 * T },
    mix: { offset: T },
  })
  clip.freezeAt = T
  expect(() => speechPlan(p, { source: 'mix' })).toThrow()
})
it('时间线留空、长录音上下文和密集切点均保留绝对时码', () => {
  const { p, v, clip } = setup()
  clip.duration = 1250 * T
  let windows = speechPlan(p, { source: 'mix' }).windows
  expect(windows).toHaveLength(3)
  expect(windows[0].duration).toBe(600 * T)
  expect(windows[1].start).toBe(windows[0].keep.end - T)
  expect(windows[0].keep.end).toBe(windows[1].keep.start)
  expect(windows.at(-1)?.keep.end).toBe(1251 * T)
  v.clips = Array.from({ length: 500 }, (_, i) =>
    newClip(source, i * frame(30), 30, i * 2 * frame(30), frame(30)),
  )
  v.clips.push(newClip(source, 100 * T, 30, 0, 4 * T))
  windows = speechPlan(p, { source: 'mix' }).windows
  expect(windows.length).toBe(2)
  expect(windows[0].pieces.every((c) => c.audio.length <= 64)).toBe(true)
  expect(windows[0].pieces.reduce((n, p) => n + p.duration, 0)).toBe(500 * frame(30))
  expect(windows[1].start).toBe(100 * T)
})
const opts = { maxChars: 16, keepPunctuation: true, splitPauses: true }
it.each(rates)('按 %i fps 保留两段真实停顿，边界不相撞', (fps) => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 10 * T, end: 15 * T },
    voiced: [
      [10 * T, 12 * T],
      [13 * T, 15 * T],
    ],
    phrases: [
      {
        text: '你好，世界！',
        start: 10 * T,
        end: 15 * T,
        tokens: [
          ['你好', 10 * T, 11 * T],
          ['，', 11 * T, 12 * T],
          ['世界！', 13 * T, 15 * T],
        ],
        confidence: 0.84,
      },
    ],
  }
  const cues = speechCues([data], fps, opts)
  expect(cues).toMatchObject([
    { content: '你好，', start: 10 * T, end: 12 * T },
    { content: '世界！', start: 13 * T, end: 15 * T },
  ])
  expect(
    speechCues([data], fps, { ...opts, keepPunctuation: false, splitPauses: false }).map((c) => c.content),
  ).toEqual(['你好世界'])
  data.keep.start += 200
  data.keep.end -= 100
  for (const c of speechCues([data], fps, opts)) {
    expect(c.end % frame(fps)).toBe(0)
    expect(c.start % frame(fps)).toBe(0)
    expect(c.start).toBeGreaterThanOrEqual(data.keep.start)
    expect(c.end).toBeLessThanOrEqual(data.keep.end)
  }
})
it('句长、标点、无词级时码回退及重叠识别窗只提交一次', () => {
  const words = '明天见。新镜头要留在结尾！The river is wide and quiet.'
  const data: SpeechResult = {
    language: 'auto',
    keep: { start: 0, end: 9 * T },
    voiced: [[0, 9 * T]],
    phrases: [{ text: words, start: 0, end: 9 * T, tokens: [], confidence: 0.7 }],
  }
  const result = speechCues([data], 30, { ...opts, maxChars: 8 })
  expect(
    result
      .map((v) => v.content)
      .join('')
      .replaceAll(' ', ''),
  ).toBe(words.replaceAll(' ', ''))
  expect(result[0].content).toBe('明天见。')
  const extended = speechCues(
    [
      { ...data, keep: { start: 0, end: 4 * T } },
      { ...data, keep: { start: 4 * T, end: 9 * T } },
    ],
    30,
    opts,
  )
  expect(
    extended
      .map((v) => v.content)
      .join('')
      .replaceAll(' ', ''),
  ).toBe(words.replaceAll(' ', ''))
  expect(speechCues([{ ...data, voiced: [] }], 30, opts)).toEqual([])
})

it('分词靠前于能量波谷，保留完整词与小数点', () => {
  const text = '做数据分析,再检查3.5秒处'
  const phrase = { text, start: 0, end: 6 * T, confidence: 0.7, tokens: [] }
  const result = speechCues(
    [
      {
        language: 'zh',
        voiced: [
          [0, 1.68 * T],
          [2.12 * T, 6 * T],
        ],
        keep: { start: 0, end: 6 * T },
        phrases: [phrase],
      },
    ],
    30,
    opts,
  )
  expect(result.map((c) => c.content)).toEqual(['做数据分析，', '再检查3.5秒处'])
})

it.each(rates)('在 %i fps 用实际停顿校正相邻推理片段的分界，不重复切出很短的词', (fps) => {
  // The decoder rounds the sentence boundary to four seconds; the speaker
  // finishes later. The onset after the pause belongs to the whole next word.
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 9 * T },
    voiced: [
      [0, 4.36 * T],
      [4.54 * T, 9 * T],
    ],
    phrases: [
      { text: '讲解到此结束。', start: 0, end: 4 * T, tokens: [], confidence: 0.8 },
      { text: '广州市明天还有活动，', start: 4 * T, end: 9 * T, tokens: [], confidence: 0.9 },
    ],
  }
  const lines = speechCues([data], fps, opts)
  expect(lines.map((v) => v.content)).toEqual(['讲解到此结束。', '广州市明天还有活动，'])
  const step = frame(fps)
  expect(lines[0].end).toBe(Math.round((4.36 * T) / step) * step)
  expect(lines[1].start).toBe(Math.round((4.54 * T) / step) * step)
  expect(lines[1].confidence).toBe(0.9)
  expect(speechCues([data], fps, { ...opts, splitPauses: false })[1].start).toBe(4 * T)
})

it('保留短答、真实空隙和原始模型时码，只有相邻句子的边界能吸附停顿', () => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 6 * T },
    voiced: [
      [0, 3 * T],
      [3.2 * T, 3.55 * T],
      [5 * T, 6 * T],
    ],
    phrases: [
      { text: '在这里吗？', start: 0, end: 3 * T, tokens: [], confidence: 0.9 },
      { text: '嗯。', start: 3.2 * T, end: 3.55 * T, tokens: [], confidence: 0.7 },
      { text: '好了。', start: 5 * T, end: 6 * T, tokens: [], confidence: 0.8 },
    ],
  }
  const original = structuredClone(data)
  const cues = speechCues([data], 60, opts)
  expect(cues.map((v) => [v.start / T, v.end / T, v.content])).toEqual([
    [0, 3, '在这里吗？'],
    [3.2, 3.55, '嗯。'],
    [5, 6, '好了。'],
  ])
  expect(data).toEqual(original)
})
it.each([8, 13, 18, 26])('超出 %i 字的句子分配到多条字幕，不让结尾的一个词单独闪过', (maxChars) => {
  const text = '春夏秋冬山川湖海天地日月金木水火东西南北古今风雨青山绿水'.slice(0, maxChars + 1)
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 6 * T },
    voiced: [[0, 6 * T]],
    phrases: [{ text, start: 0, end: 6 * T, tokens: [], confidence: 0.8 }],
  }
  const cues = speechCues([data], 30, { ...opts, maxChars })
  expect(cues).toHaveLength(2)
  expect(cues.map((c) => c.content).join('')).toBe(text)
  for (const c of cues) {
    expect(c.content.length).toBeLessThanOrEqual(maxChars)
    expect(c.end - c.start).toBeGreaterThan(T)
  }
})
it('真实停顿先匹配附近的标点，保留词级时码与整句文本', () => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 12 * T },
    voiced: [
      [0, 4.36 * T],
      [4.52 * T, 9.02 * T],
      [9.16 * T, 12 * T],
    ],
    phrases: [
      { text: '前一句。', start: 0, end: 4 * T, tokens: [], confidence: 0.9 },
      {
        text: '选择目标请确认,再检查画面。',
        start: 4 * T,
        end: 12 * T,
        confidence: 0.8,
        tokens: [
          ['选择目标请', 4 * T, 8.28 * T],
          ['确认', 8.63 * T, 9 * T],
          [',', 9.05 * T, 9.46 * T],
          ['再检查画面。', 9.46 * T, 12 * T],
        ],
      },
    ],
  }
  const before = structuredClone(data)
  const cues = speechCues([data], 30, opts)
  expect(cues.map((v) => v.content)).toEqual(['前一句。', '选择目标请确认，', '再检查画面。'])
  expect(cues.map((v) => v.start / 8000)).toEqual([0, 136, 275])
  expect(data).toEqual(before)
})

it('长句中标点略早于停顿时，不把下一句的开头提前到上一屏', () => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 16 * T },
    voiced: [
      [0, 5 * T],
      [5.2 * T, 13 * T],
      [13.2 * T, 16 * T],
    ],
    phrases: [
      {
        start: 0,
        end: 16 * T,
        tokens: [
          ['我们先整理今天拍摄的素材，', 0, 5 * T],
          ['然后依次对照原片核实每段画面的顺序和起点，', 5 * T, 11.5 * T],
          ['最后', 11.5 * T, 12.7 * T],
          ['检查音轨。', 12.7 * T, 16 * T],
        ],
        text: '我们先整理今天拍摄的素材，然后依次对照原片核实每段画面的顺序和起点，最后检查音轨。',
        confidence: 0.91,
      },
    ],
  }
  const cues = speechCues([data], 30, opts)
  expect(cues.at(-1)).toMatchObject({ content: '最后检查音轨。', start: 13.2 * T, end: 16 * T })
  expect(cues.map((c) => c.content).join('')).toBe(data.phrases[0].text)
})

it('相邻整句话的时码越过停顿时，保留短答并消除句首闪字', () => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 9 * T },
    voiced: [
      [0, 5 * T],
      [5.2 * T, 9 * T],
    ],
    phrases: [
      { text: '今天的任务完成了。', start: 0, end: 4.3 * T, confidence: 0.9, tokens: [] },
      { text: '接着，我们看看明天的计划。', start: 4.7 * T, end: 9 * T, confidence: 0.9, tokens: [] },
    ],
  }
  const cues = speechCues([data], 30, opts)
  expect(cues.map((c) => c.content)).toEqual(data.phrases.map((p) => p.text))
  expect(cues[1].start).toBe(5.2 * T)
  expect(cues[0].end).toBeLessThanOrEqual(5 * T)
})

it('去除窗口结尾挤在半秒内的整段重复，保留真实复读、不同结尾与短答', () => {
  const test = (first: string, second: string, duration: number, last = second) => {
    const end = 10 * T + duration * T
    const data: SpeechResult = {
      language: 'zh',
      keep: { start: 0, end },
      voiced: [[0, end]],
      phrases: [
        { text: first, start: 0, end: 5 * T, tokens: [], confidence: 0.86 },
        { text: second, start: 5 * T, end: 9.9 * T, tokens: [], confidence: 0.89 },
        { text: first, start: 10 * T, end: 10 * T + (duration * T) / 2, tokens: [], confidence: 0.88 },
        { text: last, start: 10 * T + (duration * T) / 2, end, tokens: [], confidence: 0.88 },
      ],
    }
    const original = structuredClone(data)
    const cues = speechCues([data], 30, opts)
    expect(data).toEqual(original)
    return cues.map((c) => c.content).join('')
  }
  const a = '河面上的船只已经靠岸。',
    b = '下一趟摆渡船在半小时后出发。'
  expect(test(a, b, 0.4)).toBe(a + b)
  expect(test(a, b, 9)).toBe(a + b + a + b)
  expect(test(a, b, 0.4, '再见。')).toBe(a + b + a + '再见。')
  expect(test('嗯。', '好。', 0.4)).toBe('嗯。好。嗯。好。')
})

it('前后素材在没有静音的切点交接，按切点对齐相邻分句，关闭自动分句时保留整段', () => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 6 * T },
    voiced: [
      [0, 3 * T],
      [3 * T, 6 * T],
    ],
    phrases: [{ text: '山谷里起雾，列车驶出隧道。', start: 0, end: 6 * T, confidence: 0.94, tokens: [] }],
  }
  const cues = speechCues([data], 30, opts)
  expect(cues.map((c) => [c.content, c.start, c.end])).toEqual([
    ['山谷里起雾，', 0, 3 * T],
    ['列车驶出隧道。', 3 * T, 6 * T],
  ])
  expect(speechCues([data], 30, { ...opts, splitPauses: false })).toHaveLength(1)
})

it('无标点录音在剪辑处对齐整词，短促的词时码不会拖走下句开头', () => {
  const data: SpeechResult = {
    language: 'zh',
    keep: { start: 0, end: 8 * T },
    voiced: [
      [0, 4 * T],
      [4 * T, 8 * T],
    ],
    phrases: [
      {
        text: '打开文件导入视频',
        start: 0,
        end: 8 * T,
        confidence: 0.9,
        tokens: [
          ['打开文件', 0, 3 * T],
          ['导入', 3 * T, 4 * T],
          ['视频', 4 * T, 8 * T],
        ],
      },
    ],
  }
  const cues = speechCues([data], 30, opts)
  expect(cues.map((c) => [c.content, c.start, c.end])).toEqual([
    ['打开文件', 0, 4 * T],
    ['导入视频', 4 * T, 8 * T],
  ])
})

it('内置模型可直接使用，尊重既有轻量偏好和已有的本地引用', () => {
  const catalog: ModelCatalog = {
    engine: true,
    models: [
      { name: recommendedModel, bytes: 574041195, bundled: true, available: true },
      { name: 'tiny', bytes: 77691713, bundled: false, available: false },
      { name: 'base', bytes: 147951465, bundled: false, available: false },
    ],
  }
  expect(preferredModel(catalog)).toBe(recommendedModel)
  Object.assign(catalog.models[1], { filename: 'tiny.bin', available: true })
  expect(preferredModel(catalog)).toBe('tiny')
  expect(preferredModel(catalog, recommendedModel)).toBe(recommendedModel)
  expect(preferredModel(catalog, 'tiny')).toBe('tiny')
  expect(preferredModel(catalog, 'base')).toBe('tiny')
  expect(preferredModel(catalog, 'invalid')).toBe('tiny')
  Object.assign(catalog.models[1], { available: false, problem: 'missing' })
  expect(preferredModel(catalog, 'tiny')).toBe(recommendedModel)
  catalog.models[0].bundled = false
  catalog.models[0].available = false
  expect(preferredModel(catalog)).toBe('tiny')
  catalog.models[1].problem = null
  catalog.models[1].filename = null
  expect(preferredModel(catalog)).toBe(recommendedModel)
})
