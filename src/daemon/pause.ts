// Polite pause batch: the pure model (entry state machine, report folding, request text) plus the
// <home>/pause.json persistence. The agent stops itself at a safe point; nothing here forces anything.

export type PauseEntryState =
  | 'queued'
  | 'listening'
  | 'delivered'
  | 'preparing'
  | 'stopped'
  | 'stopped-silent'
  | 'removed'
  | 'resumed'
  | 'resume-skipped'

/** What an ordered agent's screen showed: it stopped, it goes on working, or the screen could not tell. */
export const PAUSE_SEEN = ['stopped', 'working', 'unread'] as const
export type PauseSeen = (typeof PAUSE_SEEN)[number]
export const isPauseSeen = (x: unknown): x is PauseSeen => (PAUSE_SEEN as readonly unknown[]).includes(x)

export type PauseBatchState = 'pausing' | 'paused' | 'resuming' | 'closed'

export interface PauseHistoryItem {
  state: PauseEntryState
  at: string
}

export interface PauseEntry {
  slotId: string
  kind: string
  sessionId?: string
  state: PauseEntryState
  /** ISO time of the last state change. */
  since: string
  history: PauseHistoryItem[]
  /** What the agent said it is doing (ack). */
  phrase?: string
  /** Resume note (done, or the fallback text of a silent stop). */
  note?: string
  /** Why a resume was skipped (resume-skipped only). */
  skipReason?: string
  /** ISO time when this entry's deadline runs out. */
  deadlineAt?: string
  /** The one extension granted; present means it was already used. */
  more?: { minutes: number; reason?: string; at: string; answer?: 'accepted' | 'denied' }
  /** ISO time the daemon interrupted the agent at the deadline. */
  interruptedAt?: string
  /** At the deadline the person was typing in the slot, so the daemon did not interrupt. */
  withUser?: boolean
  /** Background agents still alive (last report). */
  background?: number
  /** Once stopped, hibernate the slot. */
  release?: boolean
  /** ISO time the daemon hibernated the slot for `release` (the entry stays stopped and keeps the note). */
  releasedAt?: string
  /** Times the daemon interrupted the stopped agent again because it went back to work on its own. */
  rewoken?: number
  /** What the daemon saw on the screen after its last order to stop. Absent: not looked at yet, or never ordered. */
  seen?: PauseSeen
  /** ISO time the resume started waking the asleep slot; gone once the entry is resumed or resume-skipped. */
  wakingAt?: string
}

export interface PauseBatch {
  v: 1
  id: string
  createdAt: string
  state: PauseBatchState
  entries: PauseEntry[]
  scope?: 'all' | 'list'
  /** The deadline asked for, in ms. */
  deadlineMs?: number
}

export interface PauseReportLine {
  ts: string
  batchId?: string
  kind: 'delivered' | 'ack' | 'done' | 'stop' | 'more'
  text?: string
  /** `more` only: minutes asked for. */
  minutes?: number
  /** `stop` only: background agents still alive. */
  background?: number
}

/** After this long in delivered/preparing the label turns into "still finishing". */
export const STILL_FINISHING_MS = 5 * 60 * 1000

export const DEFAULT_DEADLINE_MS = 5 * 60 * 1000
export const MORE_MAX_MS = 10 * 60 * 1000
/** A `more` without a valid positive request gets this much. */
const MORE_DEFAULT_MS = 5 * 60 * 1000
const DEADLINE_MAX_MS = 60 * 60 * 1000
export const ALLOWED_DEADLINE_MINUTES: readonly number[] = [2, 5, 10, 15]

/** A valid positive ms number stays (capped at 60 min); anything else becomes the default deadline. */
export function normalizeDeadlineMs(input: unknown): number {
  if (typeof input !== 'number' || !Number.isFinite(input) || input <= 0) return DEFAULT_DEADLINE_MS
  return Math.min(input, DEADLINE_MAX_MS)
}

function toMs(now: number | string | Date): number {
  return now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : now
}

const ALLOWED: Record<PauseEntryState, readonly PauseEntryState[]> = {
  queued: ['listening', 'removed'],
  listening: ['delivered', 'preparing', 'stopped', 'stopped-silent', 'removed'],
  delivered: ['preparing', 'stopped', 'stopped-silent', 'removed'],
  preparing: ['stopped', 'stopped-silent', 'removed'],
  stopped: ['resumed', 'resume-skipped', 'removed'],
  // A late `done` upgrades a silent stop to a stop with a note.
  'stopped-silent': ['stopped', 'resumed', 'resume-skipped', 'removed'],
  removed: [],
  resumed: [],
  'resume-skipped': [],
}

export function canTransition(from: PauseEntryState, to: PauseEntryState): boolean {
  return ALLOWED[from].includes(to)
}

export class PauseTransitionError extends Error {
  constructor(from: PauseEntryState, to: PauseEntryState) {
    super(`invalid pause transition ${from} -> ${to}`)
  }
}

/** Returns a new entry in state `to` (history appended); throws PauseTransitionError when the move is not allowed. */
export function transition(
  entry: PauseEntry,
  to: PauseEntryState,
  now: string,
  patch: { phrase?: string; note?: string; skipReason?: string } = {},
): PauseEntry {
  if (!canTransition(entry.state, to)) throw new PauseTransitionError(entry.state, to)
  const next: PauseEntry = { ...entry, state: to, since: now, history: [...entry.history, { state: to, at: now }] }
  if (patch.phrase !== undefined) next.phrase = patch.phrase
  if (patch.note !== undefined) next.note = patch.note
  if (patch.skipReason !== undefined) next.skipReason = patch.skipReason
  if (to === 'resumed' || to === 'resume-skipped') delete next.wakingAt
  return next
}

export interface NewEntryOptions {
  deadlineAt?: string
  release?: boolean
  /** The agent is already idle: the entry is born stopped (queued -> stopped at the same instant, no note). */
  idle?: boolean
}

export function newEntry(slotId: string, kind: string, now: string, sessionId?: string, opts: NewEntryOptions = {}): PauseEntry {
  const entry: PauseEntry = { slotId, kind, state: 'queued', since: now, history: [{ state: 'queued', at: now }] }
  if (sessionId !== undefined) entry.sessionId = sessionId
  if (opts.deadlineAt !== undefined) entry.deadlineAt = opts.deadlineAt
  if (opts.release !== undefined) entry.release = opts.release
  if (opts.idle) {
    // Built here rather than through transition(): queued -> stopped stays out of ALLOWED, so only birth can do it.
    entry.state = 'stopped'
    entry.history.push({ state: 'stopped', at: now })
  }
  return entry
}

export function isLive(entry: PauseEntry): boolean {
  return entry.state === 'listening' || entry.state === 'delivered' || entry.state === 'preparing'
}

/** Ms granted by the extension, or 0. */
export function grantedMore(entry: PauseEntry): number {
  return entry.more ? entry.more.minutes * 60_000 : 0
}

/** Ms until the deadline (negative once past); undefined without a deadline. */
export function remainingMs(entry: PauseEntry, now: number | string | Date): number | undefined {
  return entry.deadlineAt === undefined ? undefined : Date.parse(entry.deadlineAt) - toMs(now)
}

/**
 * Live entries whose deadline has run out (at or before `now`). Entries marked `withUser` are included: the daemon
 * tries again on the next tick. Entries without a deadline never fall due.
 */
export function dueEntries(batch: PauseBatch, now: number | string | Date): PauseEntry[] {
  const t = toMs(now)
  return batch.entries.filter((e) => isLive(e) && e.deadlineAt !== undefined && Date.parse(e.deadlineAt) <= t)
}

/** Live -> stopped-silent at the deadline, keeping the last words as the note. Non-live entries come back unchanged. */
export function markInterrupted(entry: PauseEntry, now: string, note?: string): PauseEntry {
  if (!isLive(entry)) return entry
  const next = transition(entry, 'stopped-silent', now, note === undefined ? {} : { note })
  next.interruptedAt = now
  delete next.withUser
  return next
}

/**
 * The person's answer to the extension the agent asked for. Accepting only records it (the extension already counts);
 * denying records it and, on a live entry, moves the deadline to `now`, so the next tick interrupts it as at any deadline.
 * An entry without `more` comes back unchanged.
 */
export function answerMore(entry: PauseEntry, accept: boolean, now: string): PauseEntry {
  if (!entry.more) return entry
  const next: PauseEntry = { ...entry, more: { ...entry.more, answer: accept ? 'accepted' : 'denied' } }
  if (!accept && isLive(entry)) next.deadlineAt = now
  return next
}

/** Brings a live entry's deadline forward to `deadlineAt`, never back; an entry not live, or due sooner, comes back unchanged. */
export function hasten(entry: PauseEntry, deadlineAt: string): PauseEntry {
  if (!isLive(entry) || (entry.deadlineAt !== undefined && Date.parse(entry.deadlineAt) <= Date.parse(deadlineAt))) return entry
  return { ...entry, deadlineAt }
}

/** Sets or clears the "person is typing" mark without changing the state. */
export function markWithUser(entry: PauseEntry, on: boolean): PauseEntry {
  const next = { ...entry }
  if (on) next.withUser = true
  else delete next.withUser
  return next
}

/** Records what was seen after an order; undefined forgets it (a new order). The same entry when nothing changes. */
export function withSeen(entry: PauseEntry, seen: PauseSeen | undefined): PauseEntry {
  if (entry.seen === seen) return entry
  const next = { ...entry }
  if (seen === undefined) delete next.seen
  else next.seen = seen
  return next
}

/** The deadline an entry carries, as the request text shows it: the ISO time and the minutes counted from its birth. */
export interface RequestDeadline {
  at: string
  minutes: number
}

/** The entry's deadline for the request text; undefined without one. */
export function requestDeadlineOf(entry: PauseEntry): RequestDeadline | undefined {
  if (entry.deadlineAt === undefined) return undefined
  const born = Date.parse(entry.history[0]?.at ?? entry.since)
  return { at: entry.deadlineAt, minutes: Math.max(1, Math.round((Date.parse(entry.deadlineAt) - born) / 60_000)) }
}

/** HH:MM in the machine's local time (the agent runs on the same machine as tetherd). */
export function clockOf(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The daemon extension that answers for the pause on the agent door (extensions/pause), and its notice request. */
export const PAUSE_EXT = 'pause'
export const PAUSE_NOTICE_REQUEST = 'notice'

/**
 * The request of the `for-agents` extension that reads an ordered agent's screen (`{ slotId, from? }` ->
 * `{ seen: PauseSeen }`; `from`: the ring's offset where a full paint was asked).
 * Answered to tetherd itself only (extensions/for-agents/daemon/pause-look.ts).
 */
export const PAUSE_LOOK_REQUEST = 'pause-look'

/** The MCP tool names of the pause verbs (extensions/pause: namespace `pause`, the door joins it to the name with `_`). */
export const PAUSE_TOOLS = { ack: 'pause_ack', done: 'pause_done', more: 'pause_more' } as const

/**
 * The text injected into the agent's context (the hook's request file and the door's notice). `cliCommand` is the CLI
 * invocation, e.g. `node "<repo>/bin/tether.mjs"`, the fallback for an agent without the door's tools. Without `deadline`
 * the text names no time and no interruption.
 */
export function buildRequestText(cliCommand: string, deadline?: RequestDeadline): string {
  const head = deadline
    ? `[tether] Uma pausa temporária foi pedida. Você tem ${deadline.minutes} ${deadline.minutes === 1 ? 'minuto' : 'minutos'}, até ${clockOf(deadline.at)}, para parar num ponto seguro.`
    : '[tether] Uma pausa temporária foi pedida. Você decide o ponto seguro para parar.'
  const lines = [
    head,
    '',
    `1. Responda agora com ${PAUSE_TOOLS.ack}, dizendo o que está fazendo e onde vai parar (sem a ferramenta: ${cliCommand} pause ack "<o que está fazendo e onde vai parar>").`,
    '2. Feche a casa, sem começar tarefa nova: não lance agente novo, e deixe os agentes de fundo terminarem ou encerre-os.',
    `3. Ao parar, mande ${PAUSE_TOOLS.done} com a nota de retomada, onde parou e qual é o próximo passo, e encerre o turno (sem a ferramenta: ${cliCommand} pause done "<nota de retomada: onde parou e qual é o próximo passo>").`,
    `4. Se o prazo não der, peça mais tempo UMA vez com ${PAUSE_TOOLS.more}, até 10 minutos, dizendo o motivo (sem a ferramenta: ${cliCommand} pause more <minutos> "<motivo>").`,
    '',
  ]
  if (deadline) lines.push('No fim do prazo, quem não parou é interrompido, e a última fala vira a nota de retomada.')
  lines.push('A pessoa retoma você depois com essa nota. Se você já recebeu este pedido, ignore esta repetição e não responda de novo.')
  return lines.join('\n')
}

// ---- report lines -------------------------------------------------------------------------------------------------

function parseLine(raw: unknown): PauseReportLine | undefined {
  let x: unknown = raw
  if (typeof raw === 'string') {
    try { x = JSON.parse(raw) } catch { return undefined }
  }
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return undefined
  const o = x as Record<string, unknown>
  if (typeof o.ts !== 'string' || Number.isNaN(Date.parse(o.ts))) return undefined
  if (o.kind !== 'delivered' && o.kind !== 'ack' && o.kind !== 'done' && o.kind !== 'stop' && o.kind !== 'more') return undefined
  if (o.batchId !== undefined && typeof o.batchId !== 'string') return undefined
  if (o.text !== undefined && typeof o.text !== 'string') return undefined
  if (o.minutes !== undefined && typeof o.minutes !== 'number') return undefined
  if (o.background !== undefined && typeof o.background !== 'number') return undefined
  const line: PauseReportLine = { ts: o.ts, kind: o.kind }
  if (o.batchId !== undefined) line.batchId = o.batchId
  if (o.text !== undefined) line.text = o.text
  if (o.kind === 'more' && o.minutes !== undefined) line.minutes = o.minutes
  if (o.kind === 'stop' && o.background !== undefined) {
    line.background = Number.isFinite(o.background) && o.background > 0 ? Math.floor(o.background) : 0
  }
  return line
}

function applyMore(entry: PauseEntry, line: PauseReportLine): PauseEntry {
  if (!isLive(entry) || entry.more) return entry
  const m = line.minutes
  const asked = m !== undefined && Number.isFinite(m) && m > 0 ? m * 60_000 : MORE_DEFAULT_MS
  const granted = Math.min(asked, MORE_MAX_MS)
  const base = entry.deadlineAt !== undefined ? Date.parse(entry.deadlineAt) : Date.parse(line.ts)
  let e = entry
  if (e.state === 'listening') e = transition(e, 'delivered', line.ts)
  // The reason becomes the phrase only when the agent has not said what it is doing yet.
  const phrase = e.phrase === undefined && line.text !== undefined ? { phrase: line.text } : {}
  if (e.state === 'delivered') e = transition(e, 'preparing', line.ts, phrase)
  else e = { ...e, ...phrase }
  const more: NonNullable<PauseEntry['more']> = { minutes: granted / 60_000, at: line.ts }
  if (line.text !== undefined) more.reason = line.text
  return { ...e, deadlineAt: new Date(base + granted).toISOString(), more }
}

/**
 * Folds one report line (raw jsonl string or parsed object) into the entry. Returns the entry unchanged when the
 * line is corrupt, belongs to another batch, predates the entry, or does not apply to its current state.
 */
export function applyReportLine(entry: PauseEntry, raw: unknown, batchId?: string): PauseEntry {
  const line = parseLine(raw)
  if (!line) return entry
  if (line.batchId !== undefined && batchId !== undefined && line.batchId !== batchId) return entry
  const born = Date.parse(entry.history[0]?.at ?? entry.since)
  if (Date.parse(line.ts) < born) return entry
  const state = entry.state
  const live = isLive(entry)
  const note = line.text === undefined ? {} : { note: line.text }
  switch (line.kind) {
    case 'delivered':
      return state === 'listening' ? transition(entry, 'delivered', line.ts) : entry
    case 'ack': {
      let e = entry
      if (state === 'listening') e = transition(e, 'delivered', line.ts)
      else if (state !== 'delivered') return entry
      return transition(e, 'preparing', line.ts, line.text === undefined ? {} : { phrase: line.text })
    }
    case 'done': {
      if (!live && state !== 'stopped-silent') return entry
      const next = transition(entry, 'stopped', line.ts, note)
      delete next.withUser
      return next
    }
    case 'stop': {
      if (!live) return entry
      // A turn ended but background agents are still running: the agent is not stopped yet.
      if (line.background !== undefined && line.background > 0) return { ...entry, background: line.background }
      const next = transition(entry, 'stopped-silent', line.ts, note)
      if (next.background !== undefined) next.background = 0
      return next
    }
    case 'more':
      return applyMore(entry, line)
  }
}

/** The text typed into a slot to resume it; the note is flattened to one line and cut (a newline would submit early). */
export function buildResumeText(note?: string): string {
  const flat = (note ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replaceAll('"', "'").trim()
  if (!flat) return '[tether] Retomando a pausa. Continue de onde parou.'
  const cut = flat.length > 500 ? flat.slice(0, 500).trimEnd() + '…' : flat
  return `[tether] Retomando a pausa. Sua nota: "${cut}". Continue de onde parou.`
}

/** Plain-language status for the UI. Derived, never stored. `now` is epoch ms, an ISO string or a Date. */
export function derivedLabel(entry: PauseEntry, now: number | string | Date): string {
  const t = toMs(now)
  if (entry.state === 'stopped-silent' && entry.interruptedAt !== undefined) return 'Interrompido no prazo'
  if (isLive(entry)) {
    if (entry.withUser) return 'Com você'
    if (entry.background !== undefined && entry.background > 0) return 'Fechando agentes de fundo'
    if (entry.more) return 'Pediu mais tempo'
  }
  switch (entry.state) {
    case 'queued': return 'Na fila'
    case 'listening': return 'Pedido enviado'
    case 'delivered':
    case 'preparing':
      if (t - Date.parse(entry.since) >= STILL_FINISHING_MS) return 'Ainda finalizando'
      return entry.state === 'delivered' ? 'Pedido recebido' : 'Preparando para parar'
    case 'stopped': return 'Parou'
    case 'stopped-silent': return 'Parou sem nota'
    case 'removed': return 'Fora do lote'
    case 'resumed': return 'Retomado'
    case 'resume-skipped': return 'Não retomado'
  }
}

// ---- persistence --------------------------------------------------------------------------------------------------

/** The text of <home>/pause.json parsed; undefined when it is not a batch. The read itself goes through the executor (server.ts). */
export function parsePauseFile(text: string): PauseBatch | undefined {
  try {
    const x: unknown = JSON.parse(text)
    if (typeof x !== 'object' || x === null) return undefined
    const b = x as PauseBatch
    if (b.v !== 1 || typeof b.id !== 'string' || typeof b.createdAt !== 'string' || typeof b.state !== 'string') return undefined
    if (!Array.isArray(b.entries)) return undefined
    for (const e of b.entries) if (e?.seen !== undefined && !isPauseSeen(e.seen)) delete e.seen
    return b
  } catch {
    return undefined
  }
}
