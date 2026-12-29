import type { Movie } from 'mp4box'

type Read = (at: number, bytes: number) => Promise<ArrayBuffer>
const limit = 16 * 1024 * 1024
const invalid = () => Error('无法读取影片索引，请使用通用解码器')

// Only inspect container headers and the bounded movie metadata. In particular,
// never search the compressed sample payload for four-character box names.
function box(header: DataView, offset: number, remaining: number) {
  if (remaining < 8 || offset + 8 > header.byteLength) throw invalid()
  const tag = String.fromCharCode(...new Uint8Array(header.buffer, header.byteOffset + offset + 4, 4))
  const code = header.getUint32(offset)
  const prefix = code === 1 ? 16 : 8
  if (offset + prefix > header.byteLength) throw invalid()
  const length = code === 1 ? Number(header.getBigUint64(offset + 8)) : code || remaining
  if (!Number.isSafeInteger(length) || length < prefix || length > remaining) throw invalid()
  return { tag, length, prefix }
}

// MP4Box expands a constant-size stsz to an array, then constructs one JS
// object per sample on every track, even with extraction off. PCM can have
// 48,000 entries per second. Omit those entries in the private index copy.
// Keep real stream descriptors and offsets. Audio data and duration are read
// independently by FFmpeg/Web Audio and the media element.
function projectTables(movie: DataView) {
  let visited = 0
  let entries = 0
  const descend = ['moov', 'trak', 'mdia', 'minf', 'stbl']
  function visit(start: number, end: number, depth: number, audio: boolean) {
    for (let at = start; at < end;) {
      if (++visited > 16384) throw invalid()
      const { tag, length, prefix } = box(movie, at, end - at)
      const payload = at + prefix
      if (tag === descend[depth]) {
        visit(payload, at + length, depth + 1, audio)
      } else if (depth === 3 && tag === 'hdlr' && length >= prefix + 12) {
        audio = movie.getUint32(payload + 8) === 0x736f756e // soun
      } else if (depth === 5 && (tag === 'stsz' || tag === 'stz2')) {
        if (length < prefix + 12) throw invalid()
        const count = movie.getUint32(payload + 8)
        if (audio && tag === 'stsz' && movie.getUint32(payload + 4) > 0) {
          movie.setUint32(payload + 8, 0)
        } else {
          entries += count
          if (entries > 900000) throw invalid()
        }
      }
      at += length
    }
  }
  visit(0, movie.byteLength, 0, false)
}

/** Build the index from the real ftyp and moov. Sample/chunk offsets still
 * address the original file. Configuration records address this header. */
export async function movieIndex(size: number, read: Read) {
  if (!Number.isSafeInteger(size) || size < 16) throw invalid()
  let start = -1
  let page = new ArrayBuffer(0)
  const part = async (at: number, count: number) => {
    if (start < 0 || at < start || at + count > start + page.byteLength) {
      const length = Math.min(size - at, Math.max(65536, count))
      if (length <= 0 || length > limit) throw invalid()
      page = await read(at, length)
      start = at
      if (page.byteLength !== length) throw invalid()
    }
    return new Uint8Array(page, at - start, count)
  }
  let ftyp: Uint8Array | undefined
  let header: ArrayBuffer | undefined
  let at = 0
  for (let i = 0; i < 48 && at < size; i++) {
    const prefix = await part(at, Math.min(16, size - at))
    const { tag, length } = box(
      new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength),
      0,
      size - at,
    )
    if (tag === 'ftyp' && length <= 65536) ftyp = await part(at, length)
    if (tag === 'moov') {
      if (!ftyp || ftyp.length + length > limit) throw invalid()
      header = new ArrayBuffer(ftyp.length + length)
      const data = new Uint8Array(header)
      data.set(ftyp)
      data.set(await part(at, length), ftyp.length)
      projectTables(new DataView(header, ftyp.length))
      break
    }
    at += length
  }
  if (!header) throw invalid()
  const { createFile, MP4BoxBuffer } = await import('mp4box')
  const reader = createFile(false)
  let movie: Movie | undefined
  reader.onReady = (value) => {
    movie = value
  }
  reader.appendBuffer(MP4BoxBuffer.fromArrayBuffer(header, 0))
  if (!movie) throw invalid()
  return { reader, movie: movie as Movie, header }
}
