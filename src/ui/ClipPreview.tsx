import { sourceAt, sourceEnd } from '../core/source'
import { gainAt } from '../core/animation'
import { memo, useEffect, useRef } from 'react'
import { type Asset, type Clip } from '../core/project'
import { T, clamp } from '../core/time'
import { type Resource, reason } from '../adapters/media'
import {
  audioPeaks,
  atlas,
  samplesPerSecond,
  peakSeconds,
  tileSeconds,
  type Peaks,
} from '../adapters/analysis'
interface Props {
  compact: boolean
  asset: Asset
  resource: Resource
  clip: Clip
  zoom: number
  left: number
  width: number
  video: boolean
  wave: boolean
  muted: boolean
}
export const ClipPreview = memo(function ClipPreview({
  compact,
  asset,
  resource,
  clip,
  zoom,
  left,
  width,
  video,
  wave,
  muted,
}: Props) {
  const film = useRef<HTMLCanvasElement>(null)
  const sound = useRef<HTMLCanvasElement>(null)
  const rate = clip.speed[0] / clip.speed[1],
    source = clip.sourceIn / T
  useEffect(() => {
    const cancel = new AbortController(),
      signal = cancel.signal
    if (width <= 0) return
    const dpr = Math.min(2, devicePixelRatio)
    // The final pixel may straddle the cut. Convert from CSS pixels once,
    // in integer project ticks, and don't sample into the adjacent clip.
    const localTick = (x: number) => clamp(Math.round(((left + x) * T) / zoom), 0, clip.duration)
    const fromX = (x: number) => sourceAt(clip, localTick(x), asset.duration) / T
    const setup = (el: HTMLCanvasElement) => {
      el.width = Math.ceil(width * dpr)
      el.height = Math.ceil(el.clientHeight * dpr)
      delete el.dataset.ready
      delete el.dataset.error
      const g = el.getContext('2d')!
      g.scale(dpr, dpr)
      return g
    }
    const error = (el: HTMLCanvasElement, e: unknown) => {
      if (!signal.aborted) {
        el.dataset.error = reason(e)
        el.title = reason(e)
      }
    }
    if (sound.current) {
      const el = sound.current,
        g = setup(el),
        h = el.clientHeight
      const a = Math.min(fromX(0), fromX(width)),
        b = Math.max(fromX(0), fromX(width)),
        density = (samplesPerSecond * rate) / zoom
      const power = Math.max(0, Math.floor(Math.log2(density)))
      const draw = (i: number, levels: Peaks) => {
        if (signal.aborted) return
        const level = Math.min(power, levels.length - 1),
          data = levels[level]
        const start = i * peakSeconds,
          scale = samplesPerSecond / 2 ** level
        const x0 = Math.max(
          0,
          Math.floor(((clip.reverse ? b - start - peakSeconds : start - a) * zoom) / rate),
        )
        const x1 = Math.min(
          width,
          Math.ceil(((clip.reverse ? b - start : start + peakSeconds - a) * zoom) / rate),
        )
        g.fillStyle = video ? '#c4e1ff' : '#71e8cb'
        for (let x = x0; x < x1; x++) {
          const first = Math.max(0, Math.floor((fromX(clip.reverse ? x + 1 : x) - start) * scale))
          const last = Math.min(
            data.length / 2,
            Math.max(first + 1, Math.ceil((fromX(clip.reverse ? x : x + 1) - start) * scale)),
          )
          let hi = 0,
            lo = 0
          for (let j = first; j < last; j++) {
            hi = Math.max(hi, data[2 * j])
            lo = Math.max(lo, data[2 * j + 1])
          }
          const gain = gainAt(clip, localTick(x))
          const amp = (v: number) => Math.min(1, Math.sqrt((gain * v) / 255)) * (h * 0.48)
          g.fillRect(x, Math.floor(h / 2 - amp(hi)), 1, Math.max(1, Math.round(amp(hi) + amp(lo))))
        }
        el.dataset.ready = asset.fingerprint
      }
      for (let i = Math.floor(a / peakSeconds); i <= Math.floor(b / peakSeconds); i++)
        void audioPeaks(asset, resource, i, signal)
          .then((v) => draw(i, v))
          .catch((e) => error(el, e))
    }
    if (film.current && asset.kind === 'video') {
      const el = film.current,
        g = setup(el)
      const h = el.clientHeight,
        w = Math.round((112 * h) / 64)
      if (!w) return
      for (let x = -(left % w); x < width; x += w) {
        const sec = fromX(Math.min(x + w / 2, width - 0.01))
        const part = Math.floor(sec / tileSeconds)
        const pos = Math.floor((sec - part * tileSeconds) * 2)
        void atlas(asset, resource, part, signal)
          .then((img) => {
            if (signal.aborted) return
            g.drawImage(img, pos * 112, 0, 112, 64, x, 0, w, h)
            el.dataset.ready = asset.fingerprint
          })
          .catch((e) => error(el, e))
      }
    }
    return () => cancel.abort()
  }, [
    compact,
    resource,
    asset,
    rate,
    source,
    zoom,
    width,
    left,
    video,
    wave,
    clip.reverse,
    clip.freezeAt,
    clip.phase,
    clip.sourceDuration,
    clip.fadeIn,
    clip.fadeOut,
    clip.fadeInOffset,
    clip.fadeOutOffset,
    clip.duration,
    clip.keys?.gain,
    clip.values?.gain,
  ])
  if (width <= 0) return null
  return (
    <div className="clip-preview">
      {video && (
        <div
          className={'filmstrip' + (asset.hasAlpha ? ' alpha-grid' : '')}
          style={
            { '--thumb': resource.thumb ? 'url("' + resource.thumb + '")' : 'none' } as React.CSSProperties
          }
        >
          {asset.kind !== 'image' && <canvas ref={film} style={{ left, width }} aria-label="时间轴缩略图" />}
        </div>
      )}
      {wave && clip.freezeAt == null && (
        <div className={'waveform' + (muted ? ' silent' : '')}>
          <canvas ref={sound} style={{ left, width }} aria-label="音频波形" />
        </div>
      )}
    </div>
  )
})
