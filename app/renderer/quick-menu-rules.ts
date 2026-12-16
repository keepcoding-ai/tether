// The quick sessions menu's model, pure: from the daemon's fixed-size summary (or from search results) to the lines the menu
// shows. The menu reads a SUMMARY, never the list of all sessions; whatever the number of sessions, it has at most
// QUICK_MENU_MAX_LINES lines and never scrolls. The ended ones are never in the standing lists (a search may find one).
import type { SessionsSummary } from '../../src/daemon/sessions-index.ts'
import { PANE_STATE_TEXT } from '../shared/pane-state.ts'
import { deskLabel, type SessionRow } from '../../src/daemon/sessions-query.ts'
import { SESSION_STATE_LABEL, isLiveState, type SessionStateId } from '../../src/daemon/sessions-vocab.ts'
import { formatAgo } from './sessions-rules.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'
import { activeEntries, pauseBand, stoppedAtStep } from './pause-rules.ts'

export const QUICK_MENU_MAX_LINES = 12
export const QUICK_SEARCH_LIMIT = 8
/** How many calling sessions the daemon's summary carries; more than this reads "e mais N". */
const CALLING_SHOWN = 5
const NO_DESK = 'Sem mesa'

export type QuickAction = 'pause' | 'follow' | 'resume-all' | 'cancel-pause'

export interface QuickLine {
  kind: 'calling' | 'recent' | 'result' | 'more' | 'loose'
  /** The session to go to (absent on `more` and `loose`, which open the full screen). */
  slotId?: string
  /** The name, else the start of the conversation, else "sem conversa". */
  title: string
  /** True when `title` is not a name (the menu draws it in italics). */
  anonymous?: boolean
  /** The agent's engine (`SessionRow.kind`), when the line knows it: the menu draws the identity from it if the app has no slot. */
  engine?: string
  state?: SessionStateId
  stateLabel?: string
  desk?: string
  /** "agora", "há 5 min": since when it calls, or when the person last touched it. */
  when?: string
  /** `calling`: why it calls ("perguntou" / "terminou"), and what it asks. */
  reason?: string
  ask?: string
  /** What the line's own button says: "Espiar" on a calling one, "Ir" on a live one, "Reabrir" on a stopped one. */
  button?: string
  /** `loose` and `more`: the whole line's text. */
  text?: string
}

export interface QuickFooterItem { action: QuickAction; label: string; enabled: boolean; title?: string }

export interface QuickModel {
  mode: 'standing' | 'search'
  /** The one-line summary, clickable parts left out: "3 chamam você · 11 trabalhando · 3 ociosas" (empty when nothing is alive). */
  summary: string
  lines: QuickLine[]
  /** Said when there is nothing to list ("Nenhuma sessão chama você nem foi mexida há pouco."). */
  empty?: string
  footer: QuickFooterItem[]
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** "3 chamam você · 11 trabalhando · 3 ociosas": the vocabulary's words, the same counts as the box. */
export function summaryText(s: SessionsSummary): string {
  const parts: string[] = []
  const calling = s.byState.calling
  if (calling > 0) parts.push(plural(calling, 'chama você', 'chamam você'))
  if (s.byState.working > 0) parts.push(`${s.byState.working} ${PANE_STATE_TEXT.busy}`)
  if (s.byState.idle > 0) parts.push(plural(s.byState.idle, 'ociosa', 'ociosas'))
  return parts.join(' · ')
}

/** The title a line shows: the name, else the first line of the conversation (italic), else "sem conversa" (italic). */
export function titleOf(name: string | undefined, start: string | undefined): { title: string; anonymous: boolean } {
  const n = name?.trim()
  if (n) return { title: n, anonymous: false }
  const st = start?.trim()
  return { title: st || 'sem conversa', anonymous: true }
}

const buttonOf = (state: SessionStateId): string => (isLiveState(state) ? 'Ir' : 'Reabrir')

// The pause is the tether's state, not a gesture on sessions: it lives in the block on top (pauseState), not in the footer.
const footerOf = (_s: SessionsSummary | undefined): QuickFooterItem[] => [{ action: 'follow', label: 'Acompanhar…', enabled: true }]

/** A session the pause holds, for the menu's two groups ("Parou na pausa", "Seguradas pela pausa"). */
export interface QuickPauseRow { slotId: string; note?: string }

/**
 * The tether's state, on top of the menu, apart from the sessions: running (with "Pausar…", only when someone works) or paused, read
 * from the tetherd's batch: since when, how long ago, what it holds, "Retomar todos" and "Cancelar pausa", and who stopped or is held.
 */
export type QuickPauseState =
  | { kind: 'running'; canPause: boolean; pauseTitle: string }
  | { kind: 'paused'; title: string; ago: string; text: string; busy: boolean; act: 'resume' | 'cancel'; stopped: QuickPauseRow[]; held: QuickPauseRow[] }


export function pauseState(batch: PauseBatch | null | undefined, working: number, now: number): QuickPauseState {
  const band = pauseBand(batch)
  if (!band || !batch) {
    return { kind: 'running', canPause: working > 0, pauseTitle: working > 0 ? `Pedir pausa aos ${working} que trabalham` : 'Ninguém trabalhando agora' }
  }
  const live = activeEntries(batch).filter(e => e.state !== 'resumed' && e.state !== 'resume-skipped')
  const row = (e: (typeof live)[number]): QuickPauseRow => ({ slotId: e.slotId, ...(e.note ? { note: e.note } : {}) })
  // "Parou na pausa": stopped at its own step (with its note, when it left one). "Seguradas": the rest it holds (stopping, or idle).
  const stopped = live.filter(stoppedAtStep).map(row)
  const held = live.filter(e => !stoppedAtStep(e)).map(row)
  const noted = stopped.some(r => r.note !== undefined)
  const parts: string[] = []
  if (stopped.length > 0) parts.push(`${stopped.length === 1 ? '1 parou' : `${stopped.length} pararam`}${noted ? (stopped.length === 1 ? ' e deixou nota' : ' e deixaram nota') : ''}`)
  if (held.length > 0) parts.push(held.length === 1 ? '1 está segurada' : `${held.length} estão seguradas`)
  const text = `Nenhum sinal chega às guias.${parts.length > 0 ? ` ${parts.join('; ')}.` : ''}`
  return { kind: 'paused', title: band.title, ago: formatAgo(now - Date.parse(batch.createdAt)), text, busy: band.busy, act: band.act, stopped, held }
}

/**
 * The standing menu. Budget: at most 12 lines. The calling ones come first (<= 5, then "e mais N"), then the loose line
 * (when any live session is in no desk), then the recent ones fill what is left; displayed order: calling, recent, loose.
 */
export function standingModel(s: SessionsSummary | undefined, now: number): QuickModel {
  if (!s) return { mode: 'standing', summary: '', lines: [], empty: 'Carregando…', footer: footerOf(undefined) }
  const calling: QuickLine[] = s.calling.slice(0, CALLING_SHOWN).map(c => {
    const t = titleOf(c.name, c.start)
    return {
      kind: 'calling', slotId: c.slotId, ...t, state: 'calling', stateLabel: SESSION_STATE_LABEL.calling, desk: c.deskName ?? NO_DESK,
      when: formatAgo(now - c.since), reason: c.reason === 'asked' ? 'perguntou' : 'terminou', ...(c.ask ? { ask: c.ask } : {}), button: 'Espiar',
    }
  })
  const more: QuickLine[] = s.byState.calling > calling.length
    ? [{ kind: 'more', title: '', text: `e mais ${s.byState.calling - calling.length} chamando você` }]
    : []
  const loose: QuickLine[] = s.loose.count > 0
    ? [{ kind: 'loose', title: '', text: `${plural(s.loose.count, 'viva sem mesa', 'vivas sem mesa')}${s.loose.memoryMB > 0 ? ` · ${formatMB(s.loose.memoryMB)}` : ''}` }]
    : []
  const room = Math.max(0, QUICK_MENU_MAX_LINES - calling.length - more.length - loose.length)
  const recent: QuickLine[] = s.recent
    .filter(r => r.state !== 'ended') // never an ended session in the standing lists
    .slice(0, room)
    .map(r => {
      const t = titleOf(r.name, r.start)
      return { kind: 'recent', slotId: r.slotId, ...t, state: r.state, stateLabel: SESSION_STATE_LABEL[r.state], desk: r.deskName ?? NO_DESK, when: formatAgo(now - r.at), button: buttonOf(r.state) }
    })
  const lines = [...calling, ...more, ...recent, ...loose]
  return {
    mode: 'standing', summary: summaryText(s), lines, footer: footerOf(s),
    ...(calling.length + recent.length === 0 ? { empty: 'Nada chama você e nada foi mexido há pouco. Digite acima para achar uma sessão.' } : {}),
  }
}

/** The search: the best results (<= 8, ended ones allowed) replace the standing lists. */
export function searchModel(rows: readonly SessionRow[], s: SessionsSummary | undefined, now: number): QuickModel {
  const lines: QuickLine[] = rows.slice(0, QUICK_SEARCH_LIMIT).map(r => {
    const t = titleOf(r.name, r.start)
    return {
      kind: 'result', slotId: r.slotId, ...t, engine: r.kind, state: r.state, stateLabel: SESSION_STATE_LABEL[r.state], desk: deskLabel(r.deskKey, r.deskName),
      when: formatAgo(now - (r.touch ?? r.activity)), button: buttonOf(r.state),
    }
  })
  return { mode: 'search', summary: s ? summaryText(s) : '', lines, footer: footerOf(s), ...(lines.length === 0 ? { empty: 'Nenhuma sessão encontrada.' } : {}) }
}

/** "390 MB" / "1,2 GB". */
export function formatMB(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1).replace('.', ',')} GB` : `${Math.round(mb)} MB`
}

/** How the daemon met the quick menu's `sessions-summary` probe: an older tetherd answers an error ("mensagem desconhecida"). */
export type ProbeOutcome = 'ok' | 'error' | 'rejected' | 'timeout'
/** How long the probe waits before the Sessions button gives up on the quick menu. */
export const PROBE_TIMEOUT_MS = 2000

/** The Sessions button opens the quick menu only on a daemon that answered the summary; anything else gets the old menu. */
export function menuFor(outcome: ProbeOutcome): 'quick' | 'old' {
  return outcome === 'ok' ? 'quick' : 'old'
}
