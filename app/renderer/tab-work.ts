// What a terminal's tab shows of the commands its agent left in the background (SlotState.work): the mark, the tooltip's
// lines, the extensions that count the steps (TetherUi.panes.registerWorkSource) and which ends the person has seen.
// Pure (no DOM, unit-tested); terminal-tab.ts puts it in the view and pane-tab.ts draws the mark.
//
// No timer: Chromium reads a `title` only when the pointer moves, so a text that changed under a still pointer would not be
// seen. The sign's age is the one of the moment the tab was read with the pointer (or the keyboard) on it, and is left out
// while nobody looks: a read then has nothing new to draw.
import type { IDisposable } from '../shared/vscode-lifecycle.ts'
import type { SlotState, SlotWorkEnd, SlotWorkItem } from '../../src/daemon/protocol.ts'
import type { PaneWorkSource } from './ext-api.ts'
import type { PaneTabMark } from './pane-tab-rules.ts'

/** What a source says of a command, checked. */
export interface WorkReading { steps?: { done: number; total: number }; signAt?: number }

/** What the tab shows of the slot's commands. No mark: nothing runs and the person has seen every end. */
export interface SlotTabWork { mark?: PaneTabMark; lines: readonly string[] }

/** The most commands the tooltip names. */
export const WORK_LINES_MAX = 5
/** How far ahead of this clock a sign may be (two clocks); past it the time is wrong and is not shown. */
const SIGN_AHEAD_MS = 60_000

// ---------- the texts ----------

const two = (n: number): string => String(n).padStart(2, '0')

/** "16h40"; with the day when it is not today's. Undefined for a time that can not be read. */
function clockText(iso: string, now: number): string | undefined {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return undefined
  const at = `${two(d.getHours())}h${two(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? at : `${two(d.getDate())}/${two(d.getMonth() + 1)} às ${at}`
}

function ageText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `há ${s} s`
  if (s < 3600) return `há ${Math.floor(s / 60)} min`
  return s < 86_400 ? `há ${Math.floor(s / 3600)} h` : `há ${Math.floor(s / 86_400)} d`
}

const ENDED: Record<SlotWorkEnd['how'], string> = {
  completed: 'bem', failed: 'com falha', killed: 'parado', unknown: 'sem saber como',
}

function endText({ how, code, at }: SlotWorkEnd, now: number): string {
  const when = clockText(at, now)
  return `acabou ${ENDED[how]}${how === 'failed' && code !== undefined ? ` (código ${code})` : ''}${when ? ` ${when.includes('/') ? 'em' : 'às'} ${when}` : ''}`
}

/** One command in the tooltip: its title, how far it is (or how it ended) and, when `sign` is asked for, how old its last sign is. */
export function workLine(w: SlotWorkItem, reading: WorkReading | undefined, now: number, sign: boolean): string {
  if (w.end) return `${w.title} · ${endText(w.end, now)}`
  const since = clockText(w.since, now)
  const parts = [w.title, reading?.steps ? `passo ${reading.steps.done} de ${reading.steps.total}` : since ? `rodando desde ${since}` : 'rodando']
  if (sign && reading?.signAt !== undefined && reading.signAt - now <= SIGN_AHEAD_MS) parts.push(`sinal ${ageText(now - reading.signAt)}`)
  return parts.join(' · ')
}

// ---------- the choice ----------

const newestFirst = (key: (w: SlotWorkItem) => string) => (a: SlotWorkItem, b: SlotWorkItem): number => Date.parse(key(b)) - Date.parse(key(a))

/**
 * The mark: the newest running command whose steps are known, else the dot of what runs, else how the last one ended (only
 * while `unseen`). The tooltip: what runs first, then what ended, the newest first in each.
 */
export function slotTabWork(
  work: readonly SlotWorkItem[], readings: ReadonlyMap<string, WorkReading>, now: number, opts: { sign: boolean; unseen(w: SlotWorkItem): boolean },
): SlotTabWork | undefined {
  if (work.length === 0) return undefined
  const running = work.filter(w => !w.end).sort(newestFirst(w => w.since))
  const ended = work.filter(w => w.end).sort(newestFirst(w => w.end!.at))
  const all = [...running, ...ended]
  const lines = all.slice(0, WORK_LINES_MAX).map(w => workLine(w, readings.get(w.id), now, opts.sign))
  if (all.length > WORK_LINES_MAX) lines.push(`e mais ${all.length - WORK_LINES_MAX}`)
  const tip = lines.join('\n')
  if (running.length > 0) {
    const steps = running.map(w => readings.get(w.id)?.steps).find(s => s !== undefined)
    return { mark: steps ? { kind: 'work', state: 'steps', ...steps, tip } : { kind: 'work', state: 'running', tip }, lines }
  }
  const last = ended[0]!
  if (!opts.unseen(last)) return { lines }
  return { mark: { kind: 'work', state: last.end!.how, tip }, lines }
}

// ---------- the sources ----------

/** What an extension answered, by command: anything malformed is dropped, field by field. */
export function checkReadings(answer: unknown): Map<string, WorkReading> {
  const out = new Map<string, WorkReading>()
  if (!Array.isArray(answer)) return out
  for (const item of answer as unknown[]) {
    if (typeof item !== 'object' || item === null) continue
    const { id, done, total, signAt } = item as Record<string, unknown>
    if (typeof id !== 'string' || out.has(id)) continue
    const reading: WorkReading = {}
    if (Number.isSafeInteger(done) && Number.isSafeInteger(total) && (done as number) >= 0 && (total as number) >= 1) reading.steps = { done: done as number, total: total as number }
    const at = typeof signAt === 'string' ? Date.parse(signAt) : NaN
    if (!Number.isNaN(at)) reading.signAt = at
    if (reading.steps || reading.signAt !== undefined) out.set(id, reading)
  }
  return out
}

/** Runs a source's code: its mistake must not take the tab with it, not even a late one. */
function guarded<T>(what: string, run: () => T): T | undefined {
  const failed = (err: unknown): undefined => { console.error(`panes.registerWorkSource ${what}`, err); return undefined }
  try {
    const out = run()
    if (out instanceof Promise) out.catch(failed)
    return out
  } catch (err) { return failed(err) }
}

export interface TabWorkDeps {
  slotOf(id: string): SlotState | undefined
  /** Reads a pane's tab again (it draws only what differs); without an id, every tab's. */
  refresh(id?: string): void
  now?(): number
}

export class TabWork {
  private readonly deps: TabWorkDeps
  private readonly sources = new Set<PaneWorkSource>()
  /** The panes whose tab has the pointer or the keyboard. */
  private readonly looked = new Set<string>()
  /** Per slot, the ends the person has seen, among the ones its state still has. */
  private readonly seenEnds = new Map<string, Set<string>>()

  constructor(deps: TabWorkDeps) { this.deps = deps }

  register(given: PaneWorkSource): IDisposable {
    // Its own object: the same source given twice is two registrations.
    const source: PaneWorkSource = { read: id => given.read(id), look: id => given.look?.(id), onDidChange: l => given.onDidChange(l) }
    this.sources.add(source)
    const sub = guarded('onDidChange', () => source.onDidChange(id => { if (this.sources.has(source)) this.deps.refresh(id) }))
    this.deps.refresh()
    return {
      dispose: () => {
        if (!this.sources.delete(source)) return
        guarded('onDidChange dispose', () => sub?.dispose())
        this.deps.refresh()
      },
    }
  }

  /** What the tab of a slot shows now; undefined with no command. */
  viewOf(id: string): SlotTabWork | undefined {
    const work = this.deps.slotOf(id)?.work
    if (!work?.length) return undefined
    const seen = this.seenEnds.get(id)
    return slotTabWork(work, this.readingsOf(id), this.deps.now?.() ?? Date.now(), { sign: this.looked.has(id), unseen: w => !seen?.has(endKey(w)) })
  }

  /** The pointer (or the keyboard) came to the tab, or left it: the sources go for the last sign of what runs there. */
  look(id: string, on: boolean): void {
    if (!on) { this.looked.delete(id); return }
    this.looked.add(id)
    if (this.deps.slotOf(id)?.work?.some(w => !w.end)) for (const s of [...this.sources]) guarded('look', () => s.look?.(id))
  }

  /** The person has the pane in front of them: what ended there is seen. True when an end was not seen before. */
  seen(id: string): boolean {
    const ends = (this.deps.slotOf(id)?.work ?? []).filter(w => w.end).map(endKey)
    const before = this.seenEnds.get(id)
    if (ends.length > 0) this.seenEnds.set(id, new Set(ends)); else this.seenEnds.delete(id)
    return ends.some(e => !before?.has(e))
  }

  /** The slot is gone. */
  forget(id: string): void { this.seenEnds.delete(id); this.looked.delete(id) }

  /** The first source that knows a command speaks for it. */
  private readingsOf(id: string): Map<string, WorkReading> {
    const out = new Map<string, WorkReading>()
    for (const s of this.sources) for (const [work, r] of checkReadings(guarded('read', () => s.read(id)))) if (!out.has(work)) out.set(work, r)
    return out
  }
}

const endKey = (w: SlotWorkItem): string => `${w.id} ${w.end?.at}`
