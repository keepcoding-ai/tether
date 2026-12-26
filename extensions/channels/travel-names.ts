// How a line, a pane and a channel are called between the person's machines. The position of a line (`seq`) is of one journal and
// never travels; its name does. Pure.
//
//   a line      `43` where the channel was born, `43-k3x` elsewhere (k3x: the mark of the machine that wrote it), on every screen.
//               Between machines a line of a third one is said whole, `43-k3x@<machine>`: two machines may get the same mark while
//               apart, and an edit must never reach the wrong speech.
//   a pane      `<slot>` of the machine of the line, `<slot>@<machine>` of another. In the journal: `<slot>` is of this machine,
//               `<slot>@<mark>` of another, so no rule takes it for the pane that has the same id here.
//   a channel   its own id; a desk's channel gets one of its own to travel, for `desk-2` elsewhere is another desk.
import { machineMark } from '../../app/shared/records/ids.ts'
import { DESK_CHANNEL_PREFIX, targetOf, USER, type ChannelId, type Line } from './rules.ts'

/** A line of the journal of this machine, with what the travel adds. A tether that does not know these fields keeps them. */
export interface JournalLine extends Line {
  /** Only on a line of another machine (or of this one, back after its journal was lost): its name and who wrote it. */
  away?: {
    id: string; maquina: string
    /** A stretch of it stayed on its machine: a secret. */
    hidden?: true
    /** What its version said and this one does not know, as it came. */
    more?: Record<string, unknown>
    /** Fields of its machine's journal that even its version did not know, as they were there. */
    raw?: Record<string, unknown>
  }
  /** Its place in the order when that is not `at`, the clock of who wrote it. */
  em?: string
  /** See travel-order.ts; absent: 0. */
  era?: number
  /** The whole of a line that had come with a stretch hidden: it takes its place in every read. */
  release?: { seq: number; line: JournalLine }
}

/** This machine, in one channel. */
export interface Me {
  machine: string
  /** The machine where the channel was born (`registro.json`). */
  home: string
  /** The mark of this machine there: chosen once and kept. */
  mark: string
  /** Added to a position to make a name, after a lost journal came back from the others: its old numbers are taken. Absent: 0. */
  shift?: number
}

const NAME = /^([1-9]\d{0,14})(?:-([0-9a-z]{3}))?$/
export const isLineName = (v: unknown): v is string => typeof v === 'string' && NAME.test(v)
export const numberOf = (name: string): number => Number.parseInt(name, 10)
export const hasMark = (name: string): boolean => name.includes('-')
/** One line, for every machine. Only the machine of birth writes names without a mark. */
export const keyOf = (name: string, machine: string): string => (hasMark(name) ? `${name}@${machine}` : name)

/** What tells one arrived line from every other. `release`: when it was let go, for a release has the name of the line it completes. */
export const arrivalKey = (name: string, machine: string, release?: { era?: number | undefined; em: string }): string =>
  `${keyOf(name, machine)}${release ? `@!${release.era ?? 0}.${release.em}` : ''}`

/** The line a line is about, a release included (`targetOf` says the rest). */
export const aboutOf = (l: JournalLine): number | undefined => l.release?.seq ?? targetOf(l)

// ---- machines and panes ------------------------------------------------------------------------

/** The mark of each machine here. `kept`: those already known (a machine's is the one its lines carry). */
export function marksOf(machines: Iterable<string>, kept: Readonly<Record<string, string>> = {}): Record<string, string> {
  const out = { ...kept }
  for (const m of [...machines].sort()) out[m] ??= machineMark(m, new Set(Object.values(out)))
  return out
}

const everywhere = (id: string): boolean => id === USER || id === 'tether'
type Marks = Readonly<Record<string, string>>

export function paneOut(id: string, marks: Marks): string {
  const at = id.indexOf('@')
  if (everywhere(id) || at < 0) return id
  const machine = Object.keys(marks).find((m) => marks[m] === id.slice(at + 1))
  return machine === undefined ? id : `${id.slice(0, at)}@${machine}`
}
/** `machine`: the one of the line that names it. */
export function paneIn(id: string, machine: string, here: string, marks: Marks): string {
  if (everywhere(id)) return id
  const [slot = '', of = machine] = id.split('@')
  return of === here ? slot : `${slot}@${marks[of] ?? machineMark(of)}`
}

// ---- channels ----------------------------------------------------------------------------------

/** The channels of the desks of this machine, by the id each one travels with. */
export type DeskIds = Readonly<Record<ChannelId, ChannelId>>

/** The id a channel of this machine has between machines; undefined: a desk's channel that has not got one yet. */
export const travelId = (id: ChannelId, desks: DeskIds): ChannelId | undefined => (id.startsWith(DESK_CHANNEL_PREFIX) ? desks[id] : id)
/**
 * The channel here, of an id that travelled; undefined: none that can be told, and none is opened. Issues that travelled before the
 * channels say a desk's channel with its machine, `desk_desk-2@<machine>`: `away` finds it by the `mesa` of its `registro.json`.
 */
export function localId(id: ChannelId, desks: DeskIds, here: string, away?: (machine: string, desk: string) => ChannelId | undefined): ChannelId | undefined {
  if (!id.startsWith(DESK_CHANNEL_PREFIX)) return Object.keys(desks).find((d) => desks[d] === id) ?? id
  const [room = '', machine] = id.split('@')
  if (!machine) return undefined
  return machine === here ? room : away?.(machine, room.slice(DESK_CHANNEL_PREFIX.length))
}
