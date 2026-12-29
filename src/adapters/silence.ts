import { Channel, invoke } from '@tauri-apps/api/core'
import type { Asset, Clip } from '../core/project'
import { analysisRange, binTicks, channelLevel, missingLevel } from '../core/silence'
import { sampleRate, sampleStep, seconds } from '../core/time'
import { desktop, hash, resources } from './media'
import { webAudio } from './webAudio'

export interface Analysis {
  levels: Uint8Array
  duration: number
  revision: string
}

function source(asset: Asset) {
  const r = resources.get(asset.id)
  if (!r?.url || r.offline || (!desktop && !r.file)) throw Error('原片已离线，请先重新链接')
  return r
}

export async function checkAudioSource(asset: Asset, expected?: string) {
  const r = source(asset)
  const revision = desktop
    ? await invoke<string>('check_audio_source', { path: asset.uri, key: asset.fingerprint })
    : (await hash(r.file!)) === asset.fingerprint
      ? String(r.file!.lastModified)
      : ''
  if (!revision || (expected != null && expected !== revision) || r !== source(asset))
    throw Error('原片已发生变化，请重新链接并分析')
  return revision
}

async function browserLevels(
  file: File,
  asset: Asset,
  start: number,
  duration: number,
  signal: AbortSignal,
  progress: (fraction: number) => void,
) {
  // OfflineAudioContext decodes a whole file. Bound that allocation separately
  // from the source file size. Native FFmpeg reads only the selected interval.
  if (
    file.size > 150_000_000 ||
    seconds(asset.duration) * sampleRate * Math.max(asset.channels, 2) * 4 > 384 * 1024 ** 2
  )
    throw Error('较长或较大的素材请用桌面版分段分析')
  const audio = await webAudio(file)
  signal.throwIfAborted()
  if (audio.sampleRate !== sampleRate || !audio.numberOfChannels)
    throw Error('无法解码音轨，请在桌面版中重试')
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  const offset = Math.round(start / sampleStep)
  const count = Math.ceil(duration / sampleStep)
  const bin = binTicks / sampleStep
  const levels = new Uint8Array(Math.ceil(count / bin))
  let last = performance.now()
  for (let i = 0; i < levels.length; i++) {
    if (i % 32 === 0 && performance.now() - last > 8) {
      progress(i / levels.length)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      signal.throwIfAborted()
      last = performance.now()
    }
    levels[i] = channelLevel(channels, offset + i * bin, Math.min(bin, count - i * bin))
  }
  return levels
}

export async function analyzeSilence(
  asset: Asset,
  clip: Clip,
  signal: AbortSignal,
  progress: (fraction: number) => void,
): Promise<Analysis> {
  signal.throwIfAborted()
  const { start, duration } = analysisRange(clip, asset)
  const binding = source(asset)
  const revision = await checkAudioSource(asset)
  signal.throwIfAborted()
  let levels: Uint8Array
  if (desktop) {
    const job = crypto.randomUUID()
    const cancel = () => void invoke('cancel_silence', { job }).catch(() => {})
    const channel = new Channel<number>()
    let running = true
    channel.onmessage = (done) => {
      if (!running) return
      if (signal.aborted) cancel()
      else if (done < duration) progress(done / duration)
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const bytes = await invoke<ArrayBuffer>('scan_silence', {
        job,
        request: { path: asset.uri, key: asset.fingerprint, revision, start, duration },
        progress: channel,
      })
      levels = new Uint8Array(bytes)
    } finally {
      running = false
      signal.removeEventListener('abort', cancel)
    }
  } else {
    levels = await browserLevels(binding.file!, asset, start, duration, signal, progress)
  }
  signal.throwIfAborted()
  if (source(asset) !== binding) throw Error('原片已更换，请重新分析')
  if (levels.length !== Math.ceil(duration / binTicks) || levels.every((v) => v === missingLevel))
    throw Error('所选区间没有完整的声音采样，无法生成粗剪建议')
  progress(1)
  signal.throwIfAborted()
  return { levels, duration, revision }
}
