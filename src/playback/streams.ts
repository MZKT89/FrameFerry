import type { Layer } from '../render/evaluate'

// Keep one continuous reader across cuts of the same source. Two simultaneous
// uses (including a dissolve) must have independent decode cursors. Never
// replace the original clip IDs used by the compositor and edit model.
export function playbackStreams(layers: Layer[]) {
  const used = new Map<string, number>()
  return layers.map((layer) => {
    if (layer.asset.kind !== 'video') return layer
    const key = layer.asset.fingerprint
    const slot = used.get(key) ?? 0
    used.set(key, slot + 1)
    return { ...layer, id: 'video-' + slot + '-' + key }
  })
}

// Evaluate the far side only once as each hard boundary enters the horizon.
// A continuous cut, transition or rate change uses the existing two-tick queue.
export const jumpFrames = 6
export function jumpCut(now: Layer[], at: number, step: number, forecast: (at: number) => Layer[]) {
  let next: Layer[] | undefined
  for (const layer of now) {
    if (!layer.clip || layer.asset.kind !== 'video' || layer.rate !== 1 || layer.transition) continue
    const end = layer.clip.start + layer.clip.duration
    if (end <= at - step || end > at) continue
    next ??= forecast(at)
    const right = next.find((v) => v.id === layer.id && v.asset === layer.asset)
    if (
      right &&
      right.clip &&
      right.rate === 1 &&
      !right.transition &&
      Math.abs(right.sourceTime - layer.sourceTime - jumpFrames * step) > step
    )
      return right
  }
}
