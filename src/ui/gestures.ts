import { clipWindow } from '../core/clip-window'
import { editor as E } from '../editor'
import {
  type Asset,
  type Clip,
  type Track,
  type Project,
  endOf,
  trackById,
  findClip,
  assetById,
} from '../core/project'
import { T, clamp, up, type Tick } from '../core/time'
import { accepts, snapPoint, canPlace, linked, type Edge } from '../core/edit'

import { placements, trimLinked, type Placement } from '../core/tracks'

export interface Ghost {
  moves?: Placement[]
  target: string
  start: Tick
  duration: Tick
  name: string
  snap?: Tick
  valid: boolean
  key?: string
  hint?: string
}
type DragChange = (value?: Ghost) => void
let change: DragChange | undefined
export function onGhost(notify: DragChange) {
  change = notify
  return () => {
    if (change === notify) change = undefined
  }
}
export function pointerSession(
  initial: React.PointerEvent,
  update: (e: PointerEvent) => void,
  finish: (e: PointerEvent) => void,
  cancel: () => void = () => {},
  threshold = 3,
  tap = cancel,
) {
  if (initial.button !== 0) return
  initial.preventDefault()
  const { clientX: x, clientY: y, pointerId } = initial
  let active = threshold === 0
  function move(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    if (!active && Math.hypot(e.clientX - x, e.clientY - y) < threshold) return
    active = true
    update(e)
  }
  function remove() {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', abort)
    window.removeEventListener('blur', abort)
    window.removeEventListener('keydown', key, true)
    document.body.classList.remove('dragging')
  }
  function end(e: PointerEvent) {
    if (e.pointerId !== pointerId) return
    remove()
    if (active) finish(e)
    else tap()
  }
  function abort(e?: Event) {
    if (e && 'pointerId' in e && e.pointerId !== pointerId) return
    remove()
    cancel()
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      abort()
    }
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', abort)
  window.addEventListener('blur', abort)
  window.addEventListener('keydown', key, true)
  document.body.classList.add('dragging')
}
export function laneAt(y: number): Track | undefined {
  const viewport = document.querySelector('.track-scroll')?.getBoundingClientRect()
  if (!viewport || y < viewport.top || y >= viewport.bottom) return
  const el = Array.from(document.querySelectorAll<HTMLElement>('[data-lane]')).find((l) => {
    const b = l.getBoundingClientRect()
    return y >= b.top && y < b.bottom
  })
  return trackById(E.p, el?.dataset.lane)
}
export function positionAt(x: number) {
  const lane = document.querySelector<HTMLElement>('[data-lane]')!.getBoundingClientRect()
  return ((x - lane.left) / E.s.zoom) * T
}
function points(p: Project, except: string[] = []) {
  const omit = new Set(except)
  const times = [0]
  if (!E.source) times.push(E.deck.time)
  for (const t of p.tracks) for (const c of t.clips) if (!omit.has(c.id)) times.push(c.start, endOf(c))
  return times
}
export function startAsset(e: React.PointerEvent, a: Asset) {
  if (e.button !== 0) return
  // A click must remain a normal activation of the source monitor.
  const startX = e.clientX,
    startY = e.clientY
  let preview: Ghost | undefined
  const reset = () => change?.()
  pointerSession(
    e,
    (event) => {
      scrollAtEdge(event)
      const track = laneAt(event.clientY)
      if (!track) {
        preview = undefined
        reset()
        return
      }
      const duration = up(a.duration, E.step)
      const x = positionAt(event.clientX)
      const { time, snap } = snapPoint(points(E.p), x, duration, E.s.zoom, E.step, E.s.snap && !event.altKey)
      const valid = x >= 0 && !track.locked && accepts(track, a) && canPlace(track, { start: time, duration })
      preview = { target: track.id, start: time, duration, name: a.name, snap, valid }
      change?.(preview)
    },
    () => {
      reset()
      if (preview?.valid) E.append(a, preview.target, preview.start, false)
      else if (preview) E.notice('轨道已锁定、类型不匹配或这里已有片段', true)
      // Ignore the click generated for a drag back to the source.
      const stop = (event: MouseEvent) => {
        if (Math.hypot(event.clientX - startX, event.clientY - startY) >= 3) event.stopPropagation()
      }
      window.addEventListener('click', stop, { once: true, capture: true })
      setTimeout(() => window.removeEventListener('click', stop, true), 0)
    },
    reset,
  )
}
export function startClip(e: React.PointerEvent, track: Track, c: Clip, edge?: Edge) {
  if (e.button !== 0) return
  e.stopPropagation()
  if (track.locked) {
    E.notice('「' + track.name + '」已锁定')
    return
  }
  E.deck.pause()
  const original = E.s.selected
  if (!edge && (e.shiftKey || e.metaKey || e.ctrlKey)) {
    E.select(original.includes(c.id) ? original.filter((k) => k !== c.id) : [...original, c.id], track.id)
    return
  }
  const selected = !edge && original.includes(c.id) ? original : [c.id]
  E.select(selected, track.id)
  const scroll = document.querySelector('.track-scroll')!
  const fromX = e.clientX,
    initialOffset = scroll.scrollLeft
  const targets = points(E.p, linked(E.p, selected))
  const name = assetById(E.p, c.assetId)?.name ?? track.name
  let preview: Ghost | undefined
  const clear = () => change?.()
  pointerSession(
    e,
    (event) => {
      scrollAtEdge(event)
      const delta = ((event.clientX - fromX + scroll.scrollLeft - initialOffset) / E.s.zoom) * T
      const enabled = E.s.snap && !event.altKey
      if (edge) {
        const desired = (edge === 'left' ? c.start : endOf(c)) + delta
        const snap = snapPoint(targets, desired, 0, E.s.zoom, E.step, enabled)
        try {
          const moves = trimLinked(E.p, c.id, edge, snap.time, false)
          const result = moves.find((v) => v.key === c.id)!
          preview = {
            ...result,
            name,
            moves,
            valid: true,
            snap:
              (edge === 'left' ? result.start : result.start + result.duration) === snap.snap
                ? snap.snap
                : undefined,
          }
        } catch (e) {
          preview = {
            key: c.id,
            target: track.id,
            name,
            start: c.start,
            duration: c.duration,
            valid: false,
            hint: String(e).replace('Error: ', ''),
          }
        }
      } else {
        const to = laneAt(event.clientY) ?? track
        const { time, snap } = snapPoint(targets, c.start + delta, c.duration, E.s.zoom, E.step, enabled)
        preview = { key: c.id, name, target: to.id, start: time, duration: c.duration, snap, valid: false }
        try {
          preview.moves = placements(E.p, selected, c.id, to.id, time)
          preview.valid = true
        } catch (e) {
          preview.hint = String(e).replace('Error: ', '')
        }
      }
      change?.(preview)
    },
    () => {
      clear()
      if (!preview || !findClip(E.p, c.id)) return
      if (!preview.valid) {
        E.notice(preview.hint || '落点不可用，请避开重叠或锁定轨道', true)
        return
      }
      if (edge) E.trim(c.id, edge, edge === 'left' ? preview.start : preview.start + preview.duration)
      else E.move(c.id, preview.target, preview.start)
    },
    clear,
    3,
    () => {
      if (!edge) E.select([c.id], track.id)
    },
  )
}
export function scrubAt(
  event: React.PointerEvent<HTMLElement>,
  at: (x: number) => Tick,
  timeline: boolean,
  released?: (time: Tick) => void,
) {
  if (event.button !== 0 || E.s.busy || E.s.modal) return
  event.stopPropagation()
  if (timeline && E.s.source) E.patch({ source: undefined })
  const session = E.deck.beginScrub(timeline ? E.p : undefined)
  let last = at(event.clientX)
  session.move(last)
  const finish = (time: Tick) => {
    session.finish(time)
    released?.(time)
  }
  // The pointer can already be gone when WebKit delivers a queued event.
  // Window-level listeners still receive its release/cancellation.
  try {
    event.currentTarget.setPointerCapture(event.pointerId)
  } catch {
    /* capture unavailable */
  }
  pointerSession(
    event,
    (e) => {
      last = at(e.clientX)
      session.move(last)
    },
    (e) => finish(at(e.clientX)),
    () => finish(last),
    0,
  )
}
export function scrubTimeline(event: React.PointerEvent<HTMLElement>) {
  scrubAt(event, positionAt, true)
}
export function scrubMonitor(event: React.PointerEvent<HTMLElement>) {
  const r = event.currentTarget.getBoundingClientRect()
  if (r.width > 0) scrubAt(event, (x) => E.deck.length * clamp((x - r.left) / r.width, 0, 1), false)
}

function scrollAtEdge(e: PointerEvent) {
  const s = document.querySelector<HTMLElement>('.track-scroll')
  if (!s) return
  const r = s.getBoundingClientRect(),
    lane = document.querySelector('.track-title')!.getBoundingClientRect()
  if (e.clientY < r.top - 12 || e.clientY > r.bottom + 12) return
  if (e.clientX > r.right - 18) s.scrollLeft += 12
  else if (e.clientX < lane.right + 14) s.scrollLeft -= 12
  if (e.clientY > r.bottom - 10) s.scrollTop += 6
  else if (e.clientY < r.top + 10) s.scrollTop -= 6
}
export interface Box {
  left: number
  top: number
  width: number
  height: number
}
export function startBox(event: React.PointerEvent, track: Track, show: (r?: Box) => void) {
  if (event.button !== 0) return
  event.stopPropagation()
  E.deck.pause()
  const before = E.s.selected,
    oldTarget = E.s.target
  const added = event.shiftKey || event.metaKey || event.ctrlKey
  const prev = added ? before : []
  const content = document.querySelector<HTMLElement>('.lanes')!
  const bounds = content.getBoundingClientRect()
  const x = event.clientX - bounds.left,
    y = event.clientY - bounds.top
  const clickAt = positionAt(event.clientX)
  const select = (e: PointerEvent) => {
    scrollAtEdge(e)
    const rect = content.getBoundingClientRect()
    const x2 = e.clientX - rect.left,
      y2 = e.clientY - rect.top
    const left = Math.min(x, x2),
      top = Math.min(y, y2),
      width = Math.abs(x2 - x),
      height = Math.abs(y2 - y)
    const selected = new Set(prev)
    // Selection spans the whole document, including clips that scrolled
    // out of the mounted window after pointerdown.
    const inset = E.s.compact ? 2 : 3
    for (const lane of content.querySelectorAll<HTMLElement>('[data-lane]')) {
      const row = trackById(E.p, lane.dataset.lane)
      if (!row || row.locked) continue
      const b = lane.getBoundingClientRect()
      if (b.bottom - inset < top + rect.top || b.top + inset > top + rect.top + height) continue
      const x0 = left + rect.left - b.left
      for (const clip of clipWindow(row.clips, E.s.zoom, x0, x0 + width)) selected.add(clip.id)
    }
    E.select([...selected], track.id)
    show({ left, top, width, height })
  }
  pointerSession(
    event,
    select,
    () => show(),
    () => {
      show()
      E.select(before, oldTarget)
    },
    4,
    () => {
      E.select(prev, track.id)
      E.timeline(Math.max(0, clickAt))
    },
  )
}
