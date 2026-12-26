// "Many at once", "change on the row" and "tidy up" in the list, as pure functions (no zod, no DOM, no clock: `now` comes in), so the
// screen and the tests run the very same code. Choosing (a set of issue ids with an anchor), what a batch act fits, the plan of each
// act with the way back of each issue, what the chooser lists, the tidy groups' count and the order of what the quiet line says.
// Nothing here touches an issue: the acts are the person's, sent through the board's `act` request to the issues' door. The issue
// The suspend is the person's too (one request per issue: the filter of the issues cannot name chosen ids); hand-over is hand-rules.ts.
// The mesa is one: the issue carries its desk.
import type { Summary } from '../issues/schema.ts'
import { ownerHere } from '../issues/away-rules.ts'
import { issueTitled, usedAwayWords } from '../issues/words.ts'
import { fold } from './filter-rules.ts'
import type { Place } from './order-rules.ts'
import { TIDY_LABEL, isLive, tidyOf, type TidyKey } from './view-rules.ts'

/** Above this many issues an act asks first. */
export const ASK_ABOVE = 20
/** How many requests of one batch are out at the same time. */
export const POOL = 4

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// ---- choosing ------------------------------------------------------------------------------------

/** Ctrl+click, Space: the issue is chosen, or let go. */
export function toggled(set: ReadonlySet<string>, id: string): Set<string> {
  const out = new Set(set)
  if (!out.delete(id)) out.add(id)
  return out
}

/** Shift+click: from the anchor to `to`, in the order shown, are added to what was chosen. With no anchor in sight it is `to` alone. */
export function rangeOf(shown: readonly string[], anchor: string | undefined, to: string, set: ReadonlySet<string>): Set<string> {
  const out = new Set(set)
  const b = shown.indexOf(to)
  if (b < 0) return out
  const a = anchor === undefined ? -1 : shown.indexOf(anchor)
  if (a < 0) { out.add(to); return out }
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(shown[i]!)
  return out
}

/** A whole group: all of it chosen lets all of it go; else the rest of it is added (only what is in sight). */
export function groupChosen(set: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const out = new Set(set)
  if (ids.length > 0 && ids.every((x) => set.has(x))) for (const x of ids) out.delete(x)
  else for (const x of ids) out.add(x)
  return out
}

/** What is chosen and still exists: the same set when nothing is missing (so a caller can tell by identity). */
export function keepKnown(set: ReadonlySet<string>, known: (id: string) => boolean): ReadonlySet<string> {
  for (const x of set) if (!known(x)) return new Set([...set].filter(known))
  return set
}

export const chosenWord = (n: number): string => plural(n, 'escolhida', 'escolhidas')

// ---- moving together -------------------------------------------------------------------------------

/** The rows that go with this one: the chosen ones of its scope, in the order shown, when this one is chosen; else it alone. */
export function togetherOf(scope: readonly string[], chosen: ReadonlySet<string>, id: string): string[] {
  return chosen.has(id) ? scope.filter((x) => chosen.has(x)) : [id]
}

/** What an Alt+arrow asks of a block that moves together: one step past its edge, the top or the bottom. Undefined at the edge. */
export function blockStep(scope: readonly string[], ids: readonly string[], key: 'up' | 'down' | 'top' | 'end'): Place | undefined {
  const set = new Set(ids)
  const k = scope.findIndex((x) => set.has(x))
  const z = scope.findLastIndex((x) => set.has(x))
  if (k < 0) return undefined
  if (key === 'up') return k > 0 ? { before: scope[k - 1]! } : undefined
  if (key === 'down') return z < scope.length - 1 ? { after: scope[z + 1]! } : undefined
  if (key === 'top') return scope.some((x, i) => i < z && !set.has(x)) ? { top: true } : undefined
  return scope.some((x, i) => i > k && !set.has(x)) ? { end: true } : undefined
}

/** A drop next to a row that moves too lands next to the nearest one that stays (the line shows where; the block keeps its order). */
export function landing(scope: readonly string[], ids: readonly string[], to: Place): Place | undefined {
  const set = new Set(ids)
  if ('top' in to || 'end' in to) return to
  const key = 'before' in to ? to.before : to.after
  if (!set.has(key)) return to
  const at = scope.indexOf(key)
  if (at < 0) return undefined
  if ('before' in to) {
    const y = scope.slice(at + 1).find((x) => !set.has(x))
    return y === undefined ? { end: true } : { before: y }
  }
  const y = [...scope.slice(0, at)].reverse().find((x) => !set.has(x))
  return y === undefined ? { top: true } : { after: y }
}

// ---- what an act does to an issue --------------------------------------------------------------------

/** One act on one issue's own properties (the board's `act` request, with what it needs). */
export interface PropAct { issue: string; do: 'tags' | 'owner' | 'desk' | 'close' | 'reopen' | 'suspend' | 'resume'; tags?: string[]; owner?: string; desk?: string; text?: string }

/** One issue's step in a batch: what is sent, and what takes it back (its own previous value, never a guess). */
export interface Step { issue: string; fwd: PropAct; back: PropAct }

/** The whole act: the words of the foot's note, and the steps. `who` names what it was done to ("“Título”", "3 issues"). */
export interface ActPlan { text: string; who: string; steps: Step[]; of: number }

export type BatchKind = 'tag' | 'desk' | 'owner' | 'hand' | 'close' | 'suspend'
export const BATCH: readonly { kind: BatchKind; label: string; icon: 'tag' | 'robot' | 'check' | 'monitor' | 'pause' }[] = [
  { kind: 'tag', label: 'Etiqueta', icon: 'tag' }, { kind: 'desk', label: 'Mesa', icon: 'monitor' }, { kind: 'owner', label: 'Quem dirige', icon: 'robot' }, { kind: 'hand', label: 'Entregar a…', icon: 'robot' }, { kind: 'close', label: 'Fechar', icon: 'check' },
  { kind: 'suspend', label: 'Suspender', icon: 'pause' },
]

const isOpen = (s: Pick<Summary, 'stage'>): boolean => s.stage !== 'closed'

/** Open and not paused yet: what a suspend fits (a paused one keeps the pause it has, with its own reason). */
export const canSuspend = (s: Pick<Summary, 'stage' | 'pause'>): boolean => isOpen(s) && s.pause === undefined

/** How many of the issues an act fits: the tag any, who directs and close only the open ones, suspend the open and not paused. */
export const fitCount = (kind: BatchKind, xs: readonly Summary[]): number => (kind === 'tag' ? xs.length : kind === 'suspend' ? xs.filter(canSuspend).length : xs.filter(isOpen).length)

/** "3 de 5" when the act fits only some; nothing when it fits all. */
export const fitWord = (c: number, n: number): string => (c < n ? `${c} de ${n}` : '')

/** What the batch bar offers for what is chosen: only the acts that fit at least one, each with its "3 de 5". */
export interface BatchView { n: number; hidden: number; acts: { kind: BatchKind; label: string; icon: (typeof BATCH)[number]['icon']; fit: string; title: string }[] }
export function batchView(xs: readonly Summary[], hidden: number, canHand = true): BatchView {
  const n = xs.length
  const acts = BATCH.flatMap((b) => {
    if (b.kind === 'hand' && !canHand) return []
    const c = fitCount(b.kind, xs)
    if (c === 0) return []
    return [{ kind: b.kind, label: b.label, icon: b.icon, fit: fitWord(c, n), title: c < n ? `Vale para ${c} das ${n}. As outras ficam como estão.` : `Vale para as ${n}` }]
  })
  return { n, hidden, acts }
}

/** Above 20 the act asks first, in the words of the pad. */
export const asksFirst = (n: number): boolean => n > ASK_ABOVE

const whoOf = (ys: readonly Summary[], of: number): string =>
  ys.length === 1 ? `“${issueTitled(ys[0]!)}”` : ys.length < of ? `${ys.length} de ${of} issues` : `${ys.length} issues`

/**
 * The mesa: the open issues that are not in this desk yet go to it (`desk` empty takes them out of every desk); each goes back to its
 * own previous desk (an issue that had none goes back to "", which takes it out). Nobody is told: the desk is a place, not an owner.
 */
export function planDesk(xs: readonly Summary[], desk: string, name: string): ActPlan | undefined {
  const ys = xs.filter((s) => isOpen(s) && (s.desk ?? '') !== desk)
  if (ys.length === 0) return undefined
  const who = whoOf(ys, xs.length)
  return {
    text: desk === '' ? `${who} sem mesa` : `${who} na mesa ${name}`, who, of: xs.length,
    steps: ys.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'desk', desk }, back: { issue: s.id, do: 'desk', desk: s.desk ?? '' } })),
  }
}

/** The tag put in (or taken off) the issues that do not have it (have it): each one's own tags go back as they were. */
export function planTag(xs: readonly Summary[], tag: string, add: boolean): ActPlan | undefined {
  const ys = xs.filter((s) => s.tags.includes(tag) !== add)
  if (ys.length === 0) return undefined
  const who = whoOf(ys, xs.length)
  return {
    text: `Etiqueta “${tag}” ${add ? 'posta em' : 'tirada de'} ${who}`, who, of: xs.length,
    steps: ys.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'tags', tags: add ? [...s.tags, tag] : s.tags.filter((t) => t !== tag) }, back: { issue: s.id, do: 'tags', tags: [...s.tags] } })),
  }
}

/** Who directs: the open issues that are not directed by this one yet; each goes back to its own owner (or to none). */
export function planOwner(xs: readonly Summary[], slot: string, name: string): ActPlan | undefined {
  const ys = xs.filter((s) => isOpen(s) && ownerHere(s) !== slot)
  if (ys.length === 0) return undefined
  const who = whoOf(ys, xs.length)
  return {
    text: `${who} com ${name}`, who, of: xs.length,
    steps: ys.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'owner', owner: slot }, back: { issue: s.id, do: 'owner', owner: s.owner ?? '' } })),
  }
}

/** Close, an act of the person: the open ones; the way back is reopening them. The words say how many requests leave the queue. */
export function planClose(xs: readonly Summary[]): ActPlan | undefined {
  const ys = xs.filter(isOpen)
  if (ys.length === 0) return undefined
  const w = ys.reduce((n, s) => n + s.withYou, 0)
  const away = ys.reduce((n, s) => n + (s.away?.used ?? 0), 0)
  const who = whoOf(ys, xs.length)
  const done = ys.length === 1 ? `${who} fechada` : ys.length < xs.length ? `${ys.length} de ${xs.length} fechadas` : `${ys.length} fechadas`
  return {
    text: `${done}${w > 0 ? `; ${plural(w, 'pedido sai', 'pedidos saem')} da fila` : ''}${away > 0 ? `; ${usedAwayWords(away)}` : ''}`, who, of: xs.length,
    steps: ys.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'close' }, back: { issue: s.id, do: 'reopen' } })),
  }
}

/**
 * Suspend, an act of the person: the open ones not paused yet, with the reason she wrote (or none). Each is taken back by its own
 * resume, so the undo frees exactly the ones this act paused and no other. Nobody is told: the person's pause is hers to keep.
 */
export function planSuspend(xs: readonly Summary[], reason: string): ActPlan | undefined {
  const ys = xs.filter(canSuspend)
  if (ys.length === 0) return undefined
  const why = reason.trim()
  const who = whoOf(ys, xs.length)
  const done = ys.length === 1 ? `${who} suspensa` : ys.length < xs.length ? `${ys.length} de ${xs.length} suspensas` : `${ys.length} suspensas`
  return {
    text: `${done}${why ? `: ${why}` : ''}`, who, of: xs.length,
    steps: ys.map((s) => ({ issue: s.id, fwd: { issue: s.id, do: 'suspend', ...(why ? { text: why } : {}) }, back: { issue: s.id, do: 'resume' } })),
  }
}

/**
 * The changes made in one opening of the tag chooser are one act: each issue keeps the way back it had at the first change, and the
 * note says the tags changed.
 */
export function joinPlans(prev: ActPlan, next: ActPlan): ActPlan {
  const at = new Map(prev.steps.map((s) => [s.issue, s]))
  for (const s of next.steps) {
    const was = at.get(s.issue)
    at.set(s.issue, { issue: s.issue, fwd: s.fwd, back: was ? was.back : s.back })
  }
  const steps = [...at.values()]
  const who = steps.length === 1 ? (next.steps.length === 1 ? next.who : prev.who) : `${steps.length} issues`
  return { text: `Etiquetas mudadas: ${who}`, who, steps, of: Math.max(prev.of, next.of) }
}

/** What is said when some steps failed: the ones that went stay, the others are told. */
export const failWord = (failed: number, of: number, why: string): string => `${failed === of ? 'Não consegui' : `${failed} de ${of} não foram`}: ${why}`

// ---- the chooser -----------------------------------------------------------------------------------

/** 0: none has it; 1: all; 2: only some (the half state). */
export type Has = 0 | 1 | 2
export const hasOf = (n: number, of: number): Has => (n === 0 ? 0 : n === of ? 1 : 2)

export interface PickRow { v: string; t: string; on: Has; make?: true }

/** A tag as the issues keep it: no `#`, lower case, spaces become dashes. Empty: not a tag. */
export const tagOf = (raw: string): string => raw.trim().replace(/^#+/, '').trim().toLowerCase().replace(/\s+/g, '-')

/**
 * The rows of the tag chooser: the tags some of the issues have first (with the half state), then the others, as the board knows them;
 * what is typed filters (case and accent folded), and a new tag is offered last when nothing is called that.
 */
export function tagRows(xs: readonly Summary[], query: string, known: readonly string[]): PickRow[] {
  const q = fold(query.trim().replace(/^#+/, ''))
  const all = [...new Set([...known, ...xs.flatMap((s) => s.tags)])].sort((a, b) => a.localeCompare(b))
  const has = (t: string): number => xs.filter((s) => s.tags.includes(t)).length
  const rows = all.map((t) => ({ v: t, t, on: hasOf(has(t), xs.length) })).filter((r) => q === '' || fold(r.t).includes(q))
  rows.sort((a, b) => Number(b.on > 0) - Number(a.on > 0))
  const made = tagOf(query)
  return made !== '' && !all.includes(made) ? [...rows, { v: made, t: made, on: 0 as Has, make: true as const }] : rows
}

/** The rows of the owner chooser: the agents the person can choose, each with how many of the issues it directs. */
export function ownerRows(xs: readonly Summary[], query: string, agents: readonly { slot: string; name: string }[]): PickRow[] {
  const q = fold(query.trim())
  return agents.filter((a) => a.slot !== 'user' && (q === '' || fold(a.name).includes(q)))
    .map((a) => ({ v: a.slot, t: a.name, on: hasOf(xs.filter((s) => ownerHere(s) === a.slot).length, xs.length) }))
}

/** The rows of the desk chooser: "sem mesa" first, then the desks, each with how many of the issues are in it. */
export function deskRows(xs: readonly Summary[], query: string, desks: readonly { id: string; name: string }[]): PickRow[] {
  const q = fold(query.trim())
  const all = [{ id: '', name: 'Sem mesa' }, ...desks]
  return all.filter((d) => q === '' || fold(d.name).includes(q)).map((d) => ({ v: d.id, t: d.name, on: hasOf(xs.filter((s) => (s.desk ?? '') === d.id).length, xs.length) }))
}

// ---- tidy up -----------------------------------------------------------------------------------------

export interface TidyCount { tag: number; owner: number; stale: number; issues: number }

/** What is out of order, by group and in all (an issue out of order in two ways is two in the groups and one in all). */
export function tidyCount(items: readonly Summary[], now: number): TidyCount {
  const c: TidyCount = { tag: 0, owner: 0, stale: 0, issues: 0 }
  for (const s of items) {
    const ks = tidyOf(s, now)
    if (ks.length === 0) continue
    c.issues++
    for (const k of ks) c[k]++
  }
  return c
}

/** The line of the offer and of the state: "9 a arrumar", or "Tudo arrumado" when it is over. */
export const tidyText = (n: number): string => (n > 0 ? `${n} a arrumar` : 'Tudo arrumado')

/** The cell a tidy group says is missing: the tag cell or the owner cell offers to fill it. */
export const gapOf = (group: string | undefined, by: string): Extract<TidyKey, 'tag' | 'owner'> | undefined =>
  by === 'tidy' && (group === 'tag' || group === 'owner') ? group : undefined

export { TIDY_LABEL, isLive }

// ---- the quiet line ----------------------------------------------------------------------------------

/**
 * What can want the one quiet line, first the one that takes it. A state the person entered himself (the pass, a sort, the tidy-up)
 * takes the line, because the way out is there; then, in the brief's precedence, what waits for him, the news, what is to tidy. The
 * delivery of step C goes first among those when it exists. The rest stands behind "mais N".
 */
export type LineKind = 'pass' | 'passEnd' | 'sort' | 'tidyOn' | 'hand' | 'waits' | 'news' | 'tidy'
const RANK: Record<LineKind, number> = { pass: 0, passEnd: 1, sort: 2, tidyOn: 3, hand: 4, waits: 5, news: 6, tidy: 7 }

export function orderLine<T extends { kind: LineKind }>(says: readonly T[]): T[] {
  return says.map((s, i) => ({ s, i })).sort((a, b) => RANK[a.s.kind] - RANK[b.s.kind] || a.i - b.i).map((x) => x.s)
}
