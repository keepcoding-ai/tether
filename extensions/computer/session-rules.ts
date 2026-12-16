// The pad "Computador" on the agent-resources mold (app/renderer/resource-pad.ts): a computer-use session (sessions.ts) as the
// mold's record, the adapter over the sessions' lifecycle on the pipe (wire.ts: resources, sessions {reserved}, restore, empty,
// release, close, reopen), and the rules of the replay (replay.ts): which screen each step shows, where the keys move, what the action list
// keeps in view. Pure: the unit tests run these as they are.
import { CLOSE_ACTION, type PadCounts, type PadRequest, type RequestKind, type ResourceAdapter, type ResourceRecord, type RowAction } from '../../app/shared/resource-pad-rules.ts'
import type { ResourceCounts } from '../../app/shared/resource-life.ts'
import { CLOSE_REASON_TEXT } from '../../app/shared/resource-lease.ts'
import type { JournalEntry } from './journal.ts'
import type { ComputerSession } from './sessions.ts'

/** The header's words: "1 ativa · 12 encerradas · 3 na reserva"; `item` is what the confirm and the undo line call one. */
export const SESSION_WORDS = {
  active: ['ativa', 'ativas'],
  closed: ['encerrada', 'encerradas'],
  reserved: ['na reserva', 'na reserva'],
  item: ['sessão', 'sessões'],
} as const satisfies { active: readonly [string, string]; closed: readonly [string, string]; reserved: readonly [string, string]; item: readonly [string, string] }

const pad2 = (n: number): string => String(n).padStart(2, '0')
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** When a session started: '14:03' on the same day as `now`, else '05/12 14:03'. Local time. */
export function startText(at: number, now: number): string {
  const d = new Date(at)
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return sameDay(d, new Date(now)) ? hm : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${hm}`
}

/** How long a session ran, first to last action: '< 1 min', '12 min', '1 h 05 min'. */
export function durationText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000)
  if (min < 1) return '< 1 min'
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h ${pad2(min % 60)} min`
}

export const actionsText = (n: number): string => (n === 1 ? '1 ação' : `${n} ações`)
/** After the duration of an earlier session (lines recorded before sessions existed, sessions.ts legacy). */
export const LEGACY_MARK = 'anterior'
export const failuresText = (n: number): string => (n === 1 ? '1 falha' : `${n} falhas`)

/** A session's name where the row is not (the replay's bar, the reserve): 'Sessão das 14:03' / 'Sessão de 05/12 14:03'. */
export function sessionTitle(startedAt: number, now: number): string {
  const t = startText(startedAt, now)
  return t.length <= 5 ? `Sessão das ${t}` : `Sessão de ${t}`
}

/** The thumbnail's key in the pad's cache: one slot's file name. */
export const shotKey = (slotId: string, name: string): string => `${slotId}/${name}`

/**
 * How a session ended when nobody closed it: the control went back after its idle window, its lease ran out, or its agent left.
 * Such a session stays on the pad's list as abandoned until the person (or "Limpar") closes it; one its agent closed or she
 * closed goes to the Fechados.
 */
export const ABANDONED_ENDS: ReadonlySet<string> = new Set(['idle', 'expired', 'ended'])

/** What the pad knows besides the session itself: whether it holds the mouse now, and what its agent is doing (a gerund). */
export interface SessionNow { using?: boolean; doing?: string }

/** The detail line of a row, 'actions · failures · what it is doing' (an earlier session says so after them). */
export function sessionDetail(s: ComputerSession, doing: string): string {
  const n = s.failures ?? 0
  return [actionsText(s.actions), n > 0 ? failuresText(n) : '', s.legacy ? LEGACY_MARK : '', doing].filter(Boolean).join(' · ')
}

/**
 * A session as the mold's record: its group is its agent, its time is its start (a session never jumps in its group while the
 * agent acts), the detail line is 'actions · failures · what it is doing', the value is the duration, and what else the row
 * shows (the last screen, whether it holds the mouse) goes in `sig`, so the row is redrawn only when one of them changes. One
 * that ended by itself (ABANDONED_ENDS; not an earlier session, which is history) is `keep`: it stays on the list, abandoned, saying why it ended.
 */
export function sessionRecord(s: ComputerSession, now: number, o: SessionNow = {}): ResourceRecord {
  const kept = s.state === 'closed' && !s.legacy && s.closedBy !== undefined && ABANDONED_ENDS.has(s.closedBy)
  const note = s.state === 'closed' && s.closedBy ? CLOSED_BY[s.closedBy] : undefined
  const doing = s.state === 'active' ? (o.doing ?? '') : kept && note ? note : ''
  return {
    id: s.id, owner: s.slotId, state: s.state, title: sessionTitle(s.startedAt, now), sub: sessionDetail(s, doing),
    at: s.state === 'deleted' ? (s.deletedAt ?? s.lastAt) : s.startedAt, badge: durationText(s.lastAt - s.startedAt),
    sig: `${s.failures ?? 0}|${s.lastShot ?? ''}|${o.using ? 'use' : ''}`,
    ...(note ? { closedNote: note } : {}),
    ...(kept ? { keep: true } : {}),
  }
}

/** On the pad's list: the active ones and the ones that ended by themselves (the rest are in the Fechados). */
export const sessionListed = (r: Pick<ResourceRecord, 'state' | 'keep'>): boolean => r.state === 'active' || r.keep === true

/** The red action of a row: "Parar" (⏹) on a live session, "Fechar" (✕) on one that ended. The mold's own close runs both. */
export const STOP_ACTION: RowAction = { ...CLOSE_ACTION, icon: 'stop', tip: 'Parar' }
/** The own action: the replay. */
export const REPLAY_ACTION: RowAction = { id: 'computer.replay', slot: 'own', icon: 'play', tip: 'Reproduzir' }
/** The row's actions in its state: red then own (the export is in the ⋯). */
export const sessionActions = (r: Pick<ResourceRecord, 'state'>): readonly RowAction[] => [r.state === 'active' ? STOP_ACTION : CLOSE_ACTION, REPLAY_ACTION]

/** Who closed a session and why, for its row in the closed view. */
/** The reasons of the closed view (CLOSE_REASON_TEXT): idle past the window and past the hour are both the lease running out. */
const CLOSED_BY: Record<NonNullable<ComputerSession['closedBy']>, string> = {
  agent: CLOSE_REASON_TEXT.done, idle: CLOSE_REASON_TEXT.expired, expired: CLOSE_REASON_TEXT.expired, ended: CLOSE_REASON_TEXT.gone, user: CLOSE_REASON_TEXT.user,
}

/** The sessions' lifecycle on the pipe, as the renderer asks it (a fake over a real ComputerSessions in the units). */
export interface ComputerResourceService {
  counts(): Promise<ResourceCounts>
  reserved(): Promise<ComputerSession[]>
  restore(id: string): Promise<boolean>
  empty(ids?: readonly string[]): Promise<string[]>
  release(slotId: string, ids: readonly string[]): Promise<number>
  /** "Fechar": the person closes these sessions of the slot (an active one stops and the control goes back). */
  close(slotId: string, ids: readonly string[]): Promise<number>
  /** "Reabrir", Desfazer: these closed sessions are on the list again. */
  reopen(slotId: string, ids: readonly string[]): Promise<number>
}

/** The mold's adapter over the sessions' lifecycle. */
export function computerAdapter(svc: ComputerResourceService, now: () => number = Date.now): ResourceAdapter {
  return {
    counts: (): Promise<PadCounts> => svc.counts(),
    async reserved() {
      const t = now()
      return (await svc.reserved()).filter(s => s.state === 'deleted').map(s => sessionRecord(s, t)).sort((a, b) => b.at - a.at)
    },
    restore: id => svc.restore(id),
    emptyReserved: async ids => (await svc.empty(ids)).length,
    release: (owner, ids) => svc.release(owner, ids),
    close: (owner, ids) => svc.close(owner, ids),
    reopen: (owner, ids) => svc.reopen(owner, ids),
  }
}

// ── The replay ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// A step is one action of the session, oldest first. The screen a step shows is the newest capture at or before it: an action
// without a capture of its own (a click, a key) shows the screen as the agent last saw it.

/** For each step, the step whose capture it shows (-1: no capture yet). One pass. */
export function framesOf(entries: readonly Pick<JournalEntry, 'shots'>[]): Int32Array<ArrayBuffer> {
  const out = new Int32Array(entries.length)
  let last = -1
  for (let i = 0; i < entries.length; i++) {
    const shots = entries[i]!.shots
    if (Array.isArray(shots) && shots.some(n => typeof n === 'string')) last = i
    out[i] = last
  }
  return out
}

/** The capture a step shows: the newest file name of the step it points at. */
export function frameName(entries: readonly Pick<JournalEntry, 'shots'>[], frames: Int32Array, step: number): string | undefined {
  const at = frames[step] ?? -1
  if (at < 0) return undefined
  const shots = (entries[at]!.shots ?? []).filter(n => typeof n === 'string')
  return shots.at(-1)
}

export const clampStep = (step: number, count: number): number => (count <= 0 ? 0 : Math.min(count - 1, Math.max(0, Math.floor(step))))

/** Where a key moves the replay: ←/→ one step, Home/End the ends, PageUp/PageDown ten; undefined: not a replay key. */
export function stepForKey(key: string, step: number, count: number): number | undefined {
  const to = key === 'ArrowLeft' ? step - 1 : key === 'ArrowRight' ? step + 1 : key === 'Home' ? 0 : key === 'End' ? count - 1
    : key === 'PageUp' ? step - 10 : key === 'PageDown' ? step + 10 : undefined
  return to === undefined ? undefined : clampStep(to, count)
}

/** The action list's scroll that keeps row `step` in view (the same scroll when it is already in view). Arithmetic only. */
export function scrollToShow(step: number, scrollTop: number, viewport: number, rowHeight: number): number {
  const top = step * rowHeight
  if (top < scrollTop) return top
  if (viewport > 0 && top + rowHeight > scrollTop + viewport) return top + rowHeight - viewport
  return scrollTop
}

/** The step's position line: '3 de 30'. */
export const positionText = (step: number, count: number): string => (count <= 0 ? '0 de 0' : `${step + 1} de ${count}`)

// ── The replay in plain words (M4 of the management pads) ─────────────────────────────────────────────────────────────────
// A step of the replay is an item: one action, or a run of the same read-only action repeated ("12 capturas da tela"). Each
// item says what the agent did in words, how it came out, and where it aimed on the image; the JSON of the log never shows.

/** The tools whose consecutive runs merge into one item: they read, they change nothing on the screen. */
const MERGING_TOOLS: ReadonlySet<string> = new Set([
  'ComputerScreenshot', 'ComputerZoom', 'ComputerDisplays', 'ComputerCursor', 'ComputerMove', 'ComputerWait', 'ComputerElements', 'ComputerWindows',
])

/** A run of the same tool in the plural: '12 capturas da tela'. */
const PLURAL: Record<string, string> = {
  ComputerScreenshot: 'capturas da tela', ComputerZoom: 'ampliações da tela', ComputerDisplays: 'leituras das telas', ComputerCursor: 'leituras do cursor',
  ComputerMove: 'movimentos do mouse', ComputerWait: 'esperas', ComputerElements: 'leituras dos elementos', ComputerWindows: 'listas de janelas',
}

type Args = Record<string, unknown>
const strArg = (a: Args, k: string): string | undefined => (typeof a[k] === 'string' && a[k] !== '' ? a[k] as string : undefined)
const numArg = (a: Args, k: string): number | undefined => (typeof a[k] === 'number' && Number.isFinite(a[k]) ? a[k] as number : undefined)
/** A text of the arguments in quotes, short (the log already cut long ones as '… (N chars)'). */
function quoted(t: string, max = 40): string {
  const flat = t.replace(/… \(\d+ chars\)$/, '…').replace(/\s+/g, ' ')
  return `"${flat.length > max ? `${flat.slice(0, max - 1)}…` : flat}"`
}
/** 'ctrl+shift+s' → 'Ctrl+Shift+S'. */
const keysText = (keys: string): string => keys.split('+').map(k => (k.length <= 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1))).join('+')

/** What one action did, in words: 'Clicou duas vezes', 'Digitou "olá"', 'Apertou Ctrl+S', 'Capturou a tela'. */
export function actionWords(e: Pick<JournalEntry, 'tool' | 'args'>): string {
  const a: Args = e.args && typeof e.args === 'object' ? e.args : {}
  switch (e.tool) {
    case 'ComputerScreenshot': return 'Capturou a tela'
    case 'ComputerZoom': return 'Ampliou um trecho da tela'
    case 'ComputerDisplays': return 'Leu as telas'
    case 'ComputerCursor': return 'Leu a posição do cursor'
    case 'ComputerClick': {
      const times = numArg(a, 'times') ?? 1
      const right = strArg(a, 'button') === 'right'
      return `Clicou${times === 2 ? ' duas vezes' : times === 3 ? ' três vezes' : ''}${right ? ' com o botão direito' : ''}`
    }
    case 'ComputerMove': return 'Moveu o mouse'
    case 'ComputerDrag': return 'Arrastou com o mouse'
    case 'ComputerMouseDown': return 'Apertou o botão do mouse'
    case 'ComputerMouseUp': return 'Soltou o botão do mouse'
    case 'ComputerScroll': {
      const dy = numArg(a, 'dy') ?? 0, dx = numArg(a, 'dx') ?? 0
      return dy > 0 ? 'Rolou para baixo' : dy < 0 ? 'Rolou para cima' : dx !== 0 ? 'Rolou para o lado' : 'Rolou'
    }
    case 'ComputerType': { const t = strArg(a, 'text'); return t ? `Digitou ${quoted(t)}` : 'Digitou' }
    case 'ComputerKey': { const k = strArg(a, 'keys'); return k ? `Apertou ${keysText(k)}` : 'Apertou uma tecla' }
    case 'ComputerWait': {
      const name = strArg(a, 'name'), s = numArg(a, 'seconds')
      return name ? `Esperou por ${quoted(name)}` : s !== undefined ? `Esperou ${String(s).replace('.', ',')} s` : 'Esperou'
    }
    case 'ComputerElements': return 'Leu os elementos da janela'
    case 'ComputerAct': {
      const id = strArg(a, 'id') ?? (numArg(a, 'id') !== undefined ? `e${numArg(a, 'id')}` : undefined)
      const verb = strArg(a, 'do') === 'set_value' ? 'Preencheu' : 'Acionou'
      return id ? `${verb} o elemento ${id}` : `${verb} um elemento`
    }
    case 'ComputerWindows': return 'Listou as janelas'
    case 'ComputerFocus': return 'Trouxe uma janela para a frente'
    case 'ComputerOpen': { const t = strArg(a, 'target'); return t ? `Abriu ${quoted(t)}` : 'Abriu um programa' }
    case 'ComputerClipboard': return strArg(a, 'mode') === 'write' ? 'Copiou para a área de transferência' : 'Leu a área de transferência'
    case 'ComputerBatch': { const n = Array.isArray(a.actions) ? a.actions.length : 0; return n ? `Fez ${n} ações de uma vez` : 'Fez ações de uma vez' }
    case 'ComputerControl': return 'Mexeu no controle do computador'
    default: return e.tool.replace(/^Computer/, '') || 'Ação'
  }
}

const REFUSED_WORDS: Record<string, string> = { paused: 'recusada: estava pausado', person: 'recusada: você estava usando', turn: 'recusada: outro agente estava usando', deciding: 'recusada: você estava decidindo se instala uma extensão' }
const msText = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} s` : `${Math.max(0, Math.round(ms))} ms`)

/** The error of a failed action as a sentence: a batch's JSON gives its failed step's error; anything else, its first line. */
export function errorWords(result: string): string {
  const t = result.trim()
  if (t.startsWith('{')) {
    try {
      const v = JSON.parse(t) as { failed?: { error?: unknown }; screenshotError?: unknown }
      const m = typeof v.failed?.error === 'string' ? v.failed.error : typeof v.screenshotError === 'string' ? v.screenshotError : undefined
      if (m) return m
    } catch { /* a cut JSON: not shown */ }
    return 'erro'
  }
  return t.split('\n')[0]!.slice(0, 160) || 'erro'
}

/** How an action came out: 'ok · 40 ms', 'recusada: estava pausado', 'falhou: janela sumiu'. Never the raw result. */
export function resultWords(e: Pick<JournalEntry, 'ok' | 'refused' | 'result' | 'ms'>): string {
  if (e.refused) return REFUSED_WORDS[e.refused] ?? 'recusada'
  if (e.ok) return `ok · ${msText(e.ms)}`
  return `falhou: ${errorWords(e.result ?? '')}`
}

export type ItemOutcome = 'ok' | 'failed' | 'refused'
export const outcomeOf = (e: Pick<JournalEntry, 'ok' | 'refused'>): ItemOutcome => (e.refused ? 'refused' : e.ok ? 'ok' : 'failed')

/** One step of the replay: entries `first`..`last` (oldest first), one action or a run of the same read-only one. */
export interface ReplayItem { first: number; last: number }

/** The replay's steps: consecutive successful runs of the same read-only tool merge; everything else is a step of its own. */
export function replayItems(entries: readonly Pick<JournalEntry, 'tool' | 'ok' | 'refused'>[]): ReplayItem[] {
  const out: ReplayItem[] = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    const prev = out.at(-1)
    const p = prev ? entries[prev.last]! : undefined
    if (prev && p && p.tool === e.tool && MERGING_TOOLS.has(e.tool) && outcomeOf(p) === 'ok' && outcomeOf(e) === 'ok') prev.last = i
    else out.push({ first: i, last: i })
  }
  return out
}

/** An item's words: the action's, or the run's count in the plural ('12 capturas da tela'). */
export function itemWords(item: ReplayItem, entries: readonly Pick<JournalEntry, 'tool' | 'args'>[]): string {
  const n = item.last - item.first + 1
  const e = entries[item.last]!
  return n > 1 ? `${n} ${PLURAL[e.tool] ?? 'ações iguais'}` : actionWords(e)
}

/**
 * Where to mark the action on the image, in percent of the image: the step's point placed on the rectangle the frame's capture
 * covers. Undefined: the action aimed nowhere, the capture has no rectangle, or the point lies outside it.
 */
export function markOf(point: JournalEntry['point'], frame: JournalEntry['frame']): { left: number; top: number } | undefined {
  if (!point || !frame || !(frame.w > 0) || !(frame.h > 0)) return undefined
  const left = ((point.x - frame.x) / frame.w) * 100, top = ((point.y - frame.y) / frame.h) * 100
  if (!(left >= 0 && left <= 100 && top >= 0 && top <= 100)) return undefined
  return { left: Math.round(left * 100) / 100, top: Math.round(top * 100) / 100 }
}

/** The speeds of "Tocando", and how long a step shows at each. */
export const SPEEDS = [1, 2, 4] as const
export type Speed = typeof SPEEDS[number]
export const STEP_MS = 1200
export const stepMsAt = (speed: Speed): number => STEP_MS / speed
export const nextSpeed = (speed: Speed): Speed => SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!
export const speedText = (speed: Speed): string => `${speed}×`

// ── The list: lease and the errors that stopped an agent ──────────────────────────────────────────────────────────────────

/** An active session's lease in its row: the idle window by default, the asked deadline otherwise. */
export function sessionLeaseText(s: Pick<ComputerSession, 'state' | 'leaseUntil' | 'renewals'>): string {
  if (s.state !== 'active') return ''
  if (s.leaseUntil === undefined) return 'devolve o controle após 5 min parado'
  const d = new Date(s.leaseUntil)
  const n = s.renewals?.length ?? 0
  return `até ${pad2(d.getHours())}:${pad2(d.getMinutes())}${n > 1 ? ` · prorrogada ${n - 1}×` : ''}`
}

/** An agent whose last action failed and that did nothing since for this long is stopped on that error. */
export const STOPPED_AFTER_MS = 60_000

export const COMPUTER_REQUEST_KINDS: readonly RequestKind[] = [
  { id: 'stopped', label: ['erro parado', 'erros parados'], title: 'Erros que pararam agentes', act: 'Ver', batch: 'Marcar como vistos' },
]

/** A request's id: the session it is about. */
export const stoppedRequestId = (sessionId: string): string => `stop:${sessionId}`
export const sessionOfRequest = (id: string): string | undefined => (id.startsWith('stop:') ? id.slice(5) : undefined)

/**
 * The errors that left an agent stopped: a session whose last action failed, and then nothing for STOPPED_AFTER_MS (still
 * active), or that closed on it (the control went back, the lease ran out). One request per session, keyed by the error's
 * words: the same error of several agents is one row in the queue. `seen`: the sessions the person already looked at.
 */
export function stoppedRequests(list: Iterable<ComputerSession>, now: number, seen: ReadonlySet<string>): PadRequest[] {
  const out: PadRequest[] = []
  for (const s of list) {
    if (!s.lastError || seen.has(s.id) || s.state === 'deleted') continue
    const stopped = s.state === 'active' ? now - s.lastAt >= STOPPED_AFTER_MS : s.closedBy === 'idle' || s.closedBy === 'expired'
    if (!stopped) continue
    const words = errorWords(s.lastError)
    out.push({ id: stoppedRequestId(s.id), kind: 'stopped', owner: s.slotId, title: `"${words.length > 70 ? `${words.slice(0, 69)}…` : words}"`, sub: sessionTitle(s.startedAt, now), key: `err:${words.toLowerCase()}` })
  }
  return out
}

/** When the next active session turns stopped (the pad's one timer, while it shows); undefined: none will. */
export function nextStopAt(list: Iterable<ComputerSession>, now: number, seen: ReadonlySet<string>): number | undefined {
  let at: number | undefined
  for (const s of list) {
    if (s.state !== 'active' || !s.lastError || seen.has(s.id)) continue
    const t = s.lastAt + STOPPED_AFTER_MS
    if (t > now && (at === undefined || t < at)) at = t
  }
  return at
}

/** The trail of a session's detail: the agent and when it started ("knot-m7 · 16:40"). */
export const sessionCrumb = (agent: string, startedAt: number, now: number): string => `${agent} · ${startText(startedAt, now)}`

/** Where the sessions whose stopping error the person looked at are kept across reloads (the renderer's localStorage). */
export const SEEN_KEY = 'tether.computer.seen-sessions'
/** How many seen sessions are kept: the oldest go first. */
export const SEEN_MAX = 500
/** The seen sessions from what was stored (anything unreadable: none). */
export function readSeen(raw: string | null | undefined): string[] {
  try { const v: unknown = JSON.parse(raw ?? '[]'); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-SEEN_MAX) : [] } catch { return [] }
}

/** Shown wider than this (device pixels), the replay swaps a thumbnail (journal.ts THUMB_SIDE, 480) for its original. */
export const REPLAY_ORIGINAL_ABOVE = 520

/**
 * Whether the replay shows a step's original instead of its thumbnail: always in the large replay (the quick view); else when
 * the picture is shown wider than REPLAY_ORIGINAL_ABOVE device pixels. `box`: the stage's size in CSS pixels (the
 * ResizeObserver's entry); `ratio`: the picture's width over its height (unknown: the box's width counts); `dpr`: the
 * window's devicePixelRatio.
 */
export function wantsOriginal(box: { w: number; h: number } | undefined, ratio: number | undefined, dpr: number, large: boolean): boolean {
  if (large) return true
  if (!box || box.w <= 0) return false
  const shown = ratio && ratio > 0 && box.h > 0 ? Math.min(box.w, box.h * ratio) : box.w
  return shown * (dpr > 0 ? dpr : 1) > REPLAY_ORIGINAL_ABOVE
}
