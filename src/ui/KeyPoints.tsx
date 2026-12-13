import { Diamond } from 'lucide-react'
import { type Clip } from '../core/project'
import { moveKey, property, visibleKeys } from '../core/animation'
import { T, clamp, code, nearest } from '../core/time'
import { editor as E, useEditor } from '../editor'
import { pointerSession } from './gestures'

export function KeyPoints({ clip, zoom }: { clip: Clip; zoom: number }) {
  const { property: p, project } = useEditor()
  if (!p || !clip.keys?.[p]?.length) return null
  const list = visibleKeys(clip, p)
  const fps = project.sequence.fps[0]
  function drag(e: React.PointerEvent<HTMLButtonElement>, at: number) {
    if (e.button !== 0 || !p) return
    e.stopPropagation()
    E.deck.pause()
    const origin = e.clientX,
      start = E.deck.time
    let next = at
    const apply = (live: boolean) =>
      E.updateClips('移动' + property[p].name + '关键帧', (c) => moveKey(c, p, at, next), live, [clip.id])
    function jump(t: number) {
      void E.deck.seek(clip.start + t)
    }
    pointerSession(
      e,
      (event) => {
        const desired = clamp(nearest(at + ((event.clientX - origin) * T) / zoom, E.step), 0, clip.duration)
        if (desired === next || list.some((k) => k.at !== at && k.at === desired)) return
        next = desired
        apply(true)
        jump(next)
      },
      () => {
        apply(false)
        jump(next)
      },
      () => {
        E.cancelPreview()
        void E.deck.seek(start)
      },
      3,
      () => jump(at),
    )
  }
  return (
    <div className="clip-keys">
      {list.map((key) => (
        <button
          key={key.at}
          title={
            property[p].name + ' · ' + code(key.at, fps) + ' · ' + +key.value.toFixed(2) + property[p].unit
          }
          aria-label={'拖动' + property[p].name + '关键帧 ' + key.at / E.step}
          style={{ left: 'clamp(11px, ' + (key.at / clip.duration) * 100 + '%, calc(100% - 11px))' }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.stopPropagation()
              void E.deck.seek(clip.start + key.at)
            }
          }}
          onPointerDown={(e) => drag(e, key.at)}
        >
          <Diamond size={11} fill="currentColor" />
        </button>
      ))}
    </div>
  )
}
