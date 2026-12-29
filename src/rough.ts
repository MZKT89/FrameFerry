import { analyzeSilence, type Analysis } from './adapters/silence'
import { reason } from './adapters/media'
import { defaults, findSilence, type SilenceOptions, type SilenceResult } from './core/silence'
import { endOf, type Clip, type Asset } from './core/project'
import { firstAfter } from './core/rough-cut'
import { clamp, T, up, nearest, type Range } from './core/time'
import type { Transport } from './playback/transport'

export interface ReviewState extends SilenceResult {
  options: SilenceOptions
  audio?: Analysis
  progress: number
  error?: string
  current: number
  excluded: Set<number>
  selected: Range[]
  duration: number
}
const initial = (options = defaults): ReviewState => ({
  options,
  ranges: [],
  current: -1,
  progress: 0,
  excluded: new Set(),
  selected: [],
  duration: 0,
  allQuiet: false,
  incomplete: false,
  tooMany: false,
})

function selection(ranges: Range[], excluded: Set<number>) {
  const selected = ranges.filter((_, i) => !excluded.has(i))
  const duration = selected.reduce((sum, r) => sum + r.end - r.start, 0)
  return { selected, duration, excluded }
}

// Keep manual exclusions on overlapping suggestions as the threshold moves.
function exclusions(skipped: Range[], ranges: Range[], none: boolean) {
  const next = new Set<number>()
  if (!skipped.length && !none) return next
  let j = 0
  for (let i = 0; i < ranges.length; i++) {
    while (j < skipped.length && skipped[j].end <= ranges[i].start) j++
    if (none || (j < skipped.length && skipped[j].start < ranges[i].end)) next.add(i)
  }
  return next
}

/** Transient editor state only. No media, masks or selections enter project JSON. */
export class RoughReview {
  private state = initial()
  private listeners = new Set<() => void>()
  private task?: AbortController
  private held: Range[] = []
  private none = false
  constructor(
    readonly clip: Clip,
    readonly asset: Asset,
    readonly track: string,
    private deck: Transport,
    private reveal: (time: number) => void,
  ) {}
  snapshot = () => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private patch(change: Partial<ReviewState>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach((fn) => fn())
  }
  close() {
    this.task?.abort()
    this.task = undefined
    this.stopAudition()
  }
  private stopAudition() {
    if (this.deck.snapshot().audition) this.deck.pause()
  }
  analyze = async () => {
    this.close()
    const task = (this.task = new AbortController())
    this.state = initial(this.state.options)
    this.patch({})
    try {
      const audio = await analyzeSilence(this.asset, this.clip, task.signal, (progress) => {
        if (!task.signal.aborted) this.patch({ progress })
      })
      if (!task.signal.aborted) this.update(this.state.options, audio)
    } catch (e) {
      if (!task.signal.aborted) this.patch({ error: reason(e) })
    }
  }
  update(options: SilenceOptions, audio = this.state.audio) {
    this.stopAudition()
    if (!audio) {
      this.patch({ options })
      return
    }
    const result = findSilence(this.clip, audio.duration, audio.levels, this.deck.step, options)
    const excluded = exclusions(this.held, result.ranges, this.none)
    const last = this.state.ranges[this.state.current]
    const current = last ? result.ranges.findIndex((r) => r.start < last.end && last.start < r.end) : -1
    this.patch({ ...result, options, audio, current, ...selection(result.ranges, excluded) })
  }
  toggle(index: number) {
    const { ranges } = this.state
    const r = ranges[index]
    if (!r) return
    const excluded = new Set(this.state.excluded)
    if (excluded.delete(index)) {
      if (this.none) this.held = ranges.filter((_, i) => i !== index)
      else this.held = this.held.filter((v) => v.end <= r.start || v.start >= r.end)
    } else {
      excluded.add(index)
      this.held.push(r)
      this.held.sort((a, b) => a.start - b.start)
    }
    this.none = excluded.size === ranges.length
    this.patch(selection(ranges, excluded))
  }
  all(enabled: boolean) {
    const { ranges } = this.state
    this.held = []
    this.none = !enabled
    this.patch(selection(ranges, new Set(enabled ? [] : ranges.keys())))
  }
  retain(blocked: Set<Range>) {
    const { ranges } = this.state
    const excluded = new Set(this.state.excluded)
    ranges.forEach((r, i) => {
      if (blocked.has(r)) excluded.add(i)
    })
    this.held.push(...blocked)
    this.held.sort((a, b) => a.start - b.start)
    this.none = excluded.size === ranges.length
    this.patch(selection(ranges, excluded))
  }
  bound(time: number) {
    return clamp(nearest(time, this.deck.step), this.clip.start, endOf(this.clip) - this.deck.step)
  }
  follow(time: number) {
    const { ranges, current } = this.state
    const i = firstAfter(ranges, time)
    const next = i < ranges.length && ranges[i].start <= time ? i : -1
    if (current !== next) this.patch({ current: next })
    this.reveal(time)
  }
  seek(time: number) {
    const at = this.bound(time)
    this.follow(at)
    void this.deck.seek(at)
  }
  move(delta: 1 | -1, from = this.state.current) {
    const count = this.state.ranges.length
    if (!count) return
    const start = from === -1 && delta === -1 ? 0 : from
    this.locate((start + delta + count) % count)
  }
  locate(index: number, listen = false) {
    const range = this.state.ranges[index]
    if (!range) return
    if (listen && index === this.state.current && this.deck.snapshot().audition) {
      this.stopAudition()
      return
    }
    this.patch({ current: index })
    this.reveal(range.start)
    if (!listen) {
      void this.deck.seek(range.start)
      return
    }
    const { clip, asset } = this
    const margin = up(T * 0.35, this.deck.step)
    const start = clamp(range.start - margin, clip.start, range.start)
    const end = Math.min(endOf(clip), range.end + margin)
    void this.deck.play({
      asset,
      start,
      end,
      clip: {
        ...clip,
        mute: false,
        values: undefined,
        keys: undefined,
        fadeIn: undefined,
        fadeOut: undefined,
      },
    })
  }
}
