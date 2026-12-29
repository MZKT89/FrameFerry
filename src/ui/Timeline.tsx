import { clipWindow } from '../core/clip-window'
import { TransitionBadge } from './Transitions'
import { FadePoints } from './Mixer'
import { useRef, useEffect, useState, useMemo, memo } from 'react'
import {
  AudioLines,
  ChevronsDownUp,
  Link2,
  Unlink,
  Copy,
  ClipboardPaste,
  Music2,
  VolumeX,
  Minus,
  Plus,
  Scissors,
  Trash2,
  Magnet,
  Maximize2,
  BetweenVerticalStart,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { editor as E, useEditor, useDeck } from '../editor'
import { code, pad, T, clamp } from '../core/time'
import {
  lengthOf,
  type Kind,
  type Track,
  type Clip,
  type Asset,
  mainTrack,
  assetById,
  findClip,
} from '../core/project'
import { resources, type Resource } from '../adapters/media'
import { KeyPoints } from './KeyPoints'
import { ClipPreview } from './ClipPreview'
import { RoughMarks } from './RoughCut'
import { linked } from '../core/edit'
import { AddTrack, TrackHeader, trackIcons, ClipActions, type MenuPosition, ContextMenu } from './TrackHeader'
import { Button } from './common'
import { onGhost, type Ghost, scrubTimeline, startClip, startBox, type Box } from './gestures'
import './timeline.css'
const heights: Record<Kind, number> = { video: 62, audio: 46, caption: 36 }
const tight: Record<Kind, number> = { video: 40, audio: 34, caption: 30 }
export function Ruler({ scale, offset = 0 }: { scale: number; offset?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!,
      ctx = c.getContext('2d')!
    const draw = () => {
      const w = c.clientWidth,
        h = c.clientHeight,
        dpr = devicePixelRatio
      c.width = Math.floor(w * dpr)
      c.height = Math.floor(h * dpr)
      ctx.scale(dpr, dpr)
      ctx.font = '11px ui-monospace, Menlo, monospace'
      const step =
        [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((s) => s * scale >= 64) ?? 3600
      const gap = (step * scale) / 5
      for (let i = Math.floor(offset / gap); i <= (offset + w) / gap; i++) {
        const x = Math.round(i * gap - offset),
          large = i % 5 === 0
        ctx.fillStyle = large ? '#707a8c' : '#414a56'
        ctx.fillRect(x, h - (large ? 10 : 5), 1, large ? 10 : 5)
        if (large) {
          const t = (i * step) / 5
          ctx.fillStyle = '#a7aebb'
          ctx.fillText(
            pad(Math.floor(t / 60)) +
              ':' +
              pad(Math.floor(t) % 60) +
              (step < 1 ? '.' + (Math.round(t * 10) % 10) : ''),
            x + 4,
            15,
          )
        }
      }
    }
    const resize = new ResizeObserver(draw)
    resize.observe(c)
    draw()
    return () => resize.disconnect()
  }, [scale, offset])
  return <canvas className="ruler" ref={ref} />
}

function Tools() {
  const { zoom, selected, snap, compact, project: p, source, rough } = useEditor()
  const single = selected.length === 1
  const item = findClip(p, selected[0])
  const group = selected.some((key) => findClip(p, key)?.clip.linkId)
  const detachable =
    single &&
    item?.clip.freezeAt == null &&
    item?.track.kind === 'video' &&
    !!assetById(p, item.clip.assetId)?.channels &&
    !item.clip.pairId
  return (
    <div className="tools">
      <h2>时间线</h2>
      <span className="mono muted">{code(lengthOf(p), p.sequence.fps[0])}</span>
      <i className="split" />
      <Button
        icon={Scissors}
        label="分割"
        hotkey="⌘B"
        onClick={E.split}
        disabled={!!source || !lengthOf(p)}
      />
      <Button
        icon={Trash2}
        label="删除片段"
        hotkey="Delete"
        onClick={() => E.remove()}
        disabled={!selected.length}
      />
      <Button
        icon={BetweenVerticalStart}
        label="波纹删除"
        hotkey="⇧Delete"
        onClick={() => E.remove(true)}
        disabled={!selected.length}
      />
      <i className="split" />
      <Button
        icon={ChevronLeft}
        label="片头移至播放头"
        onClick={() => E.trim(selected[0], 'left', E.deck.time)}
        disabled={!single}
      />
      <Button
        icon={ChevronRight}
        label="片尾移至播放头后"
        onClick={() => E.trim(selected[0], 'right', E.deck.time + E.step)}
        disabled={!single}
      />
      <i className="split" />
      <Button icon={Copy} label="复制片段" hotkey="⌘C" disabled={!selected.length} onClick={() => E.copy()} />
      <Button
        icon={ClipboardPaste}
        label="粘贴片段"
        hotkey="⌘V"
        disabled={!!source || !E.s.clipboard}
        onClick={E.paste}
      />
      <Button
        icon={Link2}
        label="联动片段"
        hotkey="⌘L"
        disabled={selected.length < 2}
        onClick={() => E.linkClips(true)}
      />
      <Button
        icon={Unlink}
        label="解除联动"
        hotkey="⇧⌘L"
        disabled={!group}
        onClick={() => E.linkClips(false)}
      />
      <Button icon={Music2} label="分离原声" disabled={!detachable} onClick={() => E.detach()} />
      <Button
        className="rough-tool"
        icon={AudioLines}
        label="智能粗剪"
        active={!!rough}
        aria-pressed={!!rough}
        disabled={!single || !!source}
        onClick={() => (rough ? E.closeRough() : E.openRough())}
      >
        <span>智能粗剪</span>
      </Button>
      <div className="grow" />
      <Button
        icon={ChevronsDownUp}
        label="紧凑轨道"
        active={compact}
        aria-pressed={compact}
        onClick={E.compactTracks}
      />
      <Button
        icon={Magnet}
        label="磁性吸附，按住 Option 暂时忽略"
        active={snap}
        onClick={() => E.patch({ snap: !snap })}
      />
      <i className="split" />
      <Button
        icon={Maximize2}
        size={15}
        label="适配全片"
        hotkey="⇧Z"
        disabled={!lengthOf(p)}
        onClick={E.fit}
      />
      <Button icon={Minus} label="缩小时间轴" onClick={() => E.zoomAt(zoom / 1.25)} />
      <input
        type="range"
        min={Math.log(0.25)}
        max={Math.log(1200)}
        step={0.01}
        value={Math.log(zoom)}
        aria-label="时间轴缩放"
        onChange={(e) => E.zoomAt(Math.exp(+e.target.value))}
      />
      <Button icon={Plus} label="放大时间轴" onClick={() => E.zoomAt(zoom * 1.25)} />
    </div>
  )
}
function Head({
  offset,
  width,
  viewport,
}: {
  offset: number
  width: number
  viewport: React.RefObject<HTMLDivElement | null>
}) {
  const { time, playing } = useDeck(),
    s = useEditor()
  const x = (s.source ? 0 : (time / T) * s.zoom) - offset
  useEffect(() => {
    // Use the dimensions maintained by the timeline's ResizeObserver.
    // Measuring after every timecode update forces layout during playback.
    const scroll = viewport.current
    if (!playing || s.source || !scroll || !width) return
    if (x >= width - 4 || x < 0) scroll.scrollLeft = Math.max(0, offset + x - width * 0.12)
  }, [x, offset, playing, s.source, width, viewport])
  return (
    <div className="head-layer">
      <div
        className={'playhead' + (s.source ? ' inactive' : '')}
        onPointerDown={scrubTimeline}
        style={{ left: 0, transform: `translate3d(${x}px, 0, 0)` }}
        title="拖动播放头"
      >
        <i />
      </div>
    </div>
  )
}
const ClipView = memo(function ClipView({
  compact,
  checking,
  track,
  c,
  zoom,
  selected,
  ghost,
  media: a,
  resource: asset,
  viewportX,
  viewportWidth,
}: {
  checking: boolean
  compact: boolean
  viewportX: number
  viewportWidth: number
  track: Track
  media?: Asset
  resource?: Resource
  c: Clip
  zoom: number
  selected: boolean
  ghost: boolean
}) {
  const [menu, open] = useState<MenuPosition>()
  const width = (c.duration / T) * zoom
  // At fit zoom each cut may be only a couple of pixels wide. Hundreds
  // of canvas pairs still allocate image surfaces in WebKit at that size.
  const narrow = track.clips.length >= 64 && width < 20
  const Icon = trackIcons[track.kind]
  const label =
    (c.freezeAt != null ? '定格 · ' : c.reverse ? '倒放 · ' : '') + (c.text?.content || a?.name || track.name)
  const left = Math.max(0, Math.floor(viewportX - (c.start / T) * zoom))
  const windowWidth = Math.min(width - left, viewportWidth, viewportX + viewportWidth - (c.start / T) * zoom)
  return (
    <div
      className={[
        'clip',
        track.kind,
        narrow ? 'narrow-cut' : '',
        selected ? 'selected' : '',
        ghost ? 'moving' : '',
        a && !asset?.url && !checking ? 'lost' : '',
        track.hidden ? 'concealed' : '',
      ].join(' ')}
      data-clip={c.id}
      role="button"
      aria-label={'片段 ' + label}
      tabIndex={0}
      aria-pressed={selected}
      style={{ left: (c.start / T) * zoom, width: Math.max(2, width) }}
      onPointerDown={(e) => startClip(e, track, c)}
      onDoubleClick={(e) => {
        if (c.text) {
          e.stopPropagation()
          E.editText(c.id)
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        if (track.locked) return
        if (!E.s.selected.includes(c.id)) E.select([c.id], track.id)
        open({ x: e.clientX, y: e.clientY })
      }}
      onKeyDown={(e) => {
        if (!track.locked && e.key === 'Enter') E.select([c.id], track.id)
      }}
      title={label + ' · ' + code(c.duration, E.p.sequence.fps[0])}
    >
      {!narrow && (
        <div className="clip-name">
          <Icon size={12} />
          <span className="ellipsis">
            {a && !asset?.url && !checking ? '离线 · ' : ''}
            {label}
          </span>
          {width > 84 && c.speed[0] !== c.speed[1] && (
            <span className="speed-badge">{+(c.speed[0] / c.speed[1]).toFixed(3)}×</span>
          )}
          {c.linkId && width > 76 && <Link2 size={12} />}
          {width > 76 && !!a?.channels && (c.mute || track.mute || (c.pairId && track.kind === 'video')) && (
            <VolumeX size={12} />
          )}
          {width > 140 && <span className="subcode mono">{code(c.duration, E.p.sequence.fps[0], true)}</span>}
        </div>
      )}
      {!narrow && !checking && a && asset?.url && windowWidth > 0 && (
        <ClipPreview
          compact={compact}
          asset={a}
          resource={asset}
          clip={c}
          zoom={zoom}
          left={left}
          width={windowWidth}
          video={track.kind === 'video'}
          wave={!!a.channels && !(c.pairId && track.kind === 'video')}
          muted={c.mute || track.mute}
        />
      )}
      {!narrow && c.freezeAt == null && !!a?.channels && !(c.pairId && track.kind === 'video') && (
        <FadePoints clip={c} selected={selected && !track.locked} zoom={zoom} />
      )}
      {selected && !track.locked && width >= 36 && <KeyPoints clip={c} zoom={zoom} />}
      {menu && (
        <ContextMenu at={menu} close={() => open(undefined)}>
          <ClipActions clip={c} track={track} />
        </ContextMenu>
      )}
      {!track.locked &&
        width > 10 &&
        (['left', 'right'] as const).map((edge) => (
          <div
            key={edge}
            className={'trim ' + edge}
            aria-label={edge === 'left' ? '修剪片头' : '修剪片尾'}
            onPointerDown={(e) => startClip(e, track, c, edge)}
          />
        ))}
    </div>
  )
})
export function Timeline() {
  const { project: p, zoom, target, selected, marks, property, compact, checkingMedia, rough } = useEditor()
  const viewport = useRef<HTMLDivElement>(null)
  const [offset, scroll] = useState(0)
  const [viewportWidth, setWidth] = useState(innerWidth)
  const [laneWidth, setLaneWidth] = useState(0)
  useEffect(() => {
    const el = viewport.current!
    const title = el.querySelector('.track-title')
    const resize = new ResizeObserver(() => {
      setWidth(el.clientWidth)
      setLaneWidth(Math.max(0, el.clientWidth - (title?.clientWidth ?? 0)))
    })
    resize.observe(el)
    if (title) resize.observe(title)
    return () => resize.disconnect()
  }, [p.tracks[0]?.id])
  const [ghost, setGhost] = useState<Ghost>()
  const [box, setBox] = useState<Box>()
  const highlight = useMemo(() => new Set(linked(p, selected)), [p, selected])
  const mediaById = useMemo(() => new Map(p.assets.map((a) => [a.id, a])), [p.assets])
  const moves = ghost?.moves ?? (ghost ? [ghost] : [])
  useEffect(() => onGhost((value) => setGhost(value)), [])
  useEffect(() => {
    const el = viewport.current!
    function onWheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault()
        const rect = el.querySelector('.track-title')!.getBoundingClientRect()
        E.zoomAt(E.s.zoom * Math.exp(-e.deltaY * 0.008), Math.max(0, e.clientX - rect.right))
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  const duration = lengthOf(p)
  const viewportX = Math.floor(offset / 256) * 256
  const w = Math.max(
    (duration / T + 2) * zoom + 160,
    ghost ? ((ghost.start + ghost.duration) / T) * zoom + 80 : 0,
  )
  return (
    <section className={'panel timeline' + (compact ? ' compact' : '')}>
      <Tools />
      <div className="timeline-body">
        <div className="ruler-row">
          <AddTrack />
          <div className="ruler-zone" onPointerDown={scrubTimeline}>
            <Ruler scale={zoom} offset={offset} />
            {marks.sequence && (
              <div
                className="ruler-range"
                style={{
                  left: (marks.sequence.start / T) * zoom - offset,
                  width: ((marks.sequence.end - marks.sequence.start) / T) * zoom,
                }}
              />
            )}
          </div>
        </div>
        <div
          className="track-scroll scroll"
          ref={viewport}
          onScroll={(e) => scroll(e.currentTarget.scrollLeft)}
        >
          <div className="lanes" style={{ minWidth: 'calc(var(--gutter) + ' + w + 'px)' }}>
            {p.tracks.map((t) => {
              const shown =
                t.clips.length < 64
                  ? t.clips
                  : clipWindow(t.clips, zoom, viewportX - 256, viewportX + viewportWidth + 512, 1)
              const expanded =
                property &&
                !t.locked &&
                t.clips.some(
                  (c) => highlight.has(c.id) && c.keys?.[property]?.length && (c.duration / T) * zoom >= 36,
                )
              return (
                <div
                  className={'track' + (expanded ? ' show-keys' : '')}
                  key={t.id}
                  style={{ height: (compact ? tight : heights)[t.kind] + (expanded ? 18 : 0) }}
                >
                  <TrackHeader track={t} active={t.id === target} />
                  <div
                    className={
                      'track-lane ' +
                      (mainTrack(p) === t ? 'main-lane ' : '') +
                      (t.locked ? 'locked-lane' : '')
                    }
                    data-lane={t.id}
                    onPointerDown={(e) => startBox(e, t, setBox)}
                  >
                    {mainTrack(p) === t && !duration && !ghost && (
                      <span className="lane-hint">拖入素材开始剪辑</span>
                    )}
                    {shown.map((c) => (
                      <ClipView
                        checking={!!checkingMedia}
                        compact={compact}
                        viewportX={viewportX}
                        viewportWidth={viewportWidth + 512}
                        track={t}
                        media={mediaById.get(c.assetId ?? '')}
                        resource={resources.get(c.assetId ?? '')}
                        key={c.id}
                        c={c}
                        zoom={zoom}
                        selected={highlight.has(c.id)}
                        ghost={moves.some((m) => m.key === c.id)}
                      />
                    ))}
                    {shown.map(
                      (c) => c.outgoing && <TransitionBadge key={c.id} track={t} clip={c} zoom={zoom} />,
                    )}
                    {rough?.track === t.id && (
                      <RoughMarks review={rough} zoom={zoom} offset={offset} width={laneWidth} />
                    )}
                    {ghost &&
                      moves
                        .filter((m) => m.target === t.id)
                        .map((m, i) => (
                          <div
                            key={m.key ?? i}
                            className={'ghost' + (ghost.valid ? '' : ' invalid')}
                            style={{ left: (m.start / T) * zoom, width: (m.duration / T) * zoom }}
                          >
                            <span>
                              {ghost.valid
                                ? code(m.start, p.sequence.fps[0]) +
                                  ' · ' +
                                  code(m.duration, p.sequence.fps[0], true)
                                : ghost.hint || '不可放置'}
                            </span>
                          </div>
                        ))}
                  </div>
                </div>
              )
            })}
            {box && <div className="marquee" style={{ ...box }} />}
          </div>
        </div>
        <Head offset={offset} width={laneWidth} viewport={viewport} />
        {ghost?.snap != null && (
          <div className="head-layer">
            <div className="guide" style={{ left: (ghost.snap / T) * zoom - offset }} />
          </div>
        )}
      </div>
    </section>
  )
}
