import { Snowflake, Rewind, Gauge } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AudioLines,
  Captions,
  Film,
  Plus,
  Copy,
  ClipboardPaste,
  Trash2,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  LockOpen,
  Lock,
  Link2,
  Unlink,
  Scissors,
  Headphones,
  Music2,
  Undo2,
  Pencil,
} from 'lucide-react'
import { type Track, type Clip, trackById, assetById, mainTrack } from '../core/project'
import { changeLayerOrder } from '../core/tracks'
import { editor as E, useEditor } from '../editor'
import { Button, useOutside } from './common'

export const trackIcons = { video: Film, audio: AudioLines, caption: Captions }
export interface MenuPosition {
  x: number
  y: number
}
export const onButton = (e: React.MouseEvent) => {
  const b = e.currentTarget.getBoundingClientRect()
  return { x: b.left, y: b.bottom + 2 }
}
export function ContextMenu({
  at,
  close,
  children,
}: {
  at: MenuPosition
  close: () => void
  children: ReactNode
}) {
  const ref = useOutside(close)
  useLayoutEffect(() => {
    const el = ref.current!
    el.style.left = Math.max(4, Math.min(at.x, innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(4, Math.min(at.y, innerHeight - el.offsetHeight - 8)) + 'px'
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    const scroll = (e: Event) => {
      if (!el.contains(e.target as Node)) close()
    }
    document.addEventListener('scroll', scroll, true)
    return () => {
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [ref, at, close])
  return createPortal(
    <div
      ref={ref}
      className="popup track-popup scroll"
      role="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        close()
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  )
}
export function AddTrack() {
  const [at, set] = useState<MenuPosition>()
  return (
    <div className="track-title track-add">
      <Button icon={Plus} label="添加轨道" onClick={(e) => set(onButton(e))} size={15}>
        添加轨道
        <ChevronDown size={12} />
      </Button>
      {at && (
        <ContextMenu at={at} close={() => set(undefined)}>
          <button onClick={() => E.addTrack('video')}>
            <Film />
            添加视频轨道
          </button>
          <button onClick={() => E.addTrack('audio')}>
            <AudioLines />
            添加音频轨道
          </button>
          <button onClick={() => E.addTrack('caption')}>
            <Captions />
            添加字幕轨道
          </button>
        </ContextMenu>
      )}
    </div>
  )
}
export function TrackHeader({ track: t, active }: { track: Track; active: boolean }) {
  const [at, set] = useState<MenuPosition>()
  const [editing, rename] = useState(false)
  const cancel = useRef(false)
  const p = E.p,
    index = p.tracks.indexOf(t)
  const isMain = t.id === mainTrack(p).id
  const toggle = (flag: 'locked' | 'mute' | 'hidden' | 'solo') => E.toggleTrack(t.id, flag)
  const canMove = (delta: number) => {
    const n = p.tracks[index + delta]
    return !isMain && !t.locked && n?.kind === t.kind && !n.locked && n !== mainTrack(p)
  }
  function changeName(value: string) {
    rename(false)
    if (!cancel.current && value.trim())
      E.edit('重命名轨道', (d) => {
        trackById(d, t.id)!.name = value.trim()
      })
  }
  return (
    <div
      className={'track-title controls' + (active ? ' target' : '') + (t.locked ? ' locked' : '')}
      onPointerDown={(e) => {
        if (e.button === 0 && !(e.target as HTMLElement).closest('button,input')) E.select([], t.id)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        set({ x: e.clientX, y: e.clientY })
      }}
    >
      {editing ? (
        <input
          autoFocus
          maxLength={40}
          defaultValue={t.name}
          onFocus={(e) => e.target.select()}
          aria-label="轨道名称"
          onBlur={(e) => changeName(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') cancel.current = true
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
          }}
        />
      ) : (
        <>
          <button
            className="track-label"
            aria-label={'选中轨道 ' + t.name}
            title={t.name + ' · 点击选中，右键管理'}
            onClick={() => E.select([], t.id)}
          >
            <span className="ellipsis">{t.name}</span>
          </button>
          <Button
            icon={ChevronDown}
            size={13}
            label={'管理轨道 ' + t.name}
            onClick={(e) => set(onButton(e))}
          />
          <div className="grow" />
          <Button
            icon={t.locked ? Lock : LockOpen}
            label={(t.locked ? '解锁 ' : '锁定 ') + t.name}
            active={t.locked}
            size={14}
            onClick={() => toggle('locked')}
          />
          {t.kind !== 'audio' && (
            <Button
              icon={t.hidden ? EyeOff : Eye}
              disabled={t.locked}
              active={t.hidden}
              label={(t.hidden ? '显示 ' : '隐藏 ') + t.name}
              size={15}
              onClick={() => toggle('hidden')}
            />
          )}
          {t.kind !== 'caption' && (
            <>
              <Button
                icon={t.mute ? VolumeX : Volume2}
                disabled={t.locked}
                active={t.mute}
                label={(t.mute ? '取消静音 ' : '静音 ') + t.name}
                size={15}
                onClick={() => toggle('mute')}
              />
              <Button
                icon={Headphones}
                disabled={t.locked}
                active={t.solo}
                label={(t.solo ? '取消独听 ' : '独听 ') + t.name}
                size={14}
                onClick={() => toggle('solo')}
              />
            </>
          )}
        </>
      )}
      {at && (
        <ContextMenu at={at} close={() => set(undefined)}>
          <button
            disabled={t.locked}
            onClick={() => {
              cancel.current = false
              rename(true)
            }}
          >
            <Pencil />
            重命名轨道
          </button>
          <button onClick={() => E.duplicateTrack(t.id)}>
            <Copy />
            复制轨道
          </button>
          <button
            disabled={!canMove(-1)}
            onClick={() => E.edit('上移轨道', (q) => changeLayerOrder(q, t.id, -1))}
          >
            <ArrowUp />
            上移一层
          </button>
          <button
            disabled={!canMove(1)}
            onClick={() => E.edit('下移轨道', (q) => changeLayerOrder(q, t.id, 1))}
          >
            <ArrowDown />
            下移一层
          </button>
          <hr />
          <button
            className="destructive"
            disabled={isMain || t.locked}
            onClick={() => void E.deleteTrack(t.id)}
          >
            <Trash2 />
            删除轨道
          </button>
        </ContextMenu>
      )}
    </div>
  )
}
export function ClipActions({ clip, track }: { clip: Clip; track: Track }) {
  const s = useEditor()
  const asset = assetById(s.project, clip.assetId)
  const several = s.selected.length > 1
  return (
    <>
      <button onClick={E.split}>
        <Scissors />
        分割<kbd>⌘ B</kbd>
      </button>
      {!!asset?.channels && clip.freezeAt == null && (
        <button onClick={() => E.openRough(clip.id)}>
          <AudioLines />
          智能粗剪
        </button>
      )}
      <button onClick={() => E.copy()}>
        <Copy />
        复制<kbd>⌘ C</kbd>
      </button>
      <button onClick={E.paste} disabled={!s.clipboard}>
        <ClipboardPaste />
        粘贴<kbd>⌘ V</kbd>
      </button>
      <hr />
      {several && (
        <button onClick={() => E.linkClips(true)}>
          <Link2 />
          联动片段<kbd>⌘ L</kbd>
        </button>
      )}
      {(clip.linkId || several) && (
        <button onClick={() => E.linkClips(false)}>
          <Unlink />
          解除联动<kbd>⇧ ⌘ L</kbd>
        </button>
      )}
      {!several && asset && asset.kind !== 'image' && clip.freezeAt == null && (
        <>
          <button onClick={() => E.patch({ inspector: true, inspectorTab: 'speed' })}>
            <Gauge />
            变速
          </button>
          <button onClick={() => E.reverse(clip.id)}>
            <Rewind />
            {clip.reverse ? '恢复正放' : '倒放'}
          </button>
          {track.kind === 'video' && (
            <button onClick={() => E.freeze(clip.id)}>
              <Snowflake />
              插入定格
            </button>
          )}
        </>
      )}
      {!several && clip.pairId && (
        <button onClick={() => void E.reattach(clip.id)}>
          <Undo2 />
          重连原声
        </button>
      )}
      {!several && clip.freezeAt == null && !!asset?.channels && !clip.pairId && track.kind === 'video' && (
        <button onClick={() => E.detach(clip.id)}>
          <Music2 />
          分离原声
        </button>
      )}
      {clip.freezeAt == null && !!asset?.channels && !(clip.pairId && track.kind === 'video') && (
        <button onClick={() => E.muteClips(!clip.mute)}>
          {clip.mute ? <Volume2 /> : <VolumeX />}
          {clip.mute ? '取消片段静音' : '片段静音'}
        </button>
      )}
      <hr />
      <button className="destructive" onClick={() => E.remove(false)}>
        <Trash2 />
        删除<kbd>⌫</kbd>
      </button>
      <button className="destructive" onClick={() => E.remove(true)}>
        <Trash2 />
        波纹删除<kbd>⇧ ⌫</kbd>
      </button>
    </>
  )
}
