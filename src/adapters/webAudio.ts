import { sampleRate } from '../core/time'

// Browser playback and waveform analysis both use 48 kHz PCM. Only keep recent
// buffers alive here. A live playback node can still own a larger buffer.
const recent = new Map<Blob, AudioBuffer>()
const pending = new WeakMap<Blob, Promise<AudioBuffer>>()
const available = new WeakMap<Blob, WeakRef<AudioBuffer>>()
const budget = 128 * 1024 * 1024
let bytes = 0

function touch(file: Blob, buffer: AudioBuffer) {
  const size = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT
  if (size > budget) return
  if (!recent.delete(file)) bytes += size
  recent.set(file, buffer)
  while (bytes > budget || recent.size > 4) {
    const oldest = recent.keys().next().value
    if (!oldest) break
    evict(oldest)
  }
}

function evict(file: Blob) {
  const data = recent.get(file)
  if (data) {
    bytes -= data.length * data.numberOfChannels * Float32Array.BYTES_PER_ELEMENT
    recent.delete(file)
  }
}

export function releaseAudio(file: Blob) {
  evict(file)
  pending.delete(file)
  available.delete(file)
}

export function webAudio(file: Blob) {
  const hit = recent.get(file) ?? available.get(file)?.deref()
  if (hit) {
    touch(file, hit)
    return Promise.resolve(hit)
  }
  const current = pending.get(file)
  if (current) return current
  const read = file
    .arrayBuffer()
    .then((data) => new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(data))
  pending.set(file, read)
  read.then(
    (buffer) => {
      if (pending.get(file) !== read) return
      pending.delete(file)
      available.set(file, new WeakRef(buffer))
      touch(file, buffer)
    },
    () => {
      if (pending.get(file) === read) pending.delete(file)
    },
  )
  return read
}
