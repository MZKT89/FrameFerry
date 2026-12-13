import type { Tempo } from '../core/source'
import { clamp, T } from '../core/time'

/** Browser-only time-domain overlap/add. The stereo pair shares the alignment
 * of the loudest channel so that the spatial image stays stable. */
export function overlapAdd(input: Float32Array[], output: Float32Array[], rate: number) {
  const length = input[0].length,
    frames = output[0].length
  const hop = Math.max(16, Math.min(768, Math.floor(length / 4)))
  const radius = Math.min(320, Math.floor(hop / 2))
  const window = hop * 2
  const mono = input.length === 1 ? input[0] : null
  for (let start = 0; start < frames; start += hop) {
    const desired = clamp(Math.round(start * rate), 0, Math.max(0, length - window))
    let source = desired
    if (start > 0) {
      let best = -Infinity
      let strongest = 0
      if (!mono) {
        const energies = output.map((ch) => {
          let sum = 0
          for (let i = 0; i < hop && start + i < frames; i += 6) sum += ch[start + i] ** 2
          return sum
        })
        strongest = energies.indexOf(Math.max(...energies))
      }
      const signal = input[strongest],
        prev = output[strongest]
      const score = (offset: number) => {
        let sum = 0,
          energy = 1e-9
        for (let i = 0; i < hop && start + i < frames && offset + i < length; i += 6) {
          const sample = signal[i + offset]
          energy += sample * sample
          sum += prev[i + start] * sample
        }
        const value = sum / Math.sqrt(energy) - 0.000001 * Math.abs(offset - desired)
        if (value > best) {
          best = value
          source = offset
        }
      }
      const low = Math.max(0, desired - radius),
        high = Math.min(length - hop, desired + radius)
      for (let n = low; n <= high; n += 4) score(n)
      const coarse = source
      for (let n = Math.max(low, coarse - 3); n <= Math.min(high, coarse + 3); n++) score(n)
    }
    for (let ch = 0; ch < input.length; ch++) {
      const a = input[ch],
        out = output[ch]
      for (let i = 0; i < window && i + start < frames && source + i < length; i++) {
        const mix = start && i < hop ? i / hop : 1
        out[i + start] = out[i + start] * (1 - mix) + a[source + i] * mix
      }
    }
  }
}
export function processTempo(
  ctx: AudioContext,
  data: AudioBuffer,
  sourceIn: number,
  duration: number,
  tempo?: Tempo,
) {
  if (!tempo) return { buffer: data, offset: sourceIn / T, rate: 1 }
  const rate = tempo.speed[0] / tempo.speed[1]
  if (!tempo.reverse && !tempo.preservePitch) return { buffer: data, offset: sourceIn / T, rate }
  const n = channels(data),
    sr = data.sampleRate
  const from = Math.round((sourceIn / T) * sr),
    length = Math.max(1, Math.round((tempo.input / T) * sr))
  const input = Array.from({ length: n }, (_, i) => {
    const ch = data.getChannelData(i).slice(from, from + length)
    return tempo.reverse ? ch.reverse() : ch
  })
  const keep = rate !== 1 && tempo.preservePitch
  const size = keep ? Math.max(1, Math.round((duration / T) * sr)) : length
  const target = ctx.createBuffer(n, size, sr)
  const output = Array.from({ length: n }, (_, i) => target.getChannelData(i))
  if (keep) overlapAdd(input, output, rate)
  else output.forEach((arr, i) => arr.set(input[i]))
  return { buffer: target, offset: 0, rate: keep ? 1 : rate }
}
function channels(data: AudioBuffer) {
  return Math.min(2, data.numberOfChannels)
}
