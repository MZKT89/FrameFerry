import { useSyncExternalStore } from 'react'
import {
  type Model,
  type Language,
  type ModelCatalog,
  type SpeechProgress,
  preferredModel,
  recommendedModel,
  attachModel,
  forgetModel,
  listModels,
  pickModel,
  transcribe,
} from './adapters/speech'
import { desktop, reason } from './adapters/media'
import { speechCues, type DraftCue, type SpeechSettings } from './core/speech'
import { speechPlan, type SpeechScope } from './render/speech'
import { type Project, mainTrack } from './core/project'
import type { Range } from './core/time'
import { captionStyles, type CaptionStyle } from './core/captionStyles'

const preference = 'frameferry.speech.model'
function savedModel() {
  try {
    return localStorage.getItem(preference)
  } catch {
    return null
  }
}
function rememberModel(name: Model) {
  try {
    localStorage.setItem(preference, name)
  } catch {
    // Keeping the selection for this session is enough in private storage.
  }
}

interface Options extends SpeechSettings {
  source: string
  range: boolean
  model: Model
  cpu: boolean
  language: Language
}
interface State {
  catalog?: ModelCatalog
  checking: boolean
  options: Options
  preset: CaptionStyle
  progress?: SpeechProgress
  error?: string
  modelError?: boolean
  cancelling?: boolean
  draft?: DraftCue[]
  changed: boolean
}
export function sourceScope(options: Options, selected: string[], mark?: Range): SpeechScope {
  const range = options.range ? mark : undefined
  if (options.range && !range) throw Error('请先在时间线上设置入点或出点')
  if (options.source === 'mix') return { source: 'mix', range }
  if (options.source === 'selection') return { source: 'selection', clips: [...selected], range }
  return { source: 'track', track: options.source, range }
}
function initialSource(p: Project, selected: string[]) {
  for (const option of ['selection', mainTrack(p).id]) {
    try {
      speechPlan(
        p,
        option === 'selection'
          ? { source: 'selection', clips: selected }
          : { source: 'track', track: option },
      )
      return option
    } catch {
      /* No usable sound here. Try the next scope. */
    }
  }
  return 'mix'
}
export class SpeechReview {
  private state: State
  private readonly listeners = new Set<() => void>()
  private task?: AbortController
  private disposed = false
  private snapshotInput?: { project: string; scope: SpeechScope; signature: string }
  constructor(p: Project, selected: string[], marked: boolean) {
    this.state = {
      checking: false,
      changed: false,
      preset: captionStyles[p.sequence.height > p.sequence.width ? 4 : 0],
      options: {
        source: initialSource(p, selected),
        range: marked,
        language: 'zh',
        model: recommendedModel,
        cpu: false,
        splitPauses: true,
        keepPunctuation: true,
        maxChars: p.sequence.height > p.sequence.width ? 13 : 18,
      },
    }
  }
  read = () => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private patch(update: Partial<State>) {
    if (this.disposed) return
    this.state = { ...this.state, ...update }
    this.listeners.forEach((fn) => fn())
  }
  close() {
    this.disposed = true
    this.task?.abort()
    this.snapshotInput = undefined
    this.listeners.clear()
  }
  async models(action: 'check' | 'select' | 'forget' = 'check', input?: string) {
    if (!desktop || this.disposed || this.state.checking || this.task || this.state.draft) return
    this.patch({ checking: true, error: undefined, modelError: false })
    try {
      let catalog: ModelCatalog
      let name: Model = this.state.options.model
      if (action === 'select') {
        const path = input ?? (await pickModel())
        if (!path || this.disposed) return
        catalog = await attachModel(path)
        name = catalog.attached ?? name
      } else {
        catalog = action === 'forget' ? await forgetModel(name) : await listModels()
        name = preferredModel(catalog, action === 'forget' ? name : savedModel())
      }
      if (action !== 'check' && !this.disposed) rememberModel(name)
      this.patch({ catalog, options: { ...this.state.options, model: name } })
    } catch (e) {
      this.patch({ error: reason(e), modelError: true })
    } finally {
      this.patch({ checking: false })
    }
  }
  configure(values: Partial<Options>) {
    if (this.disposed || this.task || this.state.checking || this.state.draft) return
    if (values.model && this.state.catalog?.models.some((m) => m.name === values.model && m.available))
      rememberModel(values.model)
    this.patch({ options: { ...this.state.options, ...values }, error: undefined })
  }
  reset() {
    if (this.task) return
    this.snapshotInput = undefined
    this.patch({ draft: undefined, error: undefined, changed: false })
  }
  cancel = () => {
    if (!this.task) return
    this.patch({ cancelling: true })
    this.task.abort()
  }
  matches(p: Project) {
    const input = this.snapshotInput
    if (!input || input.project !== p.id) return false
    try {
      return input.signature === JSON.stringify(speechPlan(p, input.scope))
    } catch {
      return false
    }
  }
  async start(p: Project, selected: string[], mark?: Range) {
    const { options, checking, draft } = this.state
    if (this.disposed || this.task || checking || draft) return
    const task = (this.task = new AbortController())
    this.patch({
      error: undefined,
      modelError: false,
      cancelling: false,
      progress: { phase: 'verify', done: 0, total: 1 },
    })
    try {
      const scope = sourceScope(options, selected, mark)
      const plan = speechPlan(p, scope)
      const result = await transcribe(plan, options, task.signal, (progress) => this.patch({ progress }))
      if (task.signal.aborted) return
      const cues = speechCues(result, plan.fps, options)
      if (!cues.length) throw Error('没有识别到清晰语音，请检查轨道、音量和语言')
      this.snapshotInput = { project: p.id, scope, signature: JSON.stringify(plan) }
      this.patch({ draft: cues, changed: false })
    } catch (e) {
      if (!task.signal.aborted)
        this.patch({ error: reason(e), modelError: this.state.progress?.phase === 'verify' })
    } finally {
      this.task = undefined
      this.patch({ progress: undefined, cancelling: false })
    }
  }
  setStyle(preset: CaptionStyle) {
    if (this.state.draft) this.patch({ preset, changed: true })
  }
  update(index: number, content?: string) {
    const draft = this.state.draft?.slice()
    if (!draft?.[index]) return
    if (content == null) draft.splice(index, 1)
    else draft[index] = { ...draft[index], content }
    this.patch({ draft, changed: true })
  }
}
export const useSpeech = (review: SpeechReview) => useSyncExternalStore(review.subscribe, review.read)
