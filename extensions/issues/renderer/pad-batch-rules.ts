// The pure rules of the pad's multi-select and batch acts (renderer/pad.ts): the range a Shift+click takes, which acts apply to which
// issue, the counts the bar shows ("c/n"), the words of the note and the plan that undoes exactly one batch. No DOM, no requests: a
// rule that looks at an issue reads its Summary only.
import { usedAwayWords } from '../words.ts'
import type { Summary } from '../schema.ts'
import type { PauseAsk } from './client.ts'

/** The acts of the bar, in its order. */
export const BATCH_ACTS = ['resume', 'suspend', 'hibernate', 'close', 'reopen', 'desk'] as const
export type BatchAct = (typeof BATCH_ACTS)[number]

export const BATCH_LABEL: Record<BatchAct, string> = { resume: 'Retomar', suspend: 'Suspender', hibernate: 'Hibernar', close: 'Fechar', reopen: 'Reabrir', desk: 'Levar para' }
/** The note's word: "3 suspensas". */
const DONE: Record<BatchAct, readonly [string, string]> = {
  resume: ['retomada', 'retomadas'], suspend: ['suspensa', 'suspensas'], hibernate: ['hibernada', 'hibernadas'], close: ['fechada', 'fechadas'], reopen: ['reaberta', 'reabertas'], desk: ['levada', 'levadas'],
}

/** The ids from `a` to `b` in the order the list shows them, both ends in (either order). One end not in the list: only `b`. */
export function rangeIds(order: readonly string[], a: string | undefined, b: string): string[] {
  const j = order.indexOf(b)
  const i = a === undefined ? -1 : order.indexOf(a)
  if (j < 0) return []
  if (i < 0) return [b]
  return order.slice(Math.min(i, j), Math.max(i, j) + 1)
}

/** Whether the act means something for this issue (what does not stays as it is). `desk`: the one the issues would go to, when known. */
export function applies(act: BatchAct, s: Pick<Summary, 'stage' | 'pause' | 'desk' | 'away'>, target?: string): boolean {
  const closed = s.stage === 'closed'
  switch (act) {
    case 'resume': return !closed && s.pause !== undefined
    case 'suspend': return !closed && s.pause?.kind !== 'suspended'
    case 'hibernate': return !closed && s.pause?.kind !== 'hibernated'
    case 'close': return !closed
    case 'reopen': return closed
    case 'desk': return !closed && (target === undefined || (s.desk ?? '') !== target || s.away?.desk !== undefined)
  }
}

export interface Reach { c: number; n: number }
/** How many of the chosen the act reaches. */
export function reachOf(act: BatchAct, chosen: readonly Pick<Summary, 'stage' | 'pause' | 'desk' | 'away'>[], target?: string): Reach {
  let c = 0
  for (const s of chosen) if (applies(act, s, target)) c++
  return { c, n: chosen.length }
}
/** What a button says beside its name: "c/n" only when the act reaches some of them. */
export const reachWords = (r: Reach): string => (r.c > 0 && r.c < r.n ? `${r.c}/${r.n}` : '')
export const reachTitle = (act: BatchAct, r: Reach): string =>
  r.c === 0 ? `${BATCH_LABEL[act]}: nenhuma das ${r.n} escolhidas se aplica.` : r.c < r.n ? `Vale para ${r.c} das ${r.n}. As outras ficam como estão.` : `${BATCH_LABEL[act]}: vale para as ${r.n}.`

/** "3 escolhidas", "1 escolhida", plus "2 fora da vista" when some chosen issue is not in the list now. */
export function chosenWords(n: number, out: number): { head: string; out: string } {
  return { head: `${n} ${n === 1 ? 'escolhida' : 'escolhidas'}`, out: out > 0 ? `${out} fora da vista` : '' }
}

/** The group's head offers "escolher grupo" until every issue of it is chosen, then "soltar grupo". */
export const groupAllChosen = (ids: readonly string[], chosen: ReadonlySet<string>): boolean => ids.length > 0 && ids.every((id) => chosen.has(id))
/** The ids a press on the group's head changes: all of them when some are not chosen yet, else none of them stays chosen. */
export const groupToggle = (ids: readonly string[], chosen: ReadonlySet<string>): { add: string[]; drop: string[] } =>
  groupAllChosen(ids, chosen) ? { add: [], drop: [...ids] } : { add: ids.filter((id) => !chosen.has(id)), drop: [] }

/** One step of the plan that undoes a batch: what the issue was before, in the daemon's own verbs. */
export type UndoStep =
  | { id: string; act: 'resume' | 'close' | 'reopen' }
  | { id: string; act: 'suspend' | 'hibernate'; ask: PauseAsk }
  | { id: string; act: 'desk'; desk: string }

const askOf = (p: NonNullable<Summary['pause']>): PauseAsk => ({
  ...(p.reason !== undefined ? { reason: p.reason } : {}),
  ...(p.back && Object.keys(p.back).length > 0 ? { back: p.back } : {}),
})

/** What puts the issue back where it was before `act` took it: only the issues the act reached (the others were not touched). */
export function undoPlan(act: BatchAct, before: readonly Pick<Summary, 'id' | 'stage' | 'pause' | 'desk' | 'away'>[], target?: string): UndoStep[] {
  const out: UndoStep[] = []
  for (const s of before) {
    if (!applies(act, s, target)) continue
    if (act === 'close') out.push({ id: s.id, act: 'reopen' })
    else if (act === 'reopen') out.push({ id: s.id, act: 'close' })
    else if (act === 'desk') out.push({ id: s.id, act: 'desk', desk: s.desk ?? '' })
    else if (s.pause) out.push({ id: s.id, act: s.pause.kind === 'suspended' ? 'suspend' : 'hibernate', ask: askOf(s.pause) })
    else out.push({ id: s.id, act: 'resume' })
  }
  return out
}

/** "3 suspensas" (what was done, by count), and what the closed ones leave in use on another machine. */
export const doneWords = (act: BatchAct, n: number, usedAway = 0): string => `${n} ${DONE[act][n === 1 ? 0 : 1]}${usedAway > 0 ? `; ${usedAwayWords(usedAway)}` : ''}`

/**
 * The note of an act on ONE row, as the drawing words it: "“título” fechada; 2 pedidos saem da fila" (`lost`: what waited for the person
 * in an issue just closed), "“título” em ※Mesa" / "“título” fora de mesa" (`desk`: the desk's name, '' for none; a `drawer` goes without the ※).
 */
export function oneWords(act: BatchAct, title: string, o: { lost?: number; usedAway?: number; desk?: string; drawer?: boolean } = {}): string {
  if (act === 'desk') return `“${title}” ${o.desk ? `em ${o.drawer ? '' : '※'}${o.desk}` : 'fora de mesa'}`
  const lost = act === 'close' ? o.lost ?? 0 : 0
  return `“${title}” ${DONE[act][0]}${lost > 0 ? `; ${lost} ${lost === 1 ? 'pedido sai' : 'pedidos saem'} da fila` : ''}${act === 'close' && o.usedAway ? `; ${usedAwayWords(o.usedAway)}` : ''}`
}

/** The inline answer's words. */
export const ownerFollows = (ownerName: string | undefined): string => (ownerName ? `Segue em ${ownerName}.` : 'Segue com o time.')
export const suggests = (ownerName: string | undefined): string => `${ownerName ?? 'O dono'} sugere:`
