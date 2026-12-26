// What a slot's agent left running in the background: one marker file per command, `<home>/slots/<slotId>.work.<taskId>.json`,
// written and removed by the agent's hook (temp file and rename). This module reads them into memory and says, per slot, what
// `SlotState.work` shows. It never touches the turn, the attention or the subagent count: an agent with a command running is
// still idle and may be asked things.
//
// - Memory only follows the disk: the boot reads every marker once (`load`), then each file the watcher names is read again.
//   One refresh per slot at a time; names that change meanwhile wait for the next pass, so a slow read never overwrites a newer one.
// - No clock ends or hides a work: it ends when its marker says so and goes away when its file does, or with the run.
// - Every read goes through the executor.
import { join } from 'node:path'
import { slotsDir } from '../core/paths.ts'
import { perf } from '../core/perf.ts'
import { looksSecretValue, MASK } from '../core/redact-args.ts'
import { SLOT_ID_RE } from '../core/store-model.ts'
import type { Executor } from '../exec/executor.ts'
import type { DaemonMessage, SlotState, SlotWorkEnd, SlotWorkItem } from './protocol.ts'

const FILE_RE = /^([^.]+)\.work\.[A-Za-z0-9_-]+\.json$/
const ID_MAX = 128
const TITLE_MAX = 120
const OUTPUT_MAX = 1024
/** Characters of a title looked at: far past the cut, and a bound on the work a hostile one costs. */
const TITLE_READ_MAX = 4096
/** A marker's `since` may precede the spawn time by this much and still belong to the run (the same slack as the `.bg.` markers). */
const SPAWN_SLACK_MS = 1000
const ENDS: ReadonlySet<unknown> = new Set<SlotWorkEnd['how']>(['completed', 'failed', 'killed', 'unknown'])
// C0 controls (line breaks included), DEL, the C1 range and the Unicode line separators.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

/** The slot of a marker file name; undefined for any other file (a temp of the atomic write included). */
export function workFileSlot(name: string): string | undefined {
  const m = FILE_RE.exec(name)
  return m && SLOT_ID_RE.test(m[1]!) ? m[1] : undefined
}

const line = (v: string, max: number): string => v.replace(CONTROL_RE, ' ').trim().slice(0, max)
/** An instant as ISO; undefined when it is not one. */
const instant = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isNaN(t) ? undefined : new Date(t).toISOString()
}

/** The marker as the state shows it, or undefined when any field is wrong. Its texts were written by an agent: flattened and cut. */
export function parseWorkMarker(text: string): SlotWorkItem | undefined {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return undefined }
  if (typeof raw !== 'object' || raw === null) return undefined
  const o = raw as Record<string, unknown>
  if (o.v !== 1 || o.kind !== 'command' || typeof o.id !== 'string' || typeof o.title !== 'string') return undefined
  if (o.output !== undefined && typeof o.output !== 'string') return undefined
  if (o.sessionId !== undefined && typeof o.sessionId !== 'string') return undefined
  const id = line(o.id, ID_MAX)
  // Masked word by word before the cut: half a key no longer looks like one.
  const words = line(o.title, TITLE_READ_MAX).split(/\s+/)
  const title = words.map((w) => (looksSecretValue(w) ? MASK : w)).join(' ').slice(0, TITLE_MAX)
  const since = instant(o.since)
  if (!id || !title || !since) return undefined
  const item: SlotWorkItem = { id, kind: 'command', title, since }
  const output = line(o.output ?? '', OUTPUT_MAX)
  if (output) item.output = output
  if (o.end !== undefined) {
    if (typeof o.end !== 'object' || o.end === null) return undefined
    const e = o.end as Record<string, unknown>
    const at = instant(e.at)
    if (!at || !ENDS.has(e.how) || (e.code !== undefined && !Number.isInteger(e.code))) return undefined
    item.end = { at, how: e.how as SlotWorkEnd['how'], ...(e.code === undefined ? {} : { code: e.code as number }) }
  }
  return item
}

const unplaced = (s: SlotState): SlotState =>
  s.work?.some((w) => w.output !== undefined) ? { ...s, work: s.work.map(({ output: _output, ...w }) => w) } : s

/**
 * The message as it leaves for a client: no state in it says where a command's output goes (`SlotWorkItem.output` stays in
 * the process). The same object when there is nothing to take out.
 */
export function withoutWorkOutput(msg: DaemonMessage): DaemonMessage {
  if (msg.t === 'state') {
    const slot = unplaced(msg.slot)
    return slot === msg.slot ? msg : { ...msg, slot }
  }
  if (msg.t !== 'ok') return msg
  let out = msg
  if (msg.slot?.work) out = { ...out, slot: unplaced(msg.slot) }
  if (Array.isArray(msg.slots) && msg.slots.some((s) => s?.work)) out = { ...out, slots: msg.slots.map(unplaced) }
  return out
}

export interface SlotWorkDeps {
  home: string
  executor: Executor
  debounceMs: number
  /** Whether the daemon has this slot (a marker of any other is not kept). */
  known(slotId: string): boolean
  /** When the slot's live run was spawned (epoch ms); undefined while nothing runs in it. */
  liveSince(slotId: string): number | undefined
  /** What `list` answers for the slot is no longer the same. */
  changed(slotId: string): void
  log(message: string): void
}

export class SlotWork {
  private readonly deps: SlotWorkDeps
  /** Per slot, its markers by file name. */
  private readonly markers = new Map<string, Map<string, SlotWorkItem>>()
  /** Files the watcher named since the slot's last pass, with the debounce of that slot. */
  private readonly touched = new Map<string, { files: Set<string>; timer: NodeJS.Timeout }>()
  /** Slots with a refresh in flight, and the names waiting for its next pass. */
  private readonly running = new Map<string, Set<string>>()
  private stopped = false

  constructor(deps: SlotWorkDeps) { this.deps = deps }

  /** The works of the slot's live run, oldest first; undefined when there is none. */
  list(slotId: string): SlotWorkItem[] | undefined {
    const markers = this.markers.get(slotId)
    if (!markers?.size) return undefined
    const since = this.deps.liveSince(slotId)
    if (since === undefined) return undefined
    const items = [...markers.values()].filter((w) => Date.parse(w.since) >= since - SPAWN_SLACK_MS)
    if (items.length === 0) return undefined
    return items.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /** Reads every marker on disk (the boot, once the folder is watched; a watcher that may have lost events). */
  async load(): Promise<void> {
    let names: string[]
    try { names = (await this.deps.executor.run('readdir', [slotsDir(this.deps.home)])).map((e) => e.name) } catch { return } // no folder: nothing known changes
    const bySlot = new Map<string, Set<string>>()
    const add = (slotId: string, name: string): void => {
      const files = bySlot.get(slotId)
      if (files) files.add(name)
      else bySlot.set(slotId, new Set([name]))
    }
    for (const name of names) { const slotId = workFileSlot(name); if (slotId) add(slotId, name) }
    for (const [slotId, known] of this.markers) for (const name of known.keys()) add(slotId, name) // one removed unseen
    await Promise.all([...bySlot].map(([slotId, files]) => this.refresh(slotId, files)))
  }

  /** The watcher named a marker of the slot (written or removed): read after the debounce. */
  touch(slotId: string, file: string): void {
    if (this.stopped) return
    const prev = this.touched.get(slotId)
    if (prev) clearTimeout(prev.timer)
    const files = (prev?.files ?? new Set<string>()).add(file)
    const timer = setTimeout(perf.wrap('timer:work', () => {
      this.touched.delete(slotId)
      void this.refresh(slotId, files)
    }, slotId), this.deps.debounceMs)
    this.touched.set(slotId, { files, timer })
  }

  /** The slot is gone for good: its markers leave the memory and the disk (no hook of it will ever clean them). */
  forget(slotId: string): void {
    const pending = this.touched.get(slotId)
    if (pending) clearTimeout(pending.timer)
    const files = new Set([...(this.markers.get(slotId)?.keys() ?? []), ...(pending?.files ?? [])])
    this.touched.delete(slotId)
    this.markers.delete(slotId)
    for (const name of files) {
      this.deps.executor.run('rm', [this.path(name)]).catch((e: Error) => this.deps.log(`slot ${slotId}: cannot remove marker ${name}: ${e.message}`))
    }
  }

  stop(): void {
    this.stopped = true
    for (const t of this.touched.values()) clearTimeout(t.timer)
    this.touched.clear()
  }

  private path(name: string): string {
    return join(slotsDir(this.deps.home), name)
  }

  private async refresh(slotId: string, files: Set<string>): Promise<void> {
    const waiting = this.running.get(slotId)
    if (waiting) { for (const f of files) waiting.add(f); return }
    let names = files
    try {
      while (names.size > 0) {
        this.running.set(slotId, new Set())
        const read = await Promise.all([...names].map(async (name) => [name, await this.read(name)] as const))
        if (this.stopped || !this.deps.known(slotId)) return // forgotten meanwhile
        const before = JSON.stringify(this.list(slotId))
        const markers = this.markers.get(slotId) ?? new Map<string, SlotWorkItem>()
        for (const [name, item] of read) {
          if (item === 'unread') continue
          if (item) markers.set(name, item)
          else markers.delete(name)
        }
        if (markers.size > 0) this.markers.set(slotId, markers)
        else this.markers.delete(slotId)
        if (JSON.stringify(this.list(slotId)) !== before) this.deps.changed(slotId)
        names = this.running.get(slotId)!
      }
    } catch (e) {
      this.deps.log(`slot ${slotId}: cannot refresh its background commands: ${(e as Error).message}`)
    } finally {
      this.running.delete(slotId)
    }
  }

  /** A marker file: undefined when it is gone or is no valid marker; 'unread' when the disk refused (what is known stands). */
  private async read(name: string): Promise<SlotWorkItem | undefined | 'unread'> {
    try {
      return parseWorkMarker(await this.deps.executor.run('readText', [this.path(name)]))
    } catch (e) {
      return (e as { code?: string }).code === 'ENOENT' ? undefined : 'unread'
    }
  }
}
