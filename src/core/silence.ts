import type { Asset, Clip } from './project'
import { spanOf } from './source'
import { T, clamp, down, up, type Range, type Tick } from './time'

export const binTicks = T / 100
export const missingLevel = 255
export interface SilenceOptions {
  threshold: number // dBFS
  minimum: number // milliseconds, measured on the timeline before margins
  keepStart: number
  keepEnd: number
}
export const defaults: SilenceOptions = { threshold: -38, minimum: 400, keepStart: 100, keepEnd: 100 }

export function analysisRange(clip: Clip, asset: Asset) {
  if (clip.assetId !== asset.id || clip.text || asset.kind === 'image') throw Error('请选择视频或音频片段')
  if (!asset.channels) throw Error('这段素材没有音轨')
  if (clip.freezeAt != null) throw Error('定格片段没有可分析的声音')
  const start = clip.sourceIn
  const duration = Math.min(spanOf(clip), asset.duration - start)
  if (duration <= 0) throw Error('片段已超出原片范围，请重新链接')
  return { start, duration }
}

// The desktop reader uses signed 16-bit samples. Quantize on Web Audio too,
// without summing channels into mono. Each step above -120 dBFS is 0.5 dB.
export function channelLevel(channels: Float32Array[], start: number, count: number) {
  if (!count || !channels.length) return missingLevel
  let loudest = 0
  for (const samples of channels) {
    if (start < 0 || start + count > samples.length) return missingLevel
    let sum = 0
    for (let i = start; i < start + count; i++) {
      const v = clamp(Math.round(samples[i] * 32768), -32768, 32767)
      sum += v * v
    }
    if (!Number.isFinite(sum)) return missingLevel
    loudest = Math.max(loudest, sum)
  }
  return loudest ? clamp(Math.ceil(240 + 20 * Math.log10(loudest / count / 32768 ** 2)), 1, 240) : 0
}

export interface SilenceResult {
  ranges: Range[]
  allQuiet: boolean
  incomplete: boolean
  tooMany: boolean
}
export const maxCandidates = 5000
/** Invert the same rational source clock as subSource. Only whole timeline
 * frames completely inside the padded interval are safe to remove. */
export function findSilence(
  clip: Clip,
  duration: Tick,
  levels: Uint8Array,
  step: Tick,
  options: SilenceOptions,
): SilenceResult {
  const { threshold, minimum, keepStart, keepEnd } = options
  if (
    levels.length !== Math.ceil(duration / binTicks) ||
    duration <= 0 ||
    !Number.isSafeInteger(step) ||
    step <= 0
  )
    throw Error('音量数据不完整，请重新分析')
  if (
    ![threshold, minimum, keepStart, keepEnd].every(Number.isFinite) ||
    threshold < -80 ||
    threshold > -6 ||
    minimum < 50 ||
    minimum > 30000 ||
    keepStart < 0 ||
    keepEnd < 0 ||
    keepStart > 5000 ||
    keepEnd > 5000
  )
    throw Error('请检查静音阈值、最短时长和留白')
  const thresholdLevel = 240 + threshold * 2
  const [n, d] = clip.speed
  const span = spanOf(clip)
  const local = (source: Tick) => clamp((source * d - (clip.phase ?? 0)) / n, 0, clip.duration)
  const ms = T / 1000
  const ranges: Range[] = []
  let from = -1,
    heard = false,
    incomplete = false,
    tooMany = false
  for (let i = 0; i <= levels.length; i++) {
    if (i < levels.length && levels[i] <= thresholdLevel) {
      if (from < 0) from = i * binTicks
      continue
    }
    if (i < levels.length) {
      if (levels[i] === missingLevel) incomplete = true
      else heard = true
    }
    if (from < 0) continue
    const to = Math.min(duration, i * binTicks)
    const left = local(clip.reverse ? span - to : from)
    const right = local(clip.reverse ? span - from : to)
    from = -1
    if (right - left < minimum * ms) continue
    const start = up(clip.start + left + keepStart * ms, step)
    const end = down(clip.start + right - keepEnd * ms, step)
    if (start < end) {
      if (ranges.length === maxCandidates) tooMany = true
      else ranges.push({ start, end })
    }
  }
  if (clip.reverse) ranges.reverse()
  // A threshold above the entire recording must never select the whole clip.
  return { ranges: heard && !tooMany ? ranges : [], allQuiet: !heard, incomplete, tooMany }
}
