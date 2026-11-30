// The groups every channel list draws (the picker, the Regency's column, the bar's popover, "Entrar num canal", the `#` list):
// the one rule that sorts a channel into Conversas / Mesas / Efforts / Encerrados, the one order inside a group, and the one
// guard of which groups the person keeps folded. Pure: nothing runs at load, the storage is touched only inside a call.
import type { ChannelSummary } from '../daemon/requests.ts'

/** The groups, in the order they are drawn. */
export const GROUP_IDS = ['talk', 'desk', 'effort', 'closed'] as const
export type GroupId = (typeof GROUP_IDS)[number]

export const GROUP_LABELS: Readonly<Record<GroupId, string>> = {
  talk: 'Conversas',
  desk: 'Mesas',
  effort: 'Efforts',
  closed: 'Encerrados',
}

/** What the rule needs to know of a channel, whatever the row type (a ChannelSummary, a Regency ConvRow...). */
export interface GroupFacts {
  id: string
  /** The name as shown (`#name` without the hash): what the list is ordered by. */
  name: string
  closed: boolean
  desk: boolean
  /** The channel belongs to a record of another extension (an effort). */
  linked: boolean
}

/** Closed beats all; then a desk's, then a linked one; the rest is a talk. */
export function groupOf(f: Pick<GroupFacts, 'closed' | 'desk' | 'linked'>): GroupId {
  if (f.closed) return 'closed'
  if (f.desk) return 'desk'
  if (f.linked) return 'effort'
  return 'talk'
}

/** The facts of a daemon's summary (`linked` is marked by the renderer: see embed.ts). */
export function summaryFacts(c: ChannelSummary): GroupFacts {
  return { id: c.id, name: c.name, closed: c.closed !== undefined, desk: c.desk !== undefined, linked: c.linked === true }
}

/** The facts of a Regency row (extensions/regency/model.ts ConvRow): `closed` is a boolean, `desk` an object, `linked` a mark. */
export function convFacts(r: { target: { id: string }; name: string; closed: boolean; desk?: unknown; linked?: true }): GroupFacts {
  return { id: r.target.id, name: r.name, closed: r.closed, desk: r.desk !== undefined, linked: r.linked === true }
}

export interface ChannelGroup<T> {
  id: GroupId
  label: string
  rows: T[]
}

// One collator for the whole app: accents and case do not tell names apart, and 2 comes before 10.
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

/** The order of one group: by the name shown, then by id so equal names keep a stable place. */
export function compareFacts(a: GroupFacts, b: GroupFacts): number {
  return collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** The groups that have something, in the fixed order, each with its rows in order. */
export function groupRows<T>(rows: readonly T[], facts: (row: T) => GroupFacts): ChannelGroup<T>[] {
  const by = new Map<GroupId, { row: T; f: GroupFacts }[]>()
  for (const row of rows) {
    const f = facts(row)
    const id = groupOf(f)
    const list = by.get(id)
    if (list) list.push({ row, f })
    else by.set(id, [{ row, f }])
  }
  const out: ChannelGroup<T>[] = []
  for (const id of GROUP_IDS) {
    const list = by.get(id)
    if (!list) continue
    list.sort((a, b) => compareFacts(a.f, b.f))
    out.push({ id, label: GROUP_LABELS[id], rows: list.map(x => x.row) })
  }
  return out
}

/** The groups of daemon summaries. */
export const groupChannels = <T extends ChannelSummary>(rows: readonly T[]): ChannelGroup<T>[] => groupRows(rows, summaryFacts)

/** What a group's header says to a screen reader: the label, the count, then what it has to tell (`notes`). */
export function groupHeadLabel(g: { label: string; rows: readonly unknown[] }, notes: readonly string[] = []): string {
  const n = g.rows.length
  return [g.label, n === 1 ? '1 canal' : `${n} canais`, ...notes].join(', ')
}

// ---- the guard of the choice ----

export const FOLDS_KEY = 'tether.channels.groups.closed'

/** What the guard needs of a storage (a `Storage` fits). */
export interface FoldStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface GroupFolds {
  /** The group is folded now. */
  isClosed(id: GroupId): boolean
  /** Folds or opens a group and keeps the choice; an unknown id is ignored. */
  set(id: GroupId, closed: boolean): void
  /** A choice changed (here or by another screen). */
  onDidChange(listener: () => void): { dispose(): void }
}

export interface GroupFoldsOptions {
  /** Gives the storage when asked (never at load); `undefined` or a throw means none: the choice then lives in memory. */
  storage?: () => FoldStorage | undefined
  key?: string
}

const isGroupId = (v: unknown): v is GroupId => typeof v === 'string' && (GROUP_IDS as readonly string[]).includes(v)
const DEFAULT_CLOSED: readonly GroupId[] = ['closed']

const localStorageOrNone = (): FoldStorage | undefined => {
  try { return globalThis.localStorage } catch { return undefined }
}

/** Reads the kept set of folded groups; anything that is not an array of known ids falls back to the default. */
function readClosed(storage: () => FoldStorage | undefined, key: string): Set<GroupId> {
  try {
    const raw = storage()?.getItem(key)
    if (typeof raw !== 'string') return new Set(DEFAULT_CLOSED)
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return new Set(DEFAULT_CLOSED)
    return new Set(v.filter(isGroupId))
  } catch { return new Set(DEFAULT_CLOSED) }
}

/**
 * The guard: only Encerrados starts folded. What is kept is the whole set of folded groups, so opening Encerrados is kept
 * (an empty set) as much as folding another group. Reading and writing never throw.
 */
export function createGroupFolds(opts: GroupFoldsOptions = {}): GroupFolds {
  const storage = opts.storage ?? localStorageOrNone
  const key = opts.key ?? FOLDS_KEY
  const listeners = new Set<() => void>()
  let closed: Set<GroupId> | undefined
  const state = (): Set<GroupId> => (closed ??= readClosed(storage, key))
  return {
    isClosed: id => state().has(id),
    set(id, value) {
      if (!isGroupId(id)) return
      const s = state()
      if (s.has(id) === value) return
      if (value) s.add(id)
      else s.delete(id)
      try { storage()?.setItem(key, JSON.stringify(GROUP_IDS.filter(g => s.has(g)))) } catch { /* memory only */ }
      for (const l of [...listeners]) { try { l() } catch (e) { console.error('channel groups listener', e) } }
    },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => { listeners.delete(listener) } }
    },
  }
}

/** The one of the process: every screen reads and writes it, so one redraws when another changes. */
export const channelGroupFolds: GroupFolds = createGroupFolds()
