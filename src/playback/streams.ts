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
