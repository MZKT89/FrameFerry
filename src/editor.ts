import { finishExportRequest, type ExportRequest } from './adapters/export'
import { previews } from './adapters/preview'
import { clearAnalysis } from './adapters/analysis'
import type { Layout } from './core/reframe'
import { applyLayout, safeText } from './render/reframe'
import { reconcileTransitions } from './core/transitions'
import { reverseClip, freezeFrame } from './core/speed'
import { sourceEnd } from './core/source'
import { type TextRun } from './core/text'
import { addRecognizedCues, importCues, insertText, splitCue, mergeCue } from './core/captions'
import { SpeechReview } from './speech'
import { loadSrt, saveSrt } from './adapters/subtitles'
import { clearTextCache } from './render/text'
import { produce } from 'immer'
import { setValue, property, type Param, type Values } from './core/animation'
import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  id,
  assetById,
  newProject,
  mainTrack,
  type Project,
  type Asset,
  type Kind,
  type Clip,
  checkProject,
  findClip,
  trackById,
  lengthOf,
  endOf,
} from './core/project'
import { History, type Change } from './core/history'
import { type Range, frame, up, mark, scaleTime } from './core/time'
import * as io from './adapters/media'
import {
  Recovery,
  type Recent,
  type RestoreItem,
  remember,
  recentFiles,
  listRecovery,
  getRecovery,
  forget,
} from './adapters/recovery'
import { Transport } from './playback/transport'
import { RoughReview } from './rough'
import { analysisRange } from './core/silence'
import { applyRoughCut, type RoughPlan } from './core/rough-cut'
import { checkAudioSource } from './adapters/silence'

import * as tracks from './core/tracks'
import { insertMedia, split, erase, linked, writable, type Edge } from './core/edit'

export interface EditorState {
  project: Project
  path?: string
  revision?: string
  recent: Recent[]
  drafts: RestoreItem[]
  autoSaved?: number
  autoError?: string
  relinkId?: string
  source?: string
  rough?: RoughReview
  speech?: SpeechReview
  speechOpen?: boolean
  clipboard?: tracks.ClipGroup
  selected: string[]
  target: string
  busy?: string
  checkingMedia?: boolean
  exportRequest?: ExportRequest
  engine?: io.Capabilities
  engineError?: string
  toast?: { text: string; error?: boolean }
  modal?:
    | 'preview'
    | 'canvas'
    | 'new'
    | 'export'
    | 'shortcuts'
    | 'discard'
    | 'restore'
    | 'recent'
    | 'link'
    | 'rough'
  marks: Record<string, Range>
  guides?: boolean
  cinema: boolean
  inspector: boolean
  binTab?: 'media' | 'text' | 'subtitles' | 'effects' | 'grade' | 'transitions'
  effectId?: string
  picking?: string
  property?: Param
  inspectorTab?: string
  zoom: number
  compact: boolean
  snap: boolean
  dirty: boolean
}
function initial(project: Project): EditorState {
  let compact = false
  try {
    compact = localStorage.getItem('frameferry.compact') === '1'
  } catch {
    /* optional */
  }
  return {
    project,
    recent: recentFiles(),
    drafts: [],
    target: mainTrack(project).id,
    selected: [],
    marks: {},
    cinema: false,
    inspector: false,
    zoom: 84,
    compact,
    snap: true,
    dirty: false,
  }
}
class Editor {
  private state = initial(newProject())
  private listeners = new Set<() => void>()
  private toastTimer = 0
  private afterDiscard?: () => void
  private readonly recovery = new Recovery((autoSaved, error) => {
    this.patch({ autoSaved, autoError: error ? io.reason(error) : undefined })
    if (error) this.notice('自动保存失败，请手动保存。' + io.reason(error), true)
  })
  private started = false
  private gesture?: Project
  get previewing() {
    return !!this.gesture
  }
  cancelPreview = () => {
    const p = this.gesture
    if (!p) return
    this.gesture = undefined
    this.patch({ project: p })
    void this.deck.sync(p, this.source)
  }
  change(name: string, change: Change, live = false) {
    if (this.s.busy) return false
    const base = this.gesture ?? this.p
    if (live) {
      try {
        this.gesture = base
        const project = produce(base, (q) => {
          change(q)
          reconcileTransitions(q)
        })
        checkProject(project)
        this.patch({ project })
        void this.deck.sync(project, this.source)
        return true
      } catch (e) {
        this.notice(io.reason(e), true)
        return false
      }
    }
    if (this.gesture) {
      this.gesture = undefined
      this.state = { ...this.state, project: base }
    }
    const changed = this.edit(name, change)
    if (!changed) {
      this.patch({ project: base })
      void this.deck.sync(base, this.source)
    }
    return changed
  }
  updateClips(name: string, fn: (clip: Clip, local: number) => void, live = false, ids = this.s.selected) {
    const at = this.deck.time
    return this.change(
      name,
      (p) => {
        for (const id of ids) {
          const found = findClip(p, id)
          if (!found) continue
          writable(found.track)
          const c = found.clip
          fn(c, Math.max(0, Math.min(c.duration, at - c.start)))
        }
      },
      live,
    )
  }
  adjust(values: Values, live = false, ids = this.s.selected) {
    const changes = Object.entries(values) as [Param, number][]
    this.updateClips(
      changes.length === 1 ? '调整' + property[changes[0][0]].name : '移动画面',
      (clip, local) => {
        for (const [key, v] of changes) setValue(clip, key, local, v)
      },
      live,
      ids,
    )
  }
  history = new History()
  readonly deck = new Transport(
    this.state.project,
    () => !this.s.modal && !this.s.exportRequest && !this.s.busy,
    previews.s.quality,
  )
  get s() {
    return this.state
  }
  get p() {
    return this.state.project
  }
  get source() {
    return assetById(this.p, this.s.source)
  }
  get markRange() {
    return (
      this.s.marks[this.s.source ?? 'sequence'] ?? { start: 0, end: up(this.deck.length, this.deck.step) }
    )
  }
  get step() {
    return frame(this.p.sequence.fps[0])
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.state
  patch(delta: Partial<EditorState>) {
    if (delta.rough && this.s.speechOpen) delta.speechOpen = false
    const review = this.s.rough
    if (
      review &&
      ((delta.project && delta.project !== this.p) ||
        (delta.selected && (delta.selected.length !== 1 || delta.selected[0] !== review.clip.id)) ||
        delta.source ||
        delta.cinema ||
        delta.busy ||
        (delta.modal && delta.modal !== 'rough') ||
        'rough' in delta)
    ) {
      review.close()
      if (!('rough' in delta)) delta.rough = undefined
      if (this.s.modal === 'rough' && !('modal' in delta)) delta.modal = undefined
    }
    if (
      this.s.picking &&
      ('selected' in delta || 'source' in delta || delta.modal || delta.cinema || 'inspectorTab' in delta)
    )
      delta.picking = undefined
    this.state = { ...this.state, ...delta }
    this.listeners.forEach((fn) => fn())
  }
  notice(text: string, error = false) {
    clearTimeout(this.toastTimer)
    this.patch({ toast: { text, error } })
    this.toastTimer = window.setTimeout(() => this.patch({ toast: undefined }), error ? 8000 : 3200)
  }
  fail = (err: unknown) => this.notice(io.reason(err), true)
  async boot() {
    if (!this.started) {
      this.started = true
      if (io.desktop) {
        const request = await invoke<ExportRequest | null>('export_request')
        if (request) {
          await this.openForExport(request)
          return
        }
      }
      let last = previews.s
      previews.subscribe(() => {
        const current = previews.s
        const sourceChanged =
          current.enabled !== last.enabled ||
          current.edge !== last.edge ||
          (current.entries !== last.entries &&
            current.invalidated === last.invalidated &&
            current.enabled &&
            current.entries
              .map((v) => v.token)
              .sort()
              .join() !==
              last.entries
                .map((v) => v.token)
                .sort()
                .join())
        const refresh = sourceChanged || current.quality !== last.quality
        last = current
        if (refresh) this.deck.applyPreview(current.quality, sourceChanged)
      })
      void previews.refresh().catch(() => {})
      void this.drafts(true)
    }
    if (!io.desktop) return
    try {
      this.patch({ engine: await invoke<io.Capabilities>('capabilities'), engineError: undefined })
    } catch (e) {
      this.patch({ engineError: io.reason(e) })
    }
  }
  async drafts(atStartup = false) {
    try {
      const drafts = (await listRecovery()).filter((r) => r.key !== this.recovery.active)
      if (atStartup && (this.s.dirty || this.s.path || this.s.modal || this.s.busy)) return
      this.patch({ drafts, ...(!atStartup || drafts.length ? { modal: 'restore' as const } : {}) })
    } catch (e) {
      if (!atStartup) this.fail(e)
    }
  }
  async removeDraft(key: string) {
    if (!(await io.confirmAction('确定移除此恢复副本？手动保存的工程文件会保留。'))) return
    try {
      await forget(key)
      const drafts = this.s.drafts.filter((r) => r.key !== key)
      this.patch({ drafts, modal: drafts.length ? 'restore' : undefined })
    } catch (e) {
      this.fail(e)
    }
  }
  flush = () => this.recovery.flush()
  close = async (action: () => void) => {
    if (this.s.busy) {
      this.notice('请等待当前任务完成或先取消')
      return
    }
    this.guard(async () => {
      await this.recovery.clear()
      action()
    })
  }
  private syncRecovery() {
    if (this.history.dirty) this.recovery.schedule(this.p, () => (this.s.source ? 0 : this.deck.time))
    else void this.recovery.clear()
  }
  private apply(project: Project, state: Partial<EditorState> = {}, time?: number) {
    const next = { project, dirty: this.history.dirty, ...state }
    const merged = { ...this.s, ...next }
    next.source = assetById(project, merged.source)?.id
    if (merged.selected.length > 24) {
      const alive = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.id)))
      next.selected = merged.selected.filter((key) => alive.has(key))
    } else next.selected = merged.selected.filter((key) => findClip(project, key))
    next.target = trackById(project, merged.target)?.id ?? mainTrack(project).id
    io.syncBindings(project)
    previews.sourceList(project.assets)
    if (next.source && !io.resources.get(next.source)?.url) next.source = undefined
    this.patch({ ...next, autoSaved: undefined })
    this.syncRecovery()
    void this.deck.sync(project, this.source, time)
  }
  edit(name: string, change: Change, state?: Partial<EditorState>, time?: number, merge?: string) {
    if (this.s.busy || this.gesture) return false
    try {
      const p = this.history.commit(this.p, name, change, merge)
      if (p === this.p) return false
      this.apply(p, state, time)
      return true
    } catch (e) {
      this.fail(e)
      return false
    }
  }
  private roughMarks = new Map<number, { before: Range; after?: Range }>()
  private moveHistory(redo: boolean) {
    if (this.s.busy || !(redo ? this.history.redoName : this.history.undoName)) return
    const old = this.history.revision
    const project = redo ? this.history.redo(this.p) : this.history.undo(this.p)
    const saved = this.roughMarks.get(redo ? this.history.revision : old)
    // Only restore the selection that was remapped by this edit. User changes
    // to in/out points after the cut take precedence.
    const marks = { ...this.s.marks }
    if (saved && marks.sequence === (redo ? saved.before : saved.after)) {
      const range = redo ? saved.after : saved.before
      if (range) marks.sequence = range
      else delete marks.sequence
    }
    this.apply(project, { marks })
  }
  undo = () => this.moveHistory(false)
  redo = () => this.moveHistory(true)
  showSource = (asset: Asset) => {
    if (!io.resources.get(asset.id)?.url) {
      this.linkDialog(asset.id)
      return
    }
    this.patch({ source: asset.id, selected: [], inspectorTab: undefined })
    void this.deck.sync(this.p, asset)
  }
  timeline = (time?: number) => {
    if (!this.s.source && time == null) return
    this.patch({ source: undefined })
    void this.deck.sync(this.p, undefined, time)
  }
  mark(side: 'i' | 'o') {
    if (!this.deck.length) return
    const key = this.s.source ?? 'sequence'
    const range = mark(this.markRange, side, this.deck.time, this.deck.length, this.step)
    this.patch({ marks: { ...this.s.marks, [key]: range } })
  }
  clearMarks() {
    const marks = { ...this.s.marks }
    delete marks[this.s.source ?? 'sequence']
    this.patch({ marks })
  }
  append(asset = this.source, trackId?: string, time?: number, useMarks = true) {
    if (!asset) return
    if (!io.resources.get(asset.id)?.url) {
      this.notice('请重新链接离线素材', true)
      return
    }
    let result: { trackId: string; clipId: string; start: number } | undefined
    const range = useMarks ? this.s.marks[asset.id] : undefined
    const ok = this.edit(
      '添加片段',
      (p) => {
        result = insertMedia(p, asset, trackId, time, range)
      },
      { source: undefined },
    )
    if (ok && result) {
      this.patch({ target: result.trackId, selected: [result.clipId] })
      this.revealTrack(result.trackId)
      void this.deck.seek(result.start)
    }
  }
  select(ids: string[], target?: string) {
    this.timeline()
    this.patch({
      selected: ids,
      target: target ?? this.s.target,
      ...(ids[0] !== this.s.selected[0] ? { inspectorTab: undefined } : {}),
    })
  }
  openSpeech = () => {
    if (this.s.busy || this.s.modal || this.previewing || this.s.rough) return
    this.timeline()
    const review = this.s.speech ?? new SpeechReview(this.p, this.s.selected, !!this.s.marks.sequence)
    if (!this.s.speech) void review.models()
    this.patch({ binTab: 'subtitles', speech: review, speechOpen: true, cinema: false })
  }
  closeSpeech = () => {
    this.s.speech?.close()
    this.patch({ speech: undefined, speechOpen: false })
  }
  applySpeech = (review: SpeechReview) => {
    const draft = review.read().draft
    if (this.s.speech !== review || !draft?.length) return
    if (!review.matches(this.p)) {
      this.notice('时间线音频已变化，请重新识别', true)
      return
    }
    this.deck.pause()
    let selected = ''
    const ok = this.edit(
      '生成自动字幕',
      (p) => {
        const lane = addRecognizedCues(p, draft, review.read().preset.style)
        selected = lane.first
        for (const c of p.tracks.find((t) => t.id === lane.target)!.clips) safeText(c, p.sequence)
      },
      { binTab: 'subtitles', source: undefined, speechOpen: false, speech: undefined },
      draft[0].start,
    )
    if (ok) {
      review.close()
      this.editText(selected, false)
      this.notice('已添加 ' + draft.length + ' 条字幕，撤销可移除整条新轨道')
    }
  }
  closeRough = () => {
    this.patch({ rough: undefined })
    requestAnimationFrame(() => {
      if (!this.s.rough && !this.s.modal)
        document.querySelector<HTMLElement>('.rough-tool')?.focus({ preventScroll: true })
    })
  }
  async confirmRough(review: RoughReview, plan: RoughPlan) {
    const snapshot = review.snapshot()
    const current = () =>
      this.s.modal === 'rough' &&
      this.s.rough === review &&
      this.p === plan.project &&
      review.snapshot() === snapshot &&
      snapshot.selected === plan.cuts &&
      review.clip.id === plan.key
    if (!current() || !snapshot.audio || plan.conflict) throw Error('停顿选择已变化，请返回检查')
    const keys = new Set<string>()
    for (const t of this.p.tracks)
      for (const c of t.clips) if (plan.members.has(c.id) && c.assetId) keys.add(c.assetId)
    for (const key of keys) {
      const asset = assetById(plan.project, key)
      if (!asset) throw Error('联动片段缺少原片')
      await checkAudioSource(asset, asset.id === review.asset.id ? snapshot.audio.revision : undefined)
      if (!current()) throw Error('工程状态已变化，未应用粗剪')
    }
    const next = applyRoughCut(this.p, plan)
    const marks = { ...this.s.marks },
      before = marks.sequence
    if (before) {
      const start = plan.remap(before.start),
        end = plan.remap(before.end)
      if (start < end) marks.sequence = { start, end }
      else delete marks.sequence
    }
    const committed = this.edit(
      '智能粗剪',
      (p) => {
        for (const [i, t] of next.tracks.entries())
          if (t !== plan.project.tracks[i]) p.tracks[i].clips = t.clips
      },
      { rough: undefined, modal: undefined, marks, selected: [plan.key], target: review.track },
      plan.cuts[0].start,
    )
    if (!committed) throw Error(this.s.toast?.text || '未能应用粗剪，请重试')
    if (before) {
      this.roughMarks.set(this.history.revision, { before, after: marks.sequence })
      if (this.roughMarks.size > 512) this.roughMarks.delete(this.roughMarks.keys().next().value!)
    }
    this.notice('已合拢 ' + plan.cuts.length + ' 处停顿，可一步撤销')
    this.revealTrack(review.track)
  }
  openRough(key = this.s.selected[0]) {
    if (this.s.busy || this.gesture || this.s.modal) return
    try {
      const item = findClip(this.p, key)
      const asset = assetById(this.p, item?.clip.assetId)
      if (!item || !asset) throw Error('请先选择一段有原声的视频或音频')
      analysisRange(item.clip, asset)
      const { clip, track } = item
      this.deck.pause()
      this.timeline()
      const review = new RoughReview(clip, asset, track.id, this.deck, (time) => {
        this.revealTrack(track.id)
        requestAnimationFrame(() => {
          if (this.s.rough !== review) return
          const scroll = document.querySelector<HTMLElement>('.track-scroll')
          if (!scroll) return
          const gutter = document.querySelector('.track-title')?.clientWidth ?? 206
          const width = scroll.clientWidth - gutter
          const x = (time / this.p.timebase) * this.s.zoom
          if (x < scroll.scrollLeft || x >= scroll.scrollLeft + width - 10)
            scroll.scrollLeft = Math.max(0, x - width * 0.3)
        })
      })
      this.patch({
        rough: review,
        selected: [key],
        target: track.id,
        inspector: false,
        picking: undefined,
        toast: undefined,
      })
      this.revealTrack(track.id)
      void review.analyze()
    } catch (e) {
      this.fail(e)
    }
  }
  editText = (key: string, focus = true) => {
    const item = findClip(this.p, key)
    if (!item?.clip.text) return
    if (item.track.locked) {
      this.notice('字幕轨已锁定')
      return
    }
    this.select([key], item.track.id)
    const { clip } = item
    if (this.deck.time < clip.start || this.deck.time >= endOf(clip))
      void this.deck.seek(up(clip.start, this.step))
    this.patch({ inspector: true, inspectorTab: 'text' })
    this.revealTrack(item.track.id)
    if (focus)
      requestAnimationFrame(() => {
        const field = document.querySelector<HTMLTextAreaElement>('.text-content')
        field?.focus()
        field?.select()
      })
  }
  addText = (text: TextRun) => {
    this.timeline()
    const at = this.deck.time
    let key = ''
    if (
      this.edit(
        '添加文字',
        (p) => {
          key = insertText(p, text, at, this.s.target).id
        },
        { source: undefined },
        at,
      )
    ) {
      this.editText(key)
    }
  }
  typeText = (key: string, value: string) => {
    this.edit(
      '修改文字',
      (p) => {
        const item = findClip(p, key)
        if (!item?.clip.text) return
        writable(item.track)
        item.clip.text.content = value
      },
      undefined,
      undefined,
      'text-' + key,
    )
  }
  splitText = (key: string, cursor?: number) => {
    let id = ''
    if (
      this.edit('字幕断句', (p) => {
        id = splitCue(p, key, this.deck.time, cursor).id
      })
    )
      this.editText(id, false)
  }
  mergeText = (key: string) => this.edit('合并下一段', (p) => mergeCue(p, key))
  importSrt = async (file?: io.Input) => {
    if (this.s.busy || this.s.modal) return
    this.deck.pause()
    const history = this.history
    try {
      const cues = await loadSrt(file)
      if (!cues?.length || history !== this.history) return
      let selected: string[] = []
      if (
        this.edit(
          '导入字幕',
          (p) => {
            selected = importCues(p, cues).ids
          },
          { binTab: 'subtitles', source: undefined },
          up(cues[0].start, this.step),
        )
      ) {
        this.editText(selected[0], false)
        this.notice('已导入 ' + cues.length + ' 条字幕')
      }
    } catch (error) {
      this.fail(error)
    }
  }
  exportSrt = async () => {
    this.deck.pause()
    try {
      const path = await saveSrt(this.p)
      if (path) this.notice('已导出 ' + io.basename(path))
    } catch (error) {
      this.fail(error)
    }
  }
  reverse = (key: string) => {
    const item = findClip(this.p, key)
    if (!item) return
    const reversed = !item.clip.reverse
    if (
      this.edit(
        reversed ? '倒放' : '正放',
        (p) => reverseClip(p, key),
        { inspectorTab: 'speed' },
        item.clip.start,
      )
    ) {
      if (reversed && assetById(this.p, item.clip.assetId)?.channels)
        this.notice('已倒放并静音，可在音频属性恢复声音')
    }
  }
  freeze = (key: string, length = 240000) => {
    let id = ''
    if (
      this.edit('插入定格', (p) => {
        id = freezeFrame(p, key, this.deck.time, length)
      })
    ) {
      this.patch({ selected: [id], inspectorTab: 'speed' })
    }
  }
  split = () => {
    if (this.source) return
    let selected: string[] = []
    const ok = this.edit('分割', (p) => {
      selected = split(p, this.s.selected, this.s.target, this.deck.time)
    })
    if (ok) this.patch({ selected })
  }
  remove = (ripple = false) => {
    const ids = linked(this.p, this.s.selected)
    if (this.source || !ids.length) return
    const start = Math.min(...ids.map((k) => findClip(this.p, k)?.clip.start ?? 0))
    this.edit(
      ripple ? '波纹删除' : '删除片段',
      (p) => erase(p, ids, ripple),
      { selected: [] },
      ripple ? start : undefined,
    )
  }
  selectAll = () => {
    if (!this.source)
      this.select(this.p.tracks.filter((t) => !t.locked).flatMap((t) => t.clips.map((c) => c.id)))
  }
  copy = (cut = false) => {
    if (!this.s.selected.length || this.source) return
    try {
      const clipboard = tracks.copySelection(this.p, this.s.selected, this.s.target)
      this.patch({ clipboard })
      if (cut) this.remove()
      else this.notice('已复制 ' + clipboard.items.length + ' 个片段')
    } catch (e) {
      this.fail(e)
    }
  }
  paste = () => {
    const group = this.s.clipboard
    if (!group || this.source) return
    let selected: string[] = []
    if (
      this.edit('粘贴片段', (p) => {
        selected = tracks.pasteSelection(p, group, this.s.target, this.deck.time)
      })
    )
      this.patch({ selected })
  }
  move(key: string, target: string, to: number) {
    const keys = this.s.selected.includes(key) ? this.s.selected : [key]
    this.edit(
      '移动片段',
      (p) => tracks.moveSelected(p, keys, key, target, to),
      { target, selected: keys },
      to,
    )
  }
  trim(key: string, edge: Edge, to: number) {
    this.edit(
      '修剪片段',
      (p) => {
        tracks.trimLinked(p, key, edge, to)
      },
      { selected: [key] },
      edge === 'left' ? to : to - this.step,
    )
  }
  revealTrack(key: string) {
    requestAnimationFrame(() =>
      document
        .querySelector('[data-lane="' + key + '"]')
        ?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
  }
  addTrack(kind: Kind) {
    let target = ''
    if (
      this.edit(
        '添加' + tracks.kindLabel[kind] + '轨道',
        (p) => {
          target = tracks.addTrack(p, kind).id
        },
        { source: undefined, selected: [] },
      )
    ) {
      this.patch({ target })
      this.revealTrack(target)
    }
  }
  duplicateTrack(key: string) {
    let target = ''
    if (
      this.edit(
        '复制轨道',
        (p) => {
          target = tracks.duplicateTrack(p, key).id
        },
        { source: undefined, selected: [] },
      )
    ) {
      this.patch({ target })
      this.revealTrack(target)
      if (trackById(this.p, target)?.mute) this.notice('已复制轨道，副本默认静音以免声音叠加')
    }
  }
  async deleteTrack(key: string) {
    const track = trackById(this.p, key)
    if (!track) return
    if (
      track.clips.length &&
      !(await io.confirmAction(
        '要删除「' + track.name + '」和其中的 ' + track.clips.length + ' 个片段吗？可撤销此操作。',
      ))
    )
      return
    this.edit('删除轨道', (p) => tracks.deleteTrack(p, key))
  }
  toggleTrack(key: string, flag: 'mute' | 'hidden' | 'locked' | 'solo') {
    const title = { mute: '轨道静音', hidden: '画面可见性', locked: '轨道锁定', solo: '轨道独听' }[flag]
    const selected =
      flag === 'locked'
        ? this.s.selected.filter((id) => findClip(this.p, id)?.track.id !== key)
        : this.s.selected
    this.edit(title, (p) => tracks.toggleTrack(p, key, flag), { selected })
  }
  linkClips(enabled: boolean) {
    this.edit(enabled ? '联动片段' : '解除联动', (p) => tracks.setLinked(p, this.s.selected, enabled))
  }
  detach = (key = this.s.selected[0]) => {
    let trackId = ''
    if (
      this.edit('分离原声', (p) => {
        trackId = tracks.detachAudio(p, key).trackId
      })
    ) {
      this.revealTrack(trackId)
      this.notice('原声已移到独立音轨，与画面保持联动')
    }
  }
  async reattach(key = this.s.selected[0]) {
    const pair = findClip(this.p, key)?.clip.pairId
    const audio = this.p.tracks
      .filter((t) => t.kind === 'audio')
      .flatMap((t) => t.clips.filter((c) => c.pairId === pair))
    const video = this.p.tracks
      .filter((t) => t.kind === 'video')
      .flatMap((t) => t.clips.filter((c) => c.pairId === pair))
    if (!pair || !video.length) {
      this.notice('关联的画面已移除，可保留当前独立音频')
      return
    }
    if (
      audio.length &&
      !(await io.confirmAction(
        '将恢复这组画面的原声，并移除对应的 ' +
          audio.length +
          ' 个独立音频片段，包括对它们的修改。可撤销此操作。',
      ))
    )
      return
    let selected = ''
    if (
      this.edit('重连原声', (p) => {
        selected = tracks.reattachAudio(p, key)
      })
    )
      this.select([selected], findClip(this.p, selected)?.track.id)
  }
  muteClips(value: boolean) {
    this.edit(value ? '片段静音' : '恢复片段声音', (p) => {
      for (const key of this.s.selected) {
        const found = findClip(p, key)
        if (!found) continue
        const { track, clip } = found
        if (
          clip.freezeAt != null ||
          !assetById(p, clip.assetId)?.channels ||
          (track.kind === 'video' && clip.pairId)
        )
          continue
        writable(track)
        clip.mute = value
      }
    })
  }
  trimBy(edge: Edge, delta: number) {
    const c = findClip(this.p, this.s.selected[0])?.clip
    if (c) this.trim(c.id, edge, (edge === 'left' ? c.start : endOf(c)) + delta * this.step)
  }
  zoomAt(next: number, anchor?: number) {
    const viewport = document.querySelector<HTMLElement>('.track-scroll')
    const z = Math.max(0.25, Math.min(1200, next))
    if (viewport) {
      const x =
        anchor ??
        Math.min(
          viewport.clientWidth * 0.8,
          Math.max(0, (this.source ? 0 : this.deck.time / 240000) * this.s.zoom - viewport.scrollLeft),
        )
      const target = ((viewport.scrollLeft + x) * z) / this.s.zoom - x
      requestAnimationFrame(() => {
        viewport.scrollLeft = target
      })
    }
    this.patch({ zoom: z })
  }
  compactTracks = () => {
    const compact = !this.s.compact
    this.patch({ compact })
    try {
      localStorage.setItem('frameferry.compact', compact ? '1' : '0')
    } catch {
      /* in-memory only */
    }
    if (this.s.selected.length) this.revealTrack(this.s.target)
  }
  fit = () => {
    const scroller = document.querySelector<HTMLElement>('.track-scroll')
    if (!scroller || !lengthOf(this.p)) return
    scroller.scrollLeft = 0
    const gutter = document.querySelector('.track-title')?.clientWidth ?? 154
    this.zoomAt(((scroller.clientWidth - gutter - 20) * 240000) / lengthOf(this.p), 0)
  }
  requestExport = () => {
    if (this.s.busy || this.gesture || !lengthOf(this.p)) return
    this.deck.pause()
    this.patch({ modal: 'export', toast: undefined })
  }
  add = async (files: io.Input[]) => {
    if (!files.length || this.s.busy || this.s.modal) return
    if (files.length === 1 && /\.fferry$/i.test(io.mediaName(files[0]))) {
      this.open(files[0])
      return
    }
    const subtitles = files.filter((v) => /\.srt$/i.test(io.mediaName(v)))
    if (subtitles.length) {
      const media = files.filter((v) => !subtitles.includes(v))
      if (media.length) await this.add(media)
      for (const file of subtitles) await this.importSrt(file)
      return
    }
    this.deck.pause()
    this.patch({ binTab: 'media' })
    const added: Asset[] = [],
      errors: string[] = []
    let first: Asset | undefined
    try {
      this.patch({ busy: '读取素材 0 / ' + files.length })
      for await (const { index, file, result } of io.probeFiles(files)) {
        this.patch({ busy: '读取素材 ' + (index + 1) + ' / ' + files.length })
        try {
          if (result.status === 'rejected') throw result.reason
          const { asset, resource } = result.value
          if (asset.channels) this.deck.sound.prepareClock()
          const duplicate = [...this.p.assets, ...added].find(
            (a) => a.uri === asset.uri && a.fingerprint === asset.fingerprint,
          )
          if (duplicate) {
            if (!io.resources.get(duplicate.id)?.url) io.bind(duplicate, resource)
            else io.freeResource(resource)
            first ??= duplicate
          } else {
            added.push(asset)
            io.bind(asset, resource)
            first ??= asset
          }
        } catch (e) {
          errors.push(io.mediaName(file) + ' · ' + io.reason(e))
        }
      }
      this.patch({ busy: undefined })
      if (added.length)
        this.edit('导入素材', (p) => {
          p.assets.push(...added)
        })
      if (first) this.showSource(first)
      if (errors.length) this.notice(errors.slice(0, 3).join(' / '), true)
      else if (!added.length) this.notice('所选文件已在素材箱中')
    } finally {
      this.patch({ busy: undefined })
    }
  }
  pick = () => {
    this.deck.pause()
    void io.pickMedia().then(this.add).catch(this.fail)
  }
  sample = () => {
    void io.sampleFiles().then(this.add).catch(this.fail)
  }
  guard(action: () => void) {
    this.deck.pause()
    if (this.s.busy) return
    if (!this.s.dirty) {
      action()
      return
    }
    this.afterDiscard = action
    this.patch({ modal: 'discard' })
  }
  async discard(save: boolean) {
    if (save && !(await this.save())) return
    const action = this.afterDiscard
    this.patch({ modal: undefined })
    this.afterDiscard = undefined
    action?.()
  }
  requestNew = () => this.guard(() => this.patch({ modal: 'new' }))
  reset(p: Project, path?: string, revision?: string, recoveryKey?: string) {
    this.s.rough?.close()
    this.s.speech?.close()
    this.roughMarks.clear()
    this.gesture = undefined
    this.deck.reset()
    clearTextCache()
    clearAnalysis()
    this.recovery.reload(recoveryKey)
    io.clearBindings()
    previews.sourceList(p.assets)
    this.history = new History()
    if (recoveryKey) this.history.markSaved(-1)
    this.state = {
      ...initial(p),
      engine: this.s.engine,
      engineError: this.s.engineError,
      path,
      revision,
      dirty: this.history.dirty,
    }
    this.patch({})
    void this.deck.sync(p, undefined, 0)
  }
  requestCanvas = () => {
    if (this.s.busy || this.gesture) return
    this.deck.pause()
    this.timeline()
    this.patch({ modal: 'canvas' })
  }
  setLayout = (layout: Layout) => {
    this.edit('调整画幅', (p) => applyLayout(p, layout), { source: undefined })
    this.patch({ modal: undefined })
  }
  async layoutCopy(layout: Layout, name: string, path?: string) {
    if (this.s.busy || this.gesture || !name.trim()) return false
    this.deck.pause()
    const original = this.p,
      history = this.history
    // Keep the copy's identity and save path when undoing a layout change.
    const base = { ...original, id: id(), name: name.trim() }
    const transform: Change = (draft) => applyLayout(draft, layout)
    this.patch({ busy: '正在保存副本…' })
    try {
      const preview = produce(base, transform)
      const saved = await io.saveProject(preview, path, undefined, true)
      if (!saved || this.p !== original || this.history !== history) return false
      const next = history.commit(base, '调整画幅', transform)
      history.markSaved()
      this.apply(next, {
        path: saved.path,
        revision: saved.revision,
        modal: undefined,
        clipboard: undefined,
        recent: remember(saved.path, next.name),
        source: undefined,
        autoError: undefined,
      })
      this.notice('已打开副本 ' + io.basename(saved.path))
      return true
    } finally {
      this.patch({ busy: undefined })
    }
  }
  async save(as = false) {
    if (this.s.busy || this.gesture) return false
    this.deck.pause()
    const project = this.p,
      history = this.history,
      rev = history.revision
    try {
      this.patch({ busy: '正在保存工程…' })
      const saved = await io.saveProject(
        project,
        as ? undefined : this.s.path,
        as ? undefined : this.s.revision,
      )
      if (!saved || this.history !== history) return false
      history.markSaved(rev)
      this.patch({
        path: saved.path,
        revision: saved.revision,
        recent: remember(saved.path, project.name),
        dirty: history.dirty,
        autoSaved: undefined,
        autoError: undefined,
      })
      this.syncRecovery()
      this.notice('已保存 ' + io.basename(saved.path))
      return !history.dirty
    } catch (e) {
      this.fail(e)
      return false
    } finally {
      this.patch({ busy: undefined })
    }
  }
  private async openForExport(request: ExportRequest) {
    this.patch({ busy: '读取导出工程…' })
    try {
      const [engine, result] = await Promise.all([
        invoke<io.Capabilities>('capabilities'),
        io.loadProject(request.project),
      ])
      if (!engine.aac || !(engine.x264 || engine.vt)) throw Error('没有可用的 H.264 和 AAC 编码器')
      if (!lengthOf(result.project)) throw Error('时间线为空')
      this.patch({ engine })
      this.reset(result.project, request.project, result.revision)
      await this.hydrate(0, true)
      this.fit()
      this.patch({ exportRequest: request, modal: 'export', busy: '准备导出…' })
    } catch (err) {
      await finishExportRequest(io.reason(err))
    }
  }
  private async hydrate(at = 0, keepBusy = false) {
    const project = this.p,
      assets = project.assets
    let missing = 0
    const progress = (done: number) => '检查素材 ' + done + ' / ' + assets.length
    this.patch({ checkingMedia: true, busy: progress(0) })
    try {
      for await (const { index, result } of io.probeFiles(assets.map((a) => a.uri))) {
        if (project !== this.p) return
        const a = assets[index]
        if (result.status === 'fulfilled' && result.value.asset.fingerprint === a.fingerprint) {
          io.bind(a, result.value.resource)
          if (!keepBusy && a.channels) this.deck.sound.prepareClock()
        } else {
          missing++
          io.bind(a, {
            url: '',
            offline: result.status === 'rejected' ? io.reason(result.reason) : '文件内容已改变',
          })
        }
        this.patch({ busy: progress(index + 1) })
      }
      if (missing) this.notice(missing + ' 个素材离线或内容发生变更，点击离线素材重新链接', true)
      await this.deck.seek(at)
    } finally {
      if (project === this.p) this.patch({ checkingMedia: false, busy: keepBusy ? this.s.busy : undefined })
    }
  }
  open = (file?: io.Input, previous = false) =>
    this.guard(async () => {
      try {
        const chosen = file ?? (await io.pickProject())
        if (!chosen) return
        this.patch({ busy: '正在打开工程…' })
        let result: Awaited<ReturnType<typeof io.loadProject>>
        try {
          result = await io.loadProject(chosen, previous)
        } catch (error) {
          if (!io.desktop || previous || io.reason(error).includes('版本')) throw error
          const backup = await io.loadProject(chosen, true).catch(() => undefined)
          if (
            !backup ||
            !(await io.confirmAction('当前工程无法打开。要把上次保存的有效版本作为新副本打开吗？'))
          )
            throw error
          previous = true
          result = backup
        }
        const path = typeof chosen === 'string' ? chosen : chosen.name
        this.reset(result.project, previous ? undefined : path, previous ? undefined : result.revision)
        if (previous) {
          this.history.markSaved(-1)
          this.patch({ dirty: true })
          this.syncRecovery()
        } else this.patch({ recent: remember(path, result.project.name) })
        await this.hydrate()
        if (previous) this.notice('已载入上一次保存的版本，请另存为新工程。')
      } catch (e) {
        this.patch({ busy: undefined })
        this.fail(e)
      }
    })
  restore = (key: string) =>
    this.guard(async () => {
      try {
        this.patch({ busy: '正在恢复工程…' })
        const { project, cursor } = await getRecovery(key)
        this.reset(project, undefined, undefined, key)
        await this.hydrate(cursor)
        this.notice('已打开恢复副本，请另存为工程。手动保存版未被覆盖。')
      } catch (e) {
        this.patch({ busy: undefined, modal: undefined })
        this.fail(e)
      }
    })
  linkDialog = (key?: string) => {
    this.deck.pause()
    this.patch({ modal: 'link', relinkId: key, toast: undefined })
  }
  async relink(directory = false, file?: io.Input) {
    if (this.s.busy) return
    const key = this.s.relinkId
    const missing = this.p.assets.filter((a) => !io.resources.get(a.id)?.url)
    const targets = directory ? missing : this.p.assets.filter((a) => a.id === key)
    if (!targets.length) return
    const replacements = new Map<string, { asset: Asset; resource: io.Resource }>()
    try {
      this.patch({ busy: '核对文件…' })
      const matches = directory
        ? await io.directoryMatches(targets, typeof file === 'string' ? file : undefined)
        : undefined
      if (directory && !matches) return
      const chosen = directory ? undefined : (file ?? (await io.pickMedia(false))[0])
      if (!directory && !chosen) return
      for (const old of targets) {
        const candidate = chosen ?? matches?.get(old.fingerprint)
        if (!candidate) continue
        const { asset, resource } = await io.probe(candidate)
        if (asset.fingerprint !== old.fingerprint) {
          const clips = this.p.tracks.flatMap((t) => t.clips.filter((c) => c.assetId === old.id))
          const incompatible =
            old.kind !== asset.kind ||
            (old.channels > 0 && !asset.channels) ||
            (asset.kind !== 'image' &&
              clips.some((c) =>
                c.freezeAt != null
                  ? c.freezeAt >= asset.duration
                  : sourceEnd(c) > asset.duration + this.step - 1,
              ))
          if (directory || incompatible) {
            io.freeResource(resource)
            if (!directory) throw Error('文件不匹配，类型、音轨或可用时长不足')
            continue
          }
          if (
            !(await io.confirmAction(
              '文件指纹与原素材不同。确定用「' +
                asset.name +
                '」替换「' +
                old.name +
                '」的全部引用？可撤销此修改。',
            ))
          ) {
            io.freeResource(resource)
            return
          }
        }
        replacements.set(old.id, { asset: { ...asset, id: old.id }, resource })
      }
      if (!replacements.size) throw Error('所选目录没有找到指纹一致的离线素材')
      for (const { asset, resource } of replacements.values()) io.bind(asset, resource)
      this.deck.sound.reset()
      this.patch({ busy: undefined })
      const changed = this.edit('重新链接素材', (p) => {
        for (const [i, a] of p.assets.entries()) {
          const entry = replacements.get(a.id)
          if (entry) p.assets[i] = entry.asset
        }
      })
      if (!changed) io.syncBindings(this.p)
      this.patch({ modal: undefined, relinkId: undefined })
      this.notice('已连接 ' + replacements.size + ' 项素材')
    } catch (e) {
      this.patch({ modal: undefined })
      this.fail(e)
    } finally {
      this.patch({ busy: undefined })
    }
  }
}
export const editor = new Editor()
export const useEditor = () => useSyncExternalStore(editor.subscribe, editor.snapshot)
export const useDeck = () => useSyncExternalStore(editor.deck.subscribe, editor.deck.snapshot)
