// The groups every channel list draws (the picker, the Regency's column, the bar's popover, "Entrar num canal", the `#` list):
// the one rule that sorts a channel into Favoritos / Conversas / Mesas / Efforts / Efforts concluídos / Encerrados, the one
// order inside a group, and the one guard of which groups the person keeps folded. Pure: nothing runs at load, the storage is
// touched only inside a call.
import type { ChannelSummary } from '../daemon/requests.ts'

/** The groups, in the order they are drawn. `effort-done` is used only by the Regency (the lists built from a summary never fill it). */
export const GROUP_IDS = ['star', 'talk', 'desk', 'effort', 'effort-done', 'closed'] as const
export type GroupId = (typeof GROUP_IDS)[number]

export const GROUP_LABELS: Readonly<Record<GroupId, string>> = {
  star: 'Favoritos',
  talk: 'Conversas',
  desk: 'Mesas',
  effort: 'Efforts',
  'effort-done': 'Efforts concluídos',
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
  /** The person's star. */
  starred: boolean
  /** Only the Regency fills it: the effort of this linked channel is done. Counts only for a linked, open, starless channel without a desk. */
  effortDone?: boolean
}

/** Closed beats all; then the star; then a desk's, then a linked one (a done effort's apart); the rest is a talk. */
export function groupOf(f: Pick<GroupFacts, 'closed' | 'starred' | 'desk' | 'linked' | 'effortDone'>): GroupId {
  if (f.closed) return 'closed'
  if (f.starred) return 'star'
  if (f.desk) return 'desk'
  if (f.linked) return f.effortDone === true ? 'effort-done' : 'effort'
  return 'talk'
}

/** The facts of a daemon's summary (`linked` is marked by the renderer: see embed.ts). Never `effortDone`. */
export function summaryFacts(c: ChannelSummary): GroupFacts {
  return { id: c.id, name: c.name, closed: c.closed !== undefined, desk: c.desk !== undefined, linked: c.linked === true, starred: c.starred === true }
}

/** The facts of a Regency row (extensions/regency/model.ts ConvRow): `closed` is a boolean, `desk` an object, `linked` and `starred` marks. */
export function convFacts(r: { target: { id: string }; name: string; closed: boolean; desk?: unknown; linked?: true; starred?: true }): GroupFacts {
  return { id: r.target.id, name: r.name, closed: r.closed, desk: r.desk !== undefined, linked: r.linked === true, starred: r.starred === true }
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
/** Folded when the person has not chosen. */
const DEFAULT_CLOSED: readonly GroupId[] = ['closed', 'effort-done']
/**
 * The groups that existed when the choice was first kept (a bare array of the folded ones): for these, absence from the array
 * means "the person opened it". A later group has no such history, so absence means "no choice yet" and it takes its default.
 */
const FIRST_GROUPS: readonly GroupId[] = ['talk', 'desk', 'effort', 'closed']
/** In the kept array, `open:<group>` says the person opened a group that would otherwise take its default. */
const OPEN_MARK = 'open:'

const localStorageOrNone = (): FoldStorage | undefined => {
  try { return globalThis.localStorage } catch { return undefined }
}

interface Chosen {
  /** Groups the person folded. */
  closed: Set<GroupId>
  /** Groups the person opened that were not in the first version (they carry an `open:` mark). */
  open: Set<GroupId>
  /** Something was kept: otherwise every group takes its default. */
  kept: boolean
}

/** Reads the kept choice; anything that is not an array falls back to the defaults, and entries it does not know are dropped. */
function readChosen(storage: () => FoldStorage | undefined, key: string): Chosen {
  const none: Chosen = { closed: new Set(), open: new Set(), kept: false }
  try {
    const raw = storage()?.getItem(key)
    if (typeof raw !== 'string') return none
    const v: unknown = JSON.parse(raw)
    if (!Array.isArray(v)) return none
    const open = v.flatMap((e): GroupId[] => (typeof e === 'string' && e.startsWith(OPEN_MARK) && isGroupId(e.slice(OPEN_MARK.length)) ? [e.slice(OPEN_MARK.length) as GroupId] : []))
    return { closed: new Set(v.filter(isGroupId)), open: new Set(open), kept: true }
  } catch { return none }
}

/**
 * The guard: Encerrados and Efforts concluídos start folded, the others open. What is kept stays what the first version kept (an
 * array of the folded groups, so a return to it reads the same), plus `open:<group>` entries it ignores, for the groups that came
 * later and the person opened. A group that did not exist when the choice was kept takes its default. Never throws.
 */
export function createGroupFolds(opts: GroupFoldsOptions = {}): GroupFolds {
  const storage = opts.storage ?? localStorageOrNone
  const key = opts.key ?? FOLDS_KEY
  const listeners = new Set<() => void>()
  let chosen: Chosen | undefined
  const state = (): Chosen => (chosen ??= readChosen(storage, key))
  const closedNow = (s: Chosen, id: GroupId): boolean => {
    if (!s.kept) return DEFAULT_CLOSED.includes(id)
    if (s.closed.has(id)) return true
    if (s.open.has(id) || FIRST_GROUPS.includes(id)) return false
    return DEFAULT_CLOSED.includes(id)
  }
  return {
    isClosed: id => closedNow(state(), id),
    set(id, value) {
      if (!isGroupId(id)) return
      const s = state()
      if (closedNow(s, id) === value) return
      if (!s.kept) {
        // The first choice keeps the whole picture the person sees: the defaults that fold stay folded (Encerrados as before).
        s.kept = true
        for (const g of DEFAULT_CLOSED) if (FIRST_GROUPS.includes(g)) s.closed.add(g)
      }
      if (value) { s.closed.add(id); s.open.delete(id) } else { s.closed.delete(id); if (!FIRST_GROUPS.includes(id)) s.open.add(id) }
      const out: string[] = [...GROUP_IDS.filter(g => s.closed.has(g)), ...GROUP_IDS.filter(g => s.open.has(g)).map(g => OPEN_MARK + g)]
      try { storage()?.setItem(key, JSON.stringify(out)) } catch { /* memory only */ }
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
