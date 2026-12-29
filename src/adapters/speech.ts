import { Channel, invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { SpeechPlan } from '../render/speech'
import type { SpeechResult } from '../core/speech'
import { desktop } from './media'

export const recommendedModel = 'large-v3-turbo-q5_0' as const
export const modelNames = {
  [recommendedModel]: 'Turbo Q5',
  'large-v3-turbo': 'Turbo 原精度',
  small: 'Small',
  base: 'Base',
  tiny: 'Tiny',
}
export type Model = keyof typeof modelNames
export const modelOrder = Object.keys(modelNames) as Model[]
export const languages = {
  zh: '普通话',
  auto: '自动检测',
  en: '英语',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
}
export type Language = keyof typeof languages
export interface ModelCatalog {
  attached?: Model | null
  engine: boolean
  models: {
    name: Model
    filename?: string | null
    bundled: boolean
    problem?: 'missing' | 'damaged' | null
    bytes: number
    origin?: 'ggml' | 'converted' | null
    available: boolean
  }[]
}
export type LocalModel = ModelCatalog['models'][number]
export function preferredModel(catalog: ModelCatalog, preferred?: string | null): Model {
  const ready = modelOrder.filter((name) => catalog.models.some((m) => m.name === name && m.available))
  // Keep existing installations on their selected model. A new installation
  // without a remembered file can use the bundled one immediately.
  return (
    ready.find((name) => name === preferred) ??
    ready.find((name) => catalog.models.some((m) => m.name === name && m.filename)) ??
    ready[0] ??
    catalog.models.find((m) => m.name === preferred && m.problem)?.name ??
    catalog.models.find((m) => m.problem)?.name ??
    recommendedModel
  )
}
export interface SpeechProgress {
  phase: 'verify' | 'decode' | 'recognize' | 'cpu' | 'complete'
  done: number
  total: number
}
export const listModels = () => invoke<ModelCatalog>('speech_models')
export const forgetModel = (model: Model) => invoke<ModelCatalog>('forget_speech_model', { model })
export async function pickModel() {
  return open({
    title: '选择多语语音模型',
    multiple: false,
    filters: [{ name: 'Whisper GGML 多语模型', extensions: ['bin'] }],
  })
}
export const attachModel = (path: string) => invoke<ModelCatalog>('attach_speech_model', { path })

export async function transcribe(
  plan: SpeechPlan,
  settings: { language: Language; model: Model; cpu: boolean },
  signal: AbortSignal,
  progress: (value: SpeechProgress) => void,
) {
  if (!desktop) throw Error('本地语音识别需使用桌面版')
  signal.throwIfAborted()
  const job = crypto.randomUUID(),
    channel = new Channel<SpeechProgress>()
  const cancel = () => void invoke('cancel_speech', { job }).catch(() => {})
  let running = true
  channel.onmessage = (value) => {
    if (!running) return
    if (signal.aborted) cancel()
    else progress(value)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const result = await invoke<SpeechResult[]>('transcribe_speech', {
      request: { plan, language: settings.language, model: settings.model, cpu: settings.cpu },
      progress: channel,
      job,
    })
    signal.throwIfAborted()
    return result
  } finally {
    running = false
    signal.removeEventListener('abort', cancel)
  }
}
