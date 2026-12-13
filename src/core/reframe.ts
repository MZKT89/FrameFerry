import { type Project, type Clip, type Sequence, mainTrack } from './project'
import { neutral, property } from './animation'
import { clamp } from './time'

export interface Layout {
  width: number
  height: number
  main: 'keep' | 'fit' | 'fill'
  subtitles: boolean
}
type FitText = (clip: Clip, sequence: Sequence) => void
export const canAlign = (clip: Clip) =>
  clip.text?.role === 'subtitle' &&
  !clip.keys?.x?.length &&
  !clip.keys?.y?.length &&
  !clip.keys?.scale?.length &&
  !clip.keys?.rotation?.length
export function reframe(p: Project, layout: Layout, fitText?: FitText) {
  const { width, height, main, subtitles } = layout
  if (![width, height].every((x) => Number.isInteger(x) && x >= 16 && x <= 8192 && x % 2 === 0))
    throw Error('请选择有效的偶数画幅尺寸')
  const seq = p.sequence
  const ratio = { x: width / seq.width, y: height / seq.height }
  seq.width = width
  seq.height = height
  const base = mainTrack(p)
  for (const track of p.tracks) {
    if (track.kind === 'audio' || track.locked) continue
    for (const c of track.clips) {
      if (track === base && main !== 'keep' && (c.spatial ?? neutral).fit !== main)
        c.spatial = { ...(c.spatial ?? neutral), fit: main }
      for (const axis of ['x', 'y'] as const) {
        const { min, max } = property[axis]
        const resize = (n: number) => clamp(+(n * ratio[axis]).toFixed(6), min, max)
        if (c.values?.[axis] != null) c.values[axis] = resize(c.values[axis]!)
        for (const key of c.keys?.[axis] ?? []) key.value = resize(key.value)
      }
      if (subtitles && canAlign(c)) {
        c.text!.style.lineWidth = Math.min(80, c.text!.style.lineWidth)
        c.values = { ...c.values, x: 0, y: Math.round(height * 0.33) }
        fitText?.(c, seq)
      }
    }
  }
}
