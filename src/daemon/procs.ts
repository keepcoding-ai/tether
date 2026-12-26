// Background processes (tether proc): the model, apart from the wire. Card (the recipe), history (append-only
// events, tetherd its only writer), state derived from history + run.json + what the host lists, the secret mask
// and the Portuguese texts. tether never restarts anything by itself and never kills by name: see proc-manager.ts.
import { isAbsolute, join } from 'node:path'
import type { Executor } from '../exec/executor.ts'
import { procAdoptPath, procCardPath, procEventsPath, procLogPath, procRunPath, procsDir, procUsesPath } from '../core/paths.ts'
import type { SlotStore } from '../core/slot-store.ts'
import type { RunFile } from '../procd/protocol.ts'
import { looksSecretName, looksSecretValue } from '../core/redact-args.ts'
import { actionText, activeWait, clockTime, useText } from './proc-texts.ts'

/** Lower case only: the name is a file name, and Windows would fold `Web` and `web` into one card. */
export const PROC_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const DEFAULT_STOP_GRACE_MS = 5_000
export const SECRET_MASK = '•••'
/** How many events `proc-info` returns. */
export const INFO_EVENTS = 20

export type ProcErrorCode = 'bad-adopt' | 'unknown-proc' | 'proc-running' | 'proc-not-stopped' | 'proc-host' | 'proc-in-use' | 'proc-waiting' | 'port-busy' | 'bad-request'
  | 'too-many' | 'proc-exists'

export class ProcError extends Error {
  readonly code: ProcErrorCode
  constructor(code: ProcErrorCode, message: string) {
    super(message)
    this.name = 'ProcError'
    this.code = code
  }
}

/** Who did it, as they were at that moment (the portrait outlives the panel). */
export interface ProcAuthor {
  kind: 'agent' | 'shell' | 'app' | 'external'
  slotId?: string
  /** The panel's name at the time. */
  name?: string
  agent?: string
  sessionId?: string
  /** OS user. */
  user?: string
  /** --as */
  label?: string
}

/** What a CLI request says about its caller; tetherd turns it into a ProcAuthor. */
export interface ProcBy {
  slotId?: string
  as?: string
  user?: string
}

export interface ProcRecipe {
  command: string
  args: string[]
  cwd: string
  env?: Record<string, string>
  ports?: number[]
  description?: string
  info?: Record<string, string>
  stopGraceMs?: number
}

/** Someone who still needs the process, and for what (the card's `needs`; one per `who`). */
export interface ProcNeed {
  who: string
  what: string
  /** When it was declared. */
  at: string
}

/** The declared part of the card (the "ficha"): why it exists, who looks after it, who still needs it. Not part of the recipe. */
export interface ProcNote {
  purpose?: string
  /** The agent that looks after the process. */
  owner?: string
  needs?: ProcNeed[]
}

/** What a request says about the ficha: the fields to set ('' clears purpose/owner), needs to add or renew, needs to drop. */
export interface ProcNoteInput {
  purpose?: string
  owner?: string
  needs?: { who: string; what: string }[]
  doneNeeds?: string[]
}

/** A request to wait: `who` asks that nobody else stop, restart or forget the process, for `reason`, until `until` (absent: until lifted). */
export interface ProcWait {
  who: string
  reason: string
  until?: string
  /** When it was asked. */
  at: string
}

export interface ProcCard extends ProcNote {
  /** The wait request in force (an expired one is ignored by `activeWait`; it stays until lifted or replaced). */
  wait?: ProcWait
  v: 1
  name: string
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  ports: number[]
  stopGraceMs: number
  description?: string
  info: Record<string, string>
  registeredBy: ProcAuthor
  /**
   * Whose the recipe is, by the identity of the connection that sent it (`registeredBy` is only what the client said). Absent:
   * what `registeredBy` says. An agent's recipe always runs marked (asker.ts ENV_AGENT_PROCESS), whoever starts it.
   */
  recipeBy?: 'agent' | 'person'
  createdAt: string
  /** Registered by the remote portal ("Novo processo" from afar): counts against the live ceiling (src/daemon/afar-caps.ts). */
  fromAfar?: true
  /**
   * `proc rm` put it in the person's reserve (app/shared/resource-life.ts): out of every agent's sight (ls, info, start by
   * name), kept with its history and logs until she restores it, empties the reserve or the retention runs out.
   */
  deletedAt?: string
  deletedBy?: ProcAuthor
}

/** The recipe part of a card: what `recipe-changed` compares and records. */
export type RecipeFields = Pick<ProcCard, 'command' | 'args' | 'cwd' | 'env' | 'ports' | 'stopGraceMs' | 'description' | 'info'>

export type ProcEventKind =
  | 'registered' | 'recipe-changed' | 'started' | 'adopted' | 'start-failed' | 'stop-requested' | 'restart-requested' | 'ended' | 'forgotten' | 'restored'
  | 'use-declared' | 'use-released' | 'use-expired' | 'refused-in-use' | 'forced' | 'note-changed'
  | 'wait-set' | 'wait-cleared' | 'refused-wait' | 'forced-wait'
  /** The run's lease (app/shared/resource-lease.ts): another one asked for, with `until` and `reason`. */
  | 'lease-set'
/** `external`: an adopted process vanished (or is no longer the recorded one): its exit code is unknown. */
export type EndCause = 'requested' | 'own' | 'host' | 'external'
/** Why a use ended before its time: its author released it, or the author's panel left (exited or was forgotten). */
export type UseEndCause = 'released' | 'panel-gone'
/** The acts a declared use protects against. */
export type GuardedAction = 'stop' | 'restart' | 'forget'

/** A declared use: someone depends on the process until `until`, for `purpose`. */
export interface ProcUse {
  /** `slot:<slotId>` (a panel), `ext:<label|user>` (outside tether), `app` (the person). */
  key: string
  by: ProcAuthor
  until: string
  purpose: string
  declaredAt: string
}

/** What a use looks like outside tetherd (ProcState, events). */
export type UseView = Pick<ProcUse, 'by' | 'until' | 'purpose'>

export interface ProcEvent {
  v: 1
  ts: string
  kind: ProcEventKind
  by?: ProcAuthor
  run?: number
  reason?: string
  pid?: number
  /** ended: exit code (absent when the host went down with the process). */
  code?: number
  /** ended: the real time of the exit (run.json); `ts` is when tetherd recorded it. */
  at?: string
  /** ended: the last memory sample of the run (MB, the tree's working set), so a stopped process still tells what it used. */
  memoryMB?: number
  /** ended: why the run ended; use-released: why the use ended. */
  cause?: EndCause | UseEndCause
  message?: string
  /**
   * started: the run carries a lease (app/shared/resource-lease.ts). A run started before leases existed has no mark and no
   * lease ("sem prazo") until it is started again: nothing that already ran is stopped by surprise.
   */
  leased?: true
  /** use-declared / use-expired. */
  until?: string
  purpose?: string
  /** refused-in-use / forced. */
  action?: GuardedAction
  /** refused-in-use: the uses that refused it. */
  uses?: UseView[]
  /** forced: the uses it went over. */
  over?: UseView[]
  before?: Partial<RecipeFields>
  after?: Partial<RecipeFields>
}

export type ProcStatus = 'running' | 'stopping' | 'stopped' | 'exited' | 'host-lost' | 'failed'

export interface ProcState {
  name: string
  /** env values whose names look like secrets are masked. */
  card: ProcCard
  status: ProcStatus
  run?: number
  pid?: number
  startedAt?: string
  startedBy?: ProcAuthor
  exit?: { code?: number; at: string; cause: EndCause }
  stoppedBy?: ProcAuthor
  reason?: string
  /** Ended by itself or with the host, and nobody looked yet. */
  attention?: boolean
  /** failed: why it did not start. */
  error?: string
  /** The declared ports, probed now. */
  ports?: { port: number; listening: boolean }[]
  /** Working set of the process tree, from the last memory sample (live processes only). */
  memoryMB?: number
  /**
   * The live run's lease: when it ends, why the one in force was asked for, how many were asked. `until` absent = "sem prazo"
   * (the person's run, an adopted one, or one started before leases existed). Absent on a run that is not live.
   */
  lease?: { until?: string; reason?: string; renewals: number }
  /** A process that ended: what the run used by its last memory sample (absent when it ended before any sample). */
  lastMemoryMB?: number
  /** Uses in force. */
  uses?: UseView[]
  /** Runs outside tether and was adopted (`pid` is the adopted one; no run, no log, no exit code). */
  external?: boolean
  /**
   * A device watches this process' output from afar now (a `remote` connection attached to it, RR6 B-2): present only then,
   * like `SlotState.afar`, so the board can wear the mark. Always derived by tetherd from its connections, never set by a
   * client. No `typedAt`: a process takes no keys.
   */
  afar?: Record<string, never>
}

// ---- validation ---------------------------------------------------------------------------------

export function checkName(name: unknown): string {
  if (typeof name !== 'string' || !PROC_NAME_RE.test(name)) {
    throw new ProcError('bad-request', `nome inválido: ${JSON.stringify(name)} (use letras minúsculas, dígitos, - e _, até 64; ex.: atrium-dev-web)`)
  }
  return name
}

const isStringMap = (x: unknown): x is Record<string, string> =>
  !!x && typeof x === 'object' && !Array.isArray(x) && Object.values(x).every((v) => typeof v === 'string')

/** A recipe from the wire, checked; the optional fields get their defaults (the recipe is complete). */
export function normalizeRecipe(input: unknown): RecipeFields {
  if (!input || typeof input !== 'object') throw new ProcError('bad-request', 'receita inválida')
  const r = input as Partial<ProcRecipe>
  if (typeof r.command !== 'string' || !r.command.trim()) throw new ProcError('bad-request', 'a receita precisa de um comando')
  if (!Array.isArray(r.args) || !r.args.every((a) => typeof a === 'string')) throw new ProcError('bad-request', 'args deve ser uma lista de textos')
  if (typeof r.cwd !== 'string' || !isAbsolute(r.cwd)) throw new ProcError('bad-request', 'a receita precisa de uma pasta absoluta (cwd)')
  if (r.env !== undefined && !isStringMap(r.env)) throw new ProcError('bad-request', 'env deve ser pares nome=valor')
  if (r.info !== undefined && !isStringMap(r.info)) throw new ProcError('bad-request', 'info deve ser pares chave=valor')
  if (r.ports !== undefined && (!Array.isArray(r.ports) || !r.ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536))) {
    throw new ProcError('bad-request', 'portas devem ser números entre 1 e 65535')
  }
  if (r.stopGraceMs !== undefined && (!Number.isFinite(r.stopGraceMs) || r.stopGraceMs < 0)) throw new ProcError('bad-request', 'stopGraceMs inválido')
  const description = typeof r.description === 'string' ? r.description.replace(/\s+/g, ' ').trim() : ''
  return {
    command: r.command,
    args: [...r.args],
    cwd: r.cwd,
    env: { ...(r.env ?? {}) },
    ports: [...new Set(r.ports ?? [])],
    stopGraceMs: r.stopGraceMs ?? DEFAULT_STOP_GRACE_MS,
    ...(description ? { description } : {}),
    info: { ...(r.info ?? {}) },
  }
}

export function recipeOf(card: ProcCard): RecipeFields {
  const { command, args, cwd, env, ports, stopGraceMs, description, info } = card
  return { command, args, cwd, env, ports, stopGraceMs, ...(description !== undefined ? { description } : {}), info }
}

/** The fields that differ, before and after (env masked: the history must not keep secrets); undefined when equal. */
export function recipeDiff(before: RecipeFields, after: RecipeFields): { before: Partial<RecipeFields>; after: Partial<RecipeFields> } | undefined {
  const keys: (keyof RecipeFields)[] = ['command', 'args', 'cwd', 'env', 'ports', 'stopGraceMs', 'description', 'info']
  const b: Record<string, unknown> = {}
  const a: Record<string, unknown> = {}
  for (const k of keys) {
    if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue
    b[k] = k === 'env' ? maskEnv(before.env) : before[k]
    a[k] = k === 'env' ? maskEnv(after.env) : after[k]
  }
  return Object.keys(a).length ? { before: b as Partial<RecipeFields>, after: a as Partial<RecipeFields> } : undefined
}

export function maskEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) out[k] = looksSecretName(k) || looksSecretValue(v) ? SECRET_MASK : v
  return out
}

export function maskCard(card: ProcCard): ProcCard {
  return { ...card, env: maskEnv(card.env) }
}

// ---- derived state ------------------------------------------------------------------------------

/** What the history says about the latest run. */
export interface Replay {
  lastRun: number
  started?: ProcEvent
  ended?: ProcEvent
  /** The stop/restart request of the latest run that has no `ended` yet (or that the `ended` answered). */
  request?: ProcEvent
  /** A start-failed after the latest started. */
  failed?: ProcEvent
}

export function replay(events: ProcEvent[]): Replay {
  const r: Replay = { lastRun: 0 }
  for (const e of events) {
    if ((e.kind === 'started' || e.kind === 'adopted') && typeof e.run === 'number') {
      r.lastRun = Math.max(r.lastRun, e.run)
      r.started = e
      r.ended = undefined
      r.request = undefined
      r.failed = undefined
    } else if (e.kind === 'ended' && e.run === r.started?.run) r.ended = e
    else if ((e.kind === 'stop-requested' || e.kind === 'restart-requested') && e.run === r.started?.run) r.request = e
    else if (e.kind === 'start-failed') {
      r.failed = e
      if (typeof e.run === 'number') r.lastRun = Math.max(r.lastRun, e.run)
    }
  }
  return r
}

export function hasEnded(events: ProcEvent[], run: number): boolean {
  return events.some((e) => e.kind === 'ended' && e.run === run)
}

/** The stop/restart request pending for `run` (no `ended` after it). */
export function pendingRequest(events: ProcEvent[], run: number): ProcEvent | undefined {
  const r = replay(events)
  return r.started?.run === run && !r.ended ? r.request : undefined
}

export function deriveState(card: ProcCard, events: ProcEvent[], live: { runFile?: Pick<RunFile, 'run' | 'startedAt'> & Partial<RunFile>; stopping?: boolean; seenRun?: number; adoptedStartedAt?: string }): ProcState {
  const r = replay(events)
  const s: ProcState = { name: card.name, card: maskCard(card), status: 'stopped' }
  if (r.failed) {
    s.status = 'failed'
    s.error = r.failed.message ?? 'não subiu'
    // A launch that failed asks for attention until seen, like an end by itself (seen is per run: the failed attempt's).
    if (live.seenRun === undefined || live.seenRun !== r.failed.run) s.attention = true
    return s
  }
  if (!r.started) return s
  const run = r.started.run!
  const adopted = r.started.kind === 'adopted'
  if (!adopted) s.run = run
  if (r.started.by) s.startedBy = r.started.by
  if (!r.ended) {
    s.status = live.stopping ? 'stopping' : 'running'
    if (typeof r.started.pid === 'number') s.pid = r.started.pid
    if (adopted) {
      s.external = true
      if (live.adoptedStartedAt) s.startedAt = live.adoptedStartedAt
    } else if (live.runFile?.run === run) s.startedAt = live.runFile.startedAt
    return s
  }
  const end = r.ended
  s.exit = { ...(typeof end.code === 'number' ? { code: end.code } : {}), at: end.at ?? end.ts, cause: (end.cause as EndCause | undefined) ?? 'own' }
  if (typeof end.memoryMB === 'number') s.lastMemoryMB = end.memoryMB
  if (end.cause === 'requested') {
    s.status = 'stopped'
    if (r.request?.by) s.stoppedBy = r.request.by
    if (r.request?.reason) s.reason = r.request.reason
  } else {
    s.status = end.cause === 'host' ? 'host-lost' : 'exited'
    if (live.seenRun !== run) s.attention = true
  }
  return s
}

// ---- texts (Portuguese): in proc-texts.ts, free of node imports so the app's renderer shows the same phrases ----------

export { actionText, activeWait, authorText, clockTime, eventText, historyLine, needText, starterText, statusText, useText, waitText } from './proc-texts.ts'

// ---- uses ---------------------------------------------------------------------------------------

export const USE_DEFAULT = '15m'
export const USE_MAX_MS = 60 * 60_000
export const PURPOSE_MAX = 200
export const NEED_WHO_MAX = 64
export const NEEDS_MAX = 20
/** --wait: default and ceiling. */
export const WAIT_DEFAULT_MS = 60_000
export const WAIT_MAX_MS = 5 * 60_000

/** Whose a use is: the panel, the outside label/user, or the person in the app. */
export function useKey(by: ProcAuthor): string {
  if (by.kind === 'app') return 'app'
  if ((by.kind === 'agent' || by.kind === 'shell') && by.slotId) return `slot:${by.slotId}`
  return `ext:${by.label ?? by.user ?? 'externo'}`
}

export function useView(u: ProcUse): UseView {
  return { by: u.by, until: u.until, purpose: u.purpose }
}

/** Uses in force at `now`. */
export function liveUses(uses: ProcUse[], now = Date.now()): ProcUse[] {
  return uses.filter((u) => Date.parse(u.until) > now)
}

/** Uses in force that are not `key`'s. */
export function othersUses(uses: ProcUse[], key: string, now = Date.now()): ProcUse[] {
  return liveUses(uses, now).filter((u) => u.key !== key)
}

/**
 * The board an act refused by uses answers with (stdout of the CLI, exit 3): who uses it, until when, what for,
 * and what can be done.
 */
export function inUseBoard(name: string, action: GuardedAction, uses: UseView[], waitedMs?: number): string {
  const verb = actionText(action)
  const cmd = action === 'forget' ? 'rm' : action
  const lines = [
    waitedMs !== undefined
      ? `${name} continua em uso depois de ${Math.round(waitedMs / 1000)} s de espera; nada foi feito.`
      : `${name} está em uso; não vou ${verb} agora.`,
    ...uses.map((u) => `  - ${useText(u)}`),
    'Opções:',
    `  - esperar a liberação: tether proc ${cmd} ${name} --wait [tempo] (padrão 60s, até 5m)`,
    `  - ${verb} mesmo assim: tether proc ${cmd} ${name} --force "motivo" (o motivo chega a quem usa)`,
    '  - ou combinar com quem usa e tentar depois.',
  ]
  return lines.join('\n')
}

/** The uses file's text; a malformed entry is skipped, a malformed file is empty. */
export function parseUses(text: string): ProcUse[] {
  try {
    const list = JSON.parse(text) as ProcUse[]
    return Array.isArray(list) ? list.filter((u) => u && typeof u.key === 'string' && typeof u.until === 'string' && u.by && typeof u.purpose === 'string') : []
  } catch {
    return []
  }
}

// ---- the ficha (purpose, owner, needs) ---------------------------------------------------------

const flat = (x: unknown): string => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : '')

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max).trimEnd() + '…' : text
}

/** The name an author goes by as an owner: the label it acts as, else its panel's name; the person in the app owns nothing. */
export function ownerName(by: ProcAuthor | undefined): string | undefined {
  if (!by || by.kind === 'app') return undefined
  return by.label ?? by.name ?? by.slotId ?? by.user
}

/** A ficha request from the wire, checked. Throws `bad-request`; undefined when it says nothing. */
export function normalizeNoteInput(input: unknown): ProcNoteInput | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) throw new ProcError('bad-request', 'ficha inválida')
  const r = input as Record<string, unknown>
  const out: ProcNoteInput = {}
  if (r.purpose !== undefined) {
    if (typeof r.purpose !== 'string') throw new ProcError('bad-request', 'purpose deve ser um texto')
    out.purpose = clip(flat(r.purpose), PURPOSE_MAX)
  }
  if (r.owner !== undefined) {
    if (typeof r.owner !== 'string') throw new ProcError('bad-request', 'owner deve ser um texto')
    out.owner = clip(flat(r.owner), NEED_WHO_MAX)
  }
  if (r.needs !== undefined) {
    if (!Array.isArray(r.needs)) throw new ProcError('bad-request', 'needs deve ser uma lista de {who, what}')
    out.needs = r.needs.map((n) => {
      const who = flat((n as { who?: unknown } | null)?.who)
      const what = flat((n as { what?: unknown } | null)?.what)
      if (!who || !what) throw new ProcError('bad-request', 'cada necessidade pede quem e para quê: --need "quem:para quê"')
      return { who: clip(who, NEED_WHO_MAX), what: clip(what, PURPOSE_MAX) }
    })
  }
  if (r.doneNeeds !== undefined) {
    if (!Array.isArray(r.doneNeeds) || !r.doneNeeds.every((w) => typeof w === 'string')) throw new ProcError('bad-request', 'doneNeeds deve ser uma lista de nomes')
    out.doneNeeds = r.doneNeeds.map(flat).filter(Boolean)
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * The card's ficha after applying a request: needs of the same `who` are renewed in place, `doneNeeds` drop, '' clears
 * purpose/owner. Returns the new fields and the names of those that changed (empty: nothing changed).
 */
export function applyNote(card: ProcNote, input: ProcNoteInput, now = new Date().toISOString()): { note: ProcNote; changed: string[] } {
  const note: ProcNote = {}
  const changed: string[] = []
  const purpose = input.purpose !== undefined ? input.purpose || undefined : card.purpose
  if (purpose !== card.purpose) changed.push('purpose')
  if (purpose) note.purpose = purpose
  const owner = input.owner !== undefined ? input.owner || undefined : card.owner
  if (owner !== card.owner) changed.push('owner')
  if (owner) note.owner = owner
  let needs = [...(card.needs ?? [])]
  for (const n of input.needs ?? []) {
    const at = needs.findIndex((x) => x.who.toLowerCase() === n.who.toLowerCase())
    if (at < 0) needs.push({ who: n.who, what: n.what, at: now })
    else if (needs[at]!.what !== n.what) needs[at] = { who: needs[at]!.who, what: n.what, at: now }
  }
  const drop = new Set((input.doneNeeds ?? []).map((w) => w.toLowerCase()))
  if (drop.size) needs = needs.filter((x) => !drop.has(x.who.toLowerCase()))
  if (needs.length > NEEDS_MAX) throw new ProcError('bad-request', `necessidades demais: o máximo é ${NEEDS_MAX}; encerre as que acabaram com --done-need`)
  if (JSON.stringify(needs) !== JSON.stringify(card.needs ?? [])) changed.push('needs')
  if (needs.length) note.needs = needs
  return { note, changed }
}

// ---- the wait request ("Espere") ----------------------------------------------------------------

/** Is this author the one who asked to wait? The person (app) never is a stranger to it: she is not refused. */
export function isWaitHolder(w: Pick<ProcWait, 'who'>, author: ProcAuthor): boolean {
  if (author.kind === 'app') return true
  return [author.label, author.name, author.slotId].some((n) => n !== undefined && n.toLowerCase() === w.who.toLowerCase())
}

/** The refusal text of an act met by a wait: who asked, why, until when, and the ways out. */
export function waitRefusalText(name: string, action: GuardedAction, w: ProcWait): string {
  return `não vou ${actionText(action)} ${name}: ${w.who} pediu para esperar${w.until ? ` (até ${clockTime(w.until)})` : ''}, motivo: ${w.reason}. Fale com ${w.who}; se for inevitável, repita com --override (fica no histórico e ${w.who} é avisado)`
}

/** A wait request from the wire, checked: `reason` required, `until` a future ISO time. Throws `bad-request`. */
export function normalizeWaitInput(reason: unknown, until?: unknown, now = Date.now()): { reason: string; until?: string } {
  const text = flat(reason)
  if (!text) throw new ProcError('bad-request', 'diga o motivo: tether proc wait <nome> --reason "…" [--until <tempo>]')
  const out: { reason: string; until?: string } = { reason: clip(text, PURPOSE_MAX) }
  if (until !== undefined) {
    const t = typeof until === 'string' ? Date.parse(until) : NaN
    if (!Number.isFinite(t)) throw new ProcError('bad-request', 'until inválido')
    if (t <= now) throw new ProcError('bad-request', 'until já passou: o pedido de espera nasceria vencido')
    out.until = new Date(t).toISOString()
  }
  return out
}

/** The card with its ficha replaced (a field absent from `note` leaves the card). */
export function withNote(card: ProcCard, note: ProcNote): ProcCard {
  const { purpose: _p, owner: _o, needs: _n, ...rest } = card
  return { ...rest, ...note }
}

// ---- files --------------------------------------------------------------------------------------

export function parseCard(text: string, name: string): ProcCard | undefined {
  try {
    const c = JSON.parse(text) as ProcCard
    return c && c.v === 1 && c.name === name && typeof c.command === 'string' && Array.isArray(c.args) ? c : undefined
  } catch {
    return undefined
  }
}

/** Every event in order; a corrupt line is skipped. */
export function parseProcEvents(text: string): ProcEvent[] {
  const out: ProcEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line) as ProcEvent
      if (e && typeof e.kind === 'string' && typeof e.ts === 'string') out.push(e)
    } catch { /* a torn or hand-edited line: skipped */ }
  }
  return out
}

/** The identity of an adopted process, written when it was adopted: pid + creation time. */
export interface AdoptFile {
  v: 1
  pid: number
  startedAt: string
  adoptedAt: string
}

export function parseAdopt(text: string): AdoptFile | undefined {
  try {
    const a = JSON.parse(text) as AdoptFile
    return a && a.v === 1 && Number.isInteger(a.pid) && typeof a.startedAt === 'string' ? a : undefined
  } catch {
    return undefined
  }
}

/** run.json, written by the host (tether-procd): same validation as the host's own reader. */
export function parseRunFile(text: string): RunFile | undefined {
  try {
    const r = JSON.parse(text) as RunFile
    return r && r.v === 1 && typeof r.run === 'number' && typeof r.pid === 'number' ? r : undefined
  } catch {
    return undefined
  }
}

const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n'

/** A process' loaded files: the card, its history and its uses. */
export interface LoadedProc {
  card: ProcCard
  events: ProcEvent[]
  uses: ProcUse[]
}

/**
 * The model's files through the executor. Memory is the truth: writes are snapshots (`put`, last wins) or appends in
 * batch, and `flush(name)` is the barrier before a reply that promises the disk. Reads never run in the loop.
 */
export class ProcFiles {
  private readonly home: string
  private readonly exec: Executor
  private readonly store: SlotStore

  constructor(home: string, exec: Executor, store: SlotStore) {
    this.home = home
    this.exec = exec
    this.store = store
  }

  private text(path: string): Promise<string | undefined> {
    return this.exec.run('readText', [path]).then((t) => t, () => undefined)
  }

  /** Every card with its history and uses, one read per file, all in flight at once; ordered by name. */
  async loadAll(): Promise<LoadedProc[]> {
    let names: string[]
    try {
      names = (await this.exec.run('readdir', [procsDir(this.home)])).filter((d) => d.isFile).map((d) => d.name)
    } catch { return [] }
    const cards = names.flatMap((f) => {
      const m = /^(.+)\.json$/.exec(f)
      return m && !f.endsWith('.run.json') && PROC_NAME_RE.test(m[1]!) ? [m[1]!] : []
    })
    const loaded = await Promise.all(cards.map(async (name): Promise<LoadedProc | undefined> => {
      const [card, events, uses] = await Promise.all([this.text(procCardPath(this.home, name)), this.text(procEventsPath(this.home, name)), this.text(procUsesPath(this.home, name))])
      const c = card === undefined ? undefined : parseCard(card, name)
      return c ? { card: c, events: events === undefined ? [] : parseProcEvents(events), uses: uses === undefined ? [] : parseUses(uses) } : undefined
    }))
    return loaded.filter((x): x is LoadedProc => x !== undefined).sort((a, b) => a.card.name.localeCompare(b.card.name))
  }

  async readAdopt(name: string): Promise<AdoptFile | undefined> {
    const t = await this.text(procAdoptPath(this.home, name))
    return t === undefined ? undefined : parseAdopt(t)
  }

  async readRun(name: string): Promise<RunFile | undefined> {
    const t = await this.text(procRunPath(this.home, name))
    return t === undefined ? undefined : parseRunFile(t)
  }

  /** When the log of a run last gained a line ('empty': it never did), from the file's own data, its content unread; undefined = not known. */
  async lastLogAt(name: string, run: number): Promise<number | 'empty' | undefined> {
    const s = await this.exec.run('stat', [procLogPath(this.home, name, run)]).then((v) => v, () => undefined)
    return s === undefined ? undefined : s.size === 0 ? 'empty' : s.mtimeMs
  }

  writeCard(card: ProcCard): void { this.store.put(procCardPath(this.home, card.name), json(card)) }
  appendEvent(name: string, e: ProcEvent): void { this.store.append(procEventsPath(this.home, name), JSON.stringify(e) + '\n') }
  writeUses(name: string, uses: ProcUse[]): void {
    if (uses.length) this.store.put(procUsesPath(this.home, name), json(uses))
    else this.store.remove(procUsesPath(this.home, name))
  }
  writeAdopt(name: string, a: AdoptFile): void { this.store.put(procAdoptPath(this.home, name), json(a)) }
  removeAdopt(name: string): void { this.store.remove(procAdoptPath(this.home, name)) }

  /** Card, history, run file, uses, adoption and logs. */
  removeAll(name: string): void {
    for (const p of this.paths(name)) this.store.remove(p)
    this.store.remove(join(procsDir(this.home), name))
  }

  /** Barrier: what was handed so far for `name` is on disk (or failed). Never rejects. */
  async flush(name: string): Promise<void> {
    await Promise.all([...this.paths(name), join(procsDir(this.home), name)].map((p) => this.store.flush(p)))
  }

  private paths(name: string): string[] {
    return [procCardPath(this.home, name), procEventsPath(this.home, name), procRunPath(this.home, name), procUsesPath(this.home, name), procAdoptPath(this.home, name)]
  }
}
