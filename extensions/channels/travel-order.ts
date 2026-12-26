// The one order of a channel written on several machines, and the folds that follow it. Every rule here reads only the lines, never
// the clock or the arrival, so that the same lines give the same conversation everywhere. Pure.
//
// The order is `era`, `em`, machine, line. `em` is the clock of who wrote it, or 1 ms after the latest line it had when the clock is
// not past that: an answer never comes before its question, however slow the clock. That rule alone would let one clock years ahead
// drag every later line there for ever. So it holds for a day at most: who finds the channel more than ERA_MS ahead of its own clock
// opens the next era, where `em` is the clock again. What came before stays before, and the channel is back to the true hours with
// that very line. A wrong clock opens eras too, and loses nothing by it: an era is only a number that grows.
import { amendOf, AMEND_WINDOW, pinOf, sumReactions, USER, hears, lineVisibleTo, type Channel, type ReactionTally, type Span, type Viewer } from './rules.ts'
import { aboutOf, numberOf, type JournalLine, type Me } from './travel-names.ts'

export interface Moment { era: number; em: string }

export const ERA_MS = 24 * 3_600_000
const LAST_MS = Date.parse('9999-12-31T23:59:59.999Z')
const iso = (ms: number): string => new Date(Math.min(Math.max(ms, 0), LAST_MS)).toISOString()

/** The moment of the next line of a channel whose latest one is at `last`; `at`: the clock, absent in a line that lost it. */
export function nextMoment(last: Moment | undefined, at: string | undefined): Moment {
  const clock = Date.parse(at ?? '')
  if (!last) return { era: 0, em: iso(Number.isNaN(clock) ? 0 : clock) }
  const after = Date.parse(last.em) + 1
  if (Number.isNaN(clock)) return after > LAST_MS ? { era: last.era + 1, em: iso(0) } : { era: last.era, em: iso(after) }
  return after - clock > ERA_MS || after > LAST_MS ? { era: last.era + 1, em: iso(clock) } : { era: last.era, em: iso(Math.max(clock, after)) }
}

/** The moment a line already has; undefined: one of this machine that nobody has put in order yet (`Book.add` does). */
export const momentOf = (l: JournalLine): Moment | undefined =>
  (l.away || l.em !== undefined || l.era !== undefined ? { era: l.era ?? 0, em: l.em ?? l.at } : undefined)

const cmp = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0)
export const later = (a: Moment | undefined, b: Moment): Moment => (a && (cmp(a.era, b.era) || cmp(a.em, b.em)) > 0 ? a : b)

export interface OrderKey extends Moment { machine: string; n: number }
export const compareKeys = (a: OrderKey, b: OrderKey): number => cmp(a.era, b.era) || cmp(a.em, b.em) || cmp(a.machine, b.machine) || cmp(a.n, b.n)
/** The place of a line that `Book.add` gave back. */
export const orderOf = (l: JournalLine, me: Me): OrderKey =>
  ({ era: l.era ?? 0, em: l.em ?? l.at, machine: l.away?.maquina ?? me.machine, n: l.away ? numberOf(l.away.id) : l.seq + (me.shift ?? 0) })
export function inOrder<T extends JournalLine>(lines: Iterable<T>, me: Me): T[] {
  return [...lines].map((l) => ({ l, k: orderOf(l, me) })).sort((a, b) => compareKeys(a.k, b.k)).map((x) => x.l)
}

// ---- the folds ---------------------------------------------------------------------------------

/**
 * The lines with what was said of them later, and the reactions of each: like `foldAmends` and `sumReactions`, by the order above.
 * `others`: the lines that may speak of `lines` (those up to AMEND_WINDOW positions after, and those `Far` names); a line may be in
 * both. A deletion wins over every edit. Takes lines as the journal has them, never ones already folded.
 */
export function foldTravelled(lines: readonly JournalLine[], others: readonly JournalLine[], me: Me): { lines: JournalLine[]; reactions: Map<number, ReactionTally[]> } {
  const all = new Map([...others, ...lines].map((l) => [l.seq, l]))
  const ordered = inOrder(all.values(), me)
  for (const l of ordered) if (l.release && all.has(l.release.seq)) all.set(l.release.seq, { ...l.release.line, seq: l.release.seq })
  const now = ordered.map((l) => all.get(l.seq)!)
  for (const n of now) {
    const m = amendOf(n)
    const cur = m && all.get(m.seq)
    if (!m || !cur || cur.kind !== 'message' || cur.from.id !== USER || cur.deletedAt !== undefined) continue
    if (m.type === 'delete') {
      const { files: _files, ...rest } = cur
      all.set(m.seq, { ...rest, body: '', deletedAt: n.at })
    } else if (m.body !== undefined) all.set(m.seq, { ...cur, body: m.body, editedAt: n.at })
  }
  return { lines: lines.map((l) => all.get(l.seq)!), reactions: sumReactions(now) }
}

/**
 * The lines that arrived too far after the one they speak of for a read to meet them (`emendas.json`): their positions, by the
 * position of that one. Edits, deletions, reactions and releases; the pins have their own state.
 */
export type Far = Readonly<Record<string, readonly number[]>>
export function addFar(far: Far, l: JournalLine): Far {
  const about = aboutOf(l)
  if (about === undefined || l.seq - about <= AMEND_WINDOW || (l.kind !== 'reaction' && !l.release && !amendOf(l))) return far
  const had = far[about] ?? []
  return had.includes(l.seq) ? far : { ...far, [about]: [...had, l.seq] }
}
/** The positions a read of `lo..hi` fetches besides its window. */
export const farOf = (far: Far, lo: number, hi: number): number[] => Object.entries(far).flatMap(([s, at]) => (Number(s) >= lo && Number(s) <= hi ? at : []))

/** The last word on each speech ever pinned. A deleted one is never pinned again. */
export type PinState = Readonly<Record<string, OrderKey & { on: boolean; gone?: true }>>
export function foldPinState(state: PinState, lines: Iterable<JournalLine>, me: Me): PinState {
  const out: Record<string, OrderKey & { on: boolean; gone?: true }> = { ...state }
  for (const l of lines) {
    const amend = amendOf(l)
    const pin = pinOf(l)
    const seq = pin?.seq ?? (amend?.type === 'delete' ? amend.seq : undefined)
    if (seq === undefined) continue
    const key = orderOf(l, me)
    const had = out[seq]
    if (!pin) out[seq] = { ...key, on: false, gone: true }
    else if (!had || (!had.gone && compareKeys(had, key) < 0)) out[seq] = { ...key, on: pin.type === 'pin' }
  }
  return out
}
/** `Channel.pins`: what is pinned, in the order it was. More than PINS_MAX may come of two machines, and stays. */
export const pinnedIn = (state: PinState): number[] => Object.entries(state).filter(([, p]) => p.on).sort(([, a], [, b]) => compareKeys(a, b)).map(([s]) => Number(s))

// ---- who sees a line of another machine --------------------------------------------------------

/**
 * `lineVisibleTo` for a channel that travels. A line of another machine that is of a reserved conversation, or of a broadcast, is the
 * person's alone here: whom it was for are panes of there. Of the rest, a member sees what was said after it joined, whenever it
 * arrived. What speaks of another line (an edit carries its text) is seen by who sees that one; `lineAt` finds it, and when it does
 * not, no agent sees either.
 */
export function seesLine(viewer: Viewer, l: JournalLine, ch: Pick<Channel, 'members' | 'reserved'> & Partial<Pick<Channel, 'kind'>>, closed: readonly Span[], lineAt: (seq: number) => JournalLine | undefined): boolean {
  if (viewer === 'all') return true
  const about = aboutOf(l)
  const base = about === undefined ? l : lineAt(about)
  if (!base) return false
  for (const x of [l, base]) if (x.away && (x.reserved || ch.kind === 'broadcast')) return false
  if (base.away && hears(ch, viewer)) {
    const m = ch.members[viewer]!
    if (base.seq >= (m.from ?? 1) && (base.em ?? base.at) < m.since) return false
  }
  return lineVisibleTo(viewer, l.release ? base : l, ch, closed)
}
