import { down, last, seconds, ticks, type Tick } from '../core/time'

// Leave room for upload and composition before the next display refresh.
// Never lead the audio by more than a quarter of the sequence frame, and
// always observe the real (unshifted) end time, including partial last frames.
export function videoBeat(
  from: Tick,
  step: Tick,
  duration: Tick,
  elapsed: number,
  preview: boolean,
  committed?: Tick,
) {
  const at = from + ticks(elapsed)
  if (at >= duration) return
  const lead = preview ? Math.min(ticks(0.006), step / 4) : 0
  // A late wake must not skip an entire still-current picture only
  // because the following one is inside our upload lead.
  const lookahead = committed != null && at >= committed + step ? 0 : lead
  const time = Math.min(last(duration, step), down(Math.max(from, at + lookahead), step))
  const next = time + step < duration ? time + step - lead : duration
  return { time, wait: Math.max(4, Math.ceil((seconds(next - from) - elapsed) * 1000)) }
}

// Discard a late decode before uploading it, then sample the audio clock
// again. Always allow a picture through on the next attempt so a decoder
// slower than real time cannot leave the viewer frozen.
export class CatchUp {
  private skipped = false
  constructor(
    private from: Tick,
    private step: Tick,
  ) {}
  expired(time: Tick, elapsed: number) {
    this.skipped = !this.skipped && this.from + ticks(elapsed) >= time + this.step
    return this.skipped
  }
}
