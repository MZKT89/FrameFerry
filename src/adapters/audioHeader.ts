// decodeAudioData resamples to the context's rate. Inspect source headers first,
// without reading an entire recording into the browser's audio decoder.
const probeBytes = 128 * 1024
const rates = [44100, 48000, 32000]
const mpeg1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const mpeg2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]

function wave(data: DataView) {
  if (data.byteLength < 12 || data.getUint32(8) !== 0x57415645) return // WAVE
  const riff = data.getUint32(0)
  const le = riff !== 0x52494658 // RIFX
  if (le && riff !== 0x52494646 && riff !== 0x52463634) return // RIFF / RF64
  for (let pos = 12; pos + 8 <= data.byteLength;) {
    const size = data.getUint32(pos + 4, le)
    if (data.getUint32(pos) === 0x666d7420) {
      // fmt
      if (size < 16 || pos + 24 > data.byteLength) return
      const format = data.getUint16(pos + 8, le)
      const channels = data.getUint16(pos + 10, le)
      const sampleRate = data.getUint32(pos + 12, le)
      if (!channels || channels > 1024 || !sampleRate || sampleRate > 768000) return
      return { channels, sampleRate, audioCodec: format === 1 || format === 3 ? 'pcm' : 'wav' }
    }
    pos += 8 + size + (size & 1)
  }
}

function layer3(bytes: Uint8Array, i: number) {
  if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe6) !== 0xe2) return
  const version = (bytes[i + 1] >> 3) & 3
  if (version === 1) return
  const base = rates[(bytes[i + 2] >> 2) & 3]
  const bitrate = (version === 3 ? mpeg1 : mpeg2)[bytes[i + 2] >> 4]
  if (!base || !bitrate) return
  const sampleRate = base / (version === 3 ? 1 : version === 2 ? 2 : 4)
  const size =
    Math.floor(((version === 3 ? 144000 : 72000) * bitrate) / sampleRate) + ((bytes[i + 2] >> 1) & 1)
  return { sampleRate, size, channels: bytes[i + 3] >> 6 === 3 ? 1 : 2 }
}

export async function audioHeader(file: Blob) {
  let bytes = new Uint8Array(await file.slice(0, probeBytes).arrayBuffer())
  const wav = wave(new DataView(bytes.buffer))
  if (wav) return wav
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    // Skip ID3v2 metadata, including large cover art. The size uses seven bits per byte.
    const length = bytes.subarray(6, 10)
    if (length.some((v) => v >= 128)) return
    const offset = 10 + length.reduce((n, v) => n * 128 + v, 0)
    if (offset >= file.size) return
    bytes =
      offset + 4096 <= bytes.length
        ? bytes.subarray(offset)
        : new Uint8Array(await file.slice(offset, offset + probeBytes).arrayBuffer())
  }
  // Require a second header at the calculated frame boundary to avoid false sync.
  for (let i = 0; i + 4 <= bytes.length; i++) {
    if (bytes[i] !== 0xff) continue
    const first = layer3(bytes, i)
    if (!first || i + first.size + 4 > bytes.length) continue
    const { sampleRate, channels } = first
    if (layer3(bytes, i + first.size)?.sampleRate === sampleRate)
      return { sampleRate, channels, audioCodec: 'mp3' }
  }
}
