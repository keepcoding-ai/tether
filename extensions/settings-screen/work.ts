// What one settings page would lose if it went away (app/renderer/pane-work.ts has the contract): the texts typed and not
// saved, and the writes and resets in progress. It is kept by key, apart from the rows, so a list drawn again (or one
// without the row) loses nothing. No DOM: the page says what happened and draws what this says. In memory only, and no
// text goes into an id, a label, a log or a message made here.
//
// The answers may come in any order. Each write or reset has a number and the revision of the text it carries: only the
// highest number that worked says the value in force, and an answer touches the text (and its error) only if that is
// still the text it carried.
import type { PaneWork, PendingItem } from '../../app/renderer/pane-work.ts'
import type { SettingEntry, SettingWriteResult } from '../../app/shared/api.ts'
import type { SettingSchema, SettingValue } from '../../app/shared/vscode-configuration-registry.ts'
import { createValidator, parseValue, settingTitle } from './rules.ts'

export const WRITE_DEBOUNCE = 500

/**
 * How long one `settle` waits, for everything. It must be shorter than the core's `SETTLE_MS` (app/renderer/pane-leave.ts):
 * past that one the pane stays open with no question, so one that never gets its answer could not be closed.
 */
export const SETTLE_LIMIT = 3_000

/** The revision of what carries no text (a switch, a select). */
const NO_TEXT = -1

interface Op {
  seq: number
  /** What is written; undefined: a reset. */
  value: SettingValue | undefined
  rev: number
  done: Promise<void>
}

/** One setting, also while the list does not have it. */
export interface Field {
  readonly key: string
  title: string
  /** As last known; undefined before the first list. */
  entry: SettingEntry | undefined
  /** Whether the list has it now. */
  listed: boolean
  /** The text that is not the value in force (carried by an operation or not); undefined: the field shows the value. */
  text: string | undefined
  rev: number
  /** Why the text cannot be written. */
  invalid: string | null
  /** Why the last write or reset did not work. */
  refusal: string | null
  /** She edited this text here, and it was not refused: leaving the field writes it. Never a text given back. */
  edited: boolean
  /** It writes itself at the deadline (the timer is off while the page is leaving). */
  due: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  ops: Op[]
  /** The last operation started, and the last one that worked. */
  started: number
  worked: number
  /** When that one's answer came: a read of the list that began before may have an older value. */
  answered: number
}

export interface WorkDeps {
  set(key: string, value: SettingValue): Promise<SettingWriteResult>
  reset(key: string): Promise<SettingWriteResult>
  /** Draws the field's text and error. */
  paint(field: Field): void
  /** Something was written: the list must be read again. */
  written(): void
}

/** A text leaves the draft once it is given back, so trying again never gives it back twice. */
class SettingsDraft {
  readonly texts = new Map<string, { title: string; text: string; refusal: string | null }>()
}

/** The setting is edited as a text (not with a switch or a select). */
export function isText(schema: SettingSchema): boolean {
  return schema.type !== 'boolean' && !(schema.type === 'string' && schema.enum)
}

/** Whether the text stands for the value ("10.0" is 10). */
export function standsFor(schema: SettingSchema, text: string, value: SettingValue): boolean {
  return createValidator(schema)(text) === null && parseValue(schema, text) === value
}

export class SettingsWork implements Required<PaneWork> {
  private readonly deps: WorkDeps
  private readonly fields = new Map<string, Field>()
  /** Numbers the operations, the texts and the reads of the list, all in one order. */
  private clock = 0
  private leaves = 0
  private disposed = false
  /** Ends each `settle` that still waits. */
  private readonly waits = new Set<() => void>()

  constructor(deps: WorkDeps) { this.deps = deps }

  // ---------- the list

  /** A read of the list begins: what `list` takes back with its answer. */
  reading(): number { return ++this.clock }

  /**
   * The list read since `since`, as it must be shown: a setting written meanwhile keeps the value written, since the read
   * may be older (`written` asks for another).
   */
  list(entries: readonly SettingEntry[], since: number): SettingEntry[] {
    const keys = new Set(entries.map(e => e.key))
    for (const f of this.fields.values()) {
      if (keys.has(f.key)) continue
      f.listed = false
      this.stop(f)
    }
    return entries.map(entry => {
      const f = this.field(entry.key)
      const other = !f.entry || JSON.stringify(f.entry.schema) !== JSON.stringify(entry.schema)
      const { value, configured } = !other && f.answered > since ? f.entry! : entry
      f.entry = { ...entry, value, configured }
      f.title = settingTitle(entry)
      f.listed = true
      if (other && f.text !== undefined) {
        if (f.invalid) f.edited = false // valid only now: not by an edit of hers
        f.invalid = this.check(f, f.text)
        if (f.invalid || !isText(entry.schema)) this.stop(f)
      }
      // A refusal with no text to fix is gone with the next list; a switch or a select keeps it until it works.
      if (f.text === undefined && isText(entry.schema)) f.refusal = null
      this.reconcile(f)
      return f.entry
    })
  }

  field(key: string): Field {
    let f = this.fields.get(key)
    if (!f) {
      f = {
        key, title: key, entry: undefined, listed: false, text: undefined, rev: ++this.clock, invalid: null, refusal: null,
        edited: false, due: false, timer: undefined, ops: [], started: 0, worked: 0, answered: 0,
      }
      this.fields.set(key, f)
    }
    return f
  }

  // ---------- what she does

  /** She edited the text. `waits`: it may write itself at the deadline. */
  input(f: Field, text: string, waits: boolean): void {
    if (this.disposed) return
    this.stop(f)
    this.setText(f, text)
    f.edited = true
    this.reconcile(f)
    if (waits && f.text !== undefined && !f.invalid && !this.carried(f)) { f.due = true; this.arm(f) }
    this.deps.paint(f)
  }

  /** She left the field. */
  change(f: Field): void {
    if (this.leaves === 0) this.flush(f)
  }

  /** Enter: an act of hers, which also writes a text given back. */
  enter(f: Field): void { this.flush(f, true) }

  /** A switch or a select: written at once. */
  choose(f: Field, value: SettingValue): void { this.run(f, value, NO_TEXT) }

  /** ↺. It carries the text on the screen, which is pending again if the reset does not work. */
  reset(f: Field): void {
    if (this.disposed) return
    this.stop(f)
    f.edited = false
    f.invalid = f.refusal = null
    this.run(f, undefined, f.entry && isText(f.entry.schema) ? f.rev : NO_TEXT)
    this.deps.paint(f)
  }

  // ---------- PaneWork

  pending(): PendingItem[] {
    if (this.disposed) return []
    return [...this.fields.values()].flatMap(f => [
      ...f.ops.map(o => ({ id: `op:${f.key}:${o.seq}`, label: `${o.value === undefined ? 'restaurando' : 'salvando'}: ${f.title}`, movable: false })),
      ...(this.isDraft(f) ? [{ id: `text:${f.key}:${f.rev}`, label: `não salvo: ${f.title}`, movable: true, ...(this.savable(f) ? { saves: true as const } : {}) }] : []),
    ])
  }

  /** What Enter would write: a listed, valid text that was not refused. */
  private savable(f: Field): boolean {
    return f.listed && f.entry !== undefined && isText(f.entry.schema) && !f.invalid && !f.refusal
  }

  /**
   * Writes what only waits for its deadline and waits for everything in progress, up to `SETTLE_LIMIT` in all. Always true:
   * what was not saved (invalid, refused, given back) and what has no answer yet are still pending, and go in the question.
   * Past the limit nothing is cancelled or sent again, and this call writes nothing more.
   */
  async settle(): Promise<boolean> {
    if (this.disposed) return true
    await this.write(f => f.due)
    return true
  }

  /**
   * "Salvar e fechar": writes every text `savable` says, as Enter does (a text given back included), and waits for the
   * answers, up to `SETTLE_LIMIT`. True only when none of them is a draft any more: one refused keeps its message, and the
   * pane stays.
   */
  async savePending(): Promise<boolean> {
    if (this.disposed) return false
    const owed = [...this.fields.values()].filter(f => this.isDraft(f) && this.savable(f))
    await this.write(f => owed.includes(f), true)
    return !this.disposed && owed.every(f => !this.isDraft(f))
  }

  /** Writes the fields `which` picks and waits for everything in progress, up to `SETTLE_LIMIT` in all. */
  private async write(which: (f: Field) => boolean, byHand = false): Promise<void> {
    let over = false
    let end = (): void => {}
    const ended = new Promise<void>(resolve => { end = () => { over = true; resolve() } })
    const limit = setTimeout(end, SETTLE_LIMIT)
    this.waits.add(end)
    try {
      let first = true
      while (!over) {
        for (const f of this.fields.values()) if (f.due || (first && which(f))) this.flush(f, byHand && first && which(f))
        first = false
        if (this.ops().length === 0) break
        for (let ops = this.ops(); ops.length > 0 && !over; ops = this.ops()) await Promise.race([Promise.all(ops.map(o => o.done)), ended])
      }
    } finally {
      clearTimeout(limit)
      this.waits.delete(end)
    }
  }

  capture(): unknown {
    if (this.disposed) return undefined
    const draft = new SettingsDraft()
    for (const f of this.fields.values()) if (this.isDraft(f)) draft.texts.set(f.key, { title: f.title, text: f.text!, refusal: f.refusal })
    return draft.texts.size > 0 ? draft : undefined
  }

  /** Writes nothing. A field with another text, or with something in progress, keeps it: its part stays in the draft. */
  restore(draft: unknown): boolean {
    if (this.disposed || !(draft instanceof SettingsDraft)) return false
    for (const [key, { title, text, refusal }] of [...draft.texts]) {
      const f = this.field(key)
      if (f.ops.length > 0 || (f.text !== undefined && f.text !== text)) continue
      draft.texts.delete(key)
      if (f.text === text) continue
      if (!f.entry) f.title = title
      this.setText(f, text)
      f.refusal = refusal
      this.reconcile(f)
      this.deps.paint(f)
    }
    return draft.texts.size === 0
  }

  leaving(): () => void {
    this.leaves++
    for (const f of this.fields.values()) clearTimeout(f.timer)
    let undone = false
    return () => {
      if (undone) return
      undone = true
      this.leaves--
      for (const f of this.fields.values()) if (f.due) this.arm(f)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const f of this.fields.values()) this.stop(f)
    for (const end of this.waits) end()
  }

  // ---------- the texts

  private check(f: Field, text: string): string | null {
    return f.entry && isText(f.entry.schema) ? createValidator(f.entry.schema)(text) : null
  }

  /** Another text, or none: what was known of the one before goes. */
  private setText(f: Field, text: string | undefined): void {
    f.text = text
    f.rev = ++this.clock
    f.invalid = text === undefined ? null : this.check(f, text)
    f.refusal = null
    f.edited = false
  }

  /** Drops a text that is the value in force; one that is already being written goes with that write. */
  private reconcile(f: Field): void {
    if (f.text === undefined || !f.entry || !isText(f.entry.schema)) return
    const last = f.ops.findLast(o => o.seq > f.worked)
    const value = last ? last.value : f.entry.value
    if (value === undefined || !standsFor(f.entry.schema, f.text, value)) return
    this.stop(f)
    if (last) last.rev = f.rev
    else this.setText(f, undefined)
  }

  private carried(f: Field): boolean { return f.ops.some(o => o.rev === f.rev) }

  private isDraft(f: Field): boolean { return f.text !== undefined && !this.carried(f) }

  // ---------- writing

  private stop(f: Field): void {
    clearTimeout(f.timer)
    f.timer = undefined
    f.due = false
  }

  private arm(f: Field): void {
    clearTimeout(f.timer)
    if (this.leaves === 0 && !this.disposed) f.timer = setTimeout(() => { this.flush(f) }, WRITE_DEBOUNCE)
  }

  private flush(f: Field, byHand = false): void {
    this.stop(f)
    if (!f.listed || !f.entry || !isText(f.entry.schema) || !this.isDraft(f)) return
    if (f.invalid || f.refusal || !(f.edited || byHand)) return
    this.run(f, parseValue(f.entry.schema, f.text!), f.rev)
  }

  private ops(): Op[] { return [...this.fields.values()].flatMap(f => f.ops) }

  private run(f: Field, value: SettingValue | undefined, rev: number): void {
    if (this.disposed) return
    const op: Op = { seq: ++this.clock, value, rev, done: Promise.resolve() }
    f.started = op.seq
    f.ops.push(op)
    const ask = async (): Promise<SettingWriteResult> => {
      // Its error is not shown: it could quote the value.
      try { return await (value === undefined ? this.deps.reset(f.key) : this.deps.set(f.key, value)) } catch {
        return { ok: false, message: value === undefined ? 'Não foi possível restaurar o padrão.' : 'Não foi possível salvar.' }
      }
    }
    op.done = ask().then(result => { this.ended(f, op, result) })
  }

  /** Synchronous: between the operation and the text it gives back, nothing finds both gone. */
  private ended(f: Field, op: Op, result: SettingWriteResult): void {
    f.ops.splice(f.ops.indexOf(op), 1)
    if (this.disposed) return
    if (result.ok && op.seq > f.worked) {
      f.worked = op.seq
      f.answered = ++this.clock
      if (f.entry) f.entry = { ...f.entry, value: op.value ?? f.entry.schema.default, configured: op.value !== undefined }
    }
    if (op.rev === NO_TEXT) {
      if (op.seq === f.started) f.refusal = result.ok ? null : result.message
    } else if (op.rev === f.rev) {
      if (result.ok) { if (!f.ops.some(o => o.rev === f.rev && o.seq > op.seq)) this.setText(f, undefined) }
      else if (!this.carried(f)) {
        f.refusal = result.message
        f.invalid = f.text === undefined ? null : this.check(f, f.text)
        f.edited = false
      }
    }
    this.reconcile(f)
    this.deps.paint(f)
    if (result.ok) this.deps.written()
  }
}
