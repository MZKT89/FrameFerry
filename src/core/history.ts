import { reconcileTransitions } from './transitions'
import { enablePatches, produceWithPatches, applyPatches, type Patch, type Draft } from 'immer'
import { checkProject, type Project } from './project'

enablePatches()
export type Change = (p: Draft<Project>) => void
interface Step {
  merge?: string
  at: number
  name: string
  redo: Patch[]
  undo: Patch[]
  before: number
  after: number
  bytes: number
}
export class History {
  private past: Step[] = []
  private future: Step[] = []
  private current = 0
  private serial = 0
  private saved = 0
  private bytes = 0
  get dirty() {
    return this.current !== this.saved
  }
  get revision() {
    return this.current
  }
  get undoName() {
    return this.past.at(-1)?.name
  }
  get redoName() {
    return this.future.at(-1)?.name
  }
  markSaved(rev = this.current) {
    this.saved = rev
  }
  commit(p: Project, name: string, change: Change, merge?: string) {
    const [next, redo, undo] = produceWithPatches(p, (q) => {
      change(q)
      reconcileTransitions(q)
    })
    if (!redo.length) return p
    checkProject(next)
    const at = Date.now()
    const prev = this.past.at(-1)
    let before = this.current,
      back = undo
    // Merge nearby keystrokes on the same leaf without crossing a save or undo.
    if (
      merge &&
      prev?.merge === merge &&
      at - prev.at < 1200 &&
      at >= prev.at &&
      !this.future.length &&
      this.current !== this.saved &&
      prev.redo.length === 1 &&
      redo.length === 1 &&
      prev.redo[0].op === 'replace' &&
      redo[0].op === 'replace' &&
      JSON.stringify(prev.redo[0].path) === JSON.stringify(redo[0].path)
    ) {
      this.past.pop()
      this.bytes -= prev.bytes
      before = prev.before
      back = prev.undo
    }
    const step = {
      name,
      merge,
      at,
      redo,
      undo: back,
      before,
      after: ++this.serial,
      bytes: JSON.stringify([redo, back]).length * 2,
    }
    this.current = step.after
    this.past.push(step)
    this.future = []
    this.bytes += step.bytes
    while (this.past.length > 1 && (this.bytes > 32 * 1024 * 1024 || this.past.length > 512))
      this.bytes -= this.past.shift()!.bytes
    return next
  }
  undo(p: Project) {
    const step = this.past.pop()
    if (!step) return p
    this.future.push(step)
    this.current = step.before
    this.bytes -= step.bytes
    return applyPatches(p, step.undo)
  }
  redo(p: Project) {
    const step = this.future.pop()
    if (!step) return p
    this.past.push(step)
    this.current = step.after
    this.bytes += step.bytes
    return applyPatches(p, step.redo)
  }
}
