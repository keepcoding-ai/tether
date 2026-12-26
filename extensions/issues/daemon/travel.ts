// Which record of the issues is open, once the person said they travel: at each start the ones that exist are carried first
// (synced/migrate.ts), and its answer names the record: the new one, today's with the reason it stopped, or none, when it was cut with
// some issues already in sight of other machines. With none, every act and read is refused in words and it is tried again, a few times
// with growing waits and at the next start. Whoever asks while it runs waits, WAIT_MS at most, and then gets the same words.
//
// The secrets it finds stop it before anything leaves; the person answers each one (`answer`), and with the last answer the open record
// is closed, the carrying runs again and the record it names opens, with every ask waiting meanwhile.
//
// Closing in the middle has nothing to undo: what the carrying was doing goes on by itself or is cut, both safe, and its answer is dropped.
import { join } from 'node:path'
import type { DaemonIo, DaemonSynced, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { IssueError } from '../rules.ts'
import type { IssueEvent } from '../schema.ts'
import { KIND_WORDS, type SecretKind } from '../secret-rules.ts'
import { whenWords } from '../hold-view.ts'
import type { IssuesCtx, RecordUse } from './ops.ts'
import { keepAnswers, migrateIssues, type Counts, type Finding, type Left, type MigrateOptions, type MigrateResult, type Phase } from './synced/migrate.ts'
import { SECRET_NAME } from './synced/migrate-scan.ts'
import type { PlaceNames } from './synced/view.ts'

/** How long an ask waits for the record before it is refused in words: less than the 10 s after which a device from afar is told nothing but `timeout`. */
export const WAIT_MS = 8_000
/** The waits between tries when no record can be opened; after the last one, the next start. */
export const RETRY_MS: readonly number[] = [10_000, 60_000, 300_000, 900_000]
/** The event `migration`, at most once in this time. */
export const TELL_MS = 400
/** What the names of rooms and desks are waited for before the carrying, which writes them down. */
const NAMES_MS = 10_000

/** A record open, with all that lives on it. */
export interface OpenRecord { ctx: IssuesCtx; ready: Promise<void>; close(): Promise<void> }

export interface FindingView {
  id: string
  /** The issue it is in, or `workflow`, the shared workflow. */
  issue?: string; number?: number; workflow?: string
  /** `item`: q4, p3, or `f-…` of an attachment, whose name is `file`. `field` as the file that travels names it. */
  item?: string; field: string; file?: string
  kind: string; words: string
  /** What she already said, while others wait. */
  answer?: 'allow' | 'hide'
}
export interface LeftView { issue?: string; number?: number; name?: string; reason: Left['reason']; words: string }
export interface StopView { code: string; words: string; issue?: string; number?: number; /** When it is tried again by itself (ISO); absent: at the next start. */ next?: string }

/** The event `migration`: enough to draw how far it is; the lists are in the request's answer. */
export interface MigrationEvent {
  /** The record in use: `new` travels. `none`: neither, and the issues are refused in words. */
  record: 'today' | 'new' | 'none'
  /** The carrying is under way. */
  moving: boolean
  phase?: Phase; done?: number; total?: number
  stopped?: StopView
  /** Findings that wait for her. */
  waiting: number
}
/** The answer of `migration` and of `migration-answer`. */
export interface MigrationState extends MigrationEvent {
  /** What the setting says now. */
  on: boolean
  /** The setting changed after this start: what that means, in words. */
  note?: string
  counts?: { old: Counts; new?: Counts }
  left: LeftView[]
  findings: FindingView[]
  /** Attachments that are no text, which nobody looked in. */
  unread: number
  /** Blocks of a hundred numbers another machine already had: two issues may have the same number. */
  taken: number[]
  /** What an older tether wrote in today's record after the issues left it. */
  late?: MigrateResult['late']
}

const LEFT_WORDS: Readonly<Record<Left['reason'], string>> = {
  broken: 'não abre, e ficou como está', 'too-big': 'é grande demais para viajar, e ficou só nesta máquina', 'old-block': 'é de um bloco já trocado, e ficou no registro de hoje',
  'not-utf8': 'não é um texto que dê para levar inteiro', unknown: 'não é uma issue, e ficou na pasta de hoje', arriving: 'ainda está chegando de outra máquina; entra num próximo início',
  hidden: 'você pediu para ficar só nesta máquina',
}
const STOP_WORDS: Readonly<Record<string, string>> = {
  findings: 'há textos que parecem segredos; diga, de cada um, se ele viaja ou fica só nesta máquina', 'original-changed': 'uma issue mudou enquanto era copiada', count: 'a contagem das issues não bateu com a lista',
  differs: 'uma cópia não ficou igual ao original', bytes: 'a cópia de um anexo não ficou igual ao original', 'not-kept': 'a pasta não guardou o que foi gravado nela', 'bad-file': 'um arquivo da própria mudança não pôde ser lido',
  'no-copy': 'falta a cópia de uma issue', record: 'o registro não abriu',
}
const wordsOfKind = (kind: string): string => (kind === SECRET_NAME ? 'o nome é de arquivo de segredo' : KIND_WORDS[kind as SecretKind] ?? 'parece um segredo')
const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)
const workOf = (home: string): string => join(home, 'issues-local', 'migracao')

/** Whether the issues of this home already left today's record, all or some: from then on it is not the one to open, whatever the setting says. */
export async function carriedBefore(io: Pick<DaemonIo, 'exists' | 'tryReadText'>, home: string): Promise<boolean> {
  if (!await io.exists(workOf(home))) return false
  try {
    if (await io.exists(join(workOf(home), 'marca.json'))) return true
    const text = await io.tryReadText(join(workOf(home), 'estado.json'))
    return text !== undefined && (JSON.parse(text) as { carrying?: unknown }).carrying !== undefined
  } catch { return true }
}

export interface TravelOptions {
  api: Pick<TetherDaemon, 'io' | 'home' | 'log' | 'events'>
  synced: DaemonSynced
  /** Opens a record; called with none open. */
  open(which: 'today' | 'new', names: PlaceNames): OpenRecord
  /** The names of the rooms and the desks, once they are known. */
  names(): Promise<PlaceNames>
  /** What the setting says now. */
  on(): boolean
  /** For tests. */
  migrate?: (o: MigrateOptions) => Promise<MigrateResult>
  waitMs?: number
  retryMs?: readonly number[]
}

export interface Travel {
  use: RecordUse
  /** The changes of whichever record is open. After one opens, the issues it has are told again: a listener may have missed what changed meanwhile. */
  onChange(listener: (e: IssueEvent) => void): () => void
  /** A record opened, at the start or after a while with none. */
  onOpen(listener: () => void): () => void
  state(): MigrationState
  /** Each answer is on the disk before it counts; with the last one the carrying goes on. */
  answer(a: { allow?: readonly string[]; hide?: readonly string[] }): Promise<MigrationState>
  start(): void
  dispose(): Promise<void>
}

/** One carrying at a time in this process: the extension turned off and on again finds the one before still ending. */
let last: Promise<unknown> = Promise.resolve()

export function openTravel(o: TravelOptions): Travel {
  const { api } = o
  const log = (m: string): void => api.log(`issues: ${m}`)
  const retryMs = o.retryMs ?? RETRY_MS
  const listeners = new Set<(e: IssueEvent) => void>()
  const openers = new Set<() => void>()
  const said = new Map<string, 'allow' | 'hide'>()
  /** One answer at a time: each adds to the file of the one before. */
  let saying: Promise<unknown> = Promise.resolve()
  let record: { which: 'today' | 'new'; open: OpenRecord } | undefined
  let result: MigrateResult | undefined
  let progress: { phase: Phase; done: number; total: number } | undefined
  let failure: StopView | undefined
  let moving = false
  let disposed = false
  let tries = 0
  let retry: NodeJS.Timeout | undefined
  let telling: NodeJS.Timeout | undefined
  let toldAt = -Infinity
  /** Asks at work on the open record: it is not closed under them. */
  let working = 0
  let idle: (() => void) | undefined
  /** Whoever waits for the end of a try. */
  let settle: () => void = () => {}
  let settled: Promise<void> = Promise.resolve()

  // ---- what is said ----------------------------------------------------------------------------

  const numberOf = (issue: string | undefined): { number?: number } => { const n = issue === undefined ? 0 : record?.open.ctx.store.numberOf(issue) ?? 0; return n > 0 ? { number: n } : {} }
  const stopped = (): StopView | undefined => failure && { ...failure, ...numberOf(failure.issue) }
  const brief = (): MigrationEvent => {
    const stop = stopped()
    return { record: record?.which ?? 'none', moving, ...(moving && progress ? progress : result ? { phase: result.phase } : {}), ...(stop && !moving ? { stopped: stop } : {}), waiting: moving ? 0 : (result?.findings ?? []).filter((f) => !said.has(f.id)).length }
  }
  const findingView = (f: Finding): FindingView => {
    const { issue, item, field } = f.where
    const answer = said.get(f.id)
    return { id: f.id, ...(issue.startsWith('w_') ? { workflow: issue } : { issue, ...numberOf(issue) }), ...(item === undefined ? {} : { item }), field, ...(f.file === undefined ? {} : { file: f.file }), kind: f.kind, words: wordsOfKind(f.kind), ...(answer ? { answer } : {}) }
  }
  const state = (): MigrationState => {
    const on = o.on()
    const now = brief()
    const note = on ? undefined : now.record === 'new' ? 'As issues já foram levadas: o registro novo continua em uso, mesmo com a configuração desligada.' : now.record === 'today' && !moving ? 'Desligado: a partir do próximo início nada é levado.' : undefined
    return {
      ...now, on, ...(note ? { note } : {}), ...(result?.counts ? { counts: result.counts } : {}),
      left: (result?.left ?? []).map((l) => ({ ...l, ...numberOf(l.issue), words: LEFT_WORDS[l.reason] })), findings: moving ? [] : (result?.findings ?? []).map(findingView),
      unread: result?.unread ?? 0, taken: result?.taken ?? [], ...(result?.late ? { late: result.late } : {}),
    }
  }
  function tell(): void {
    if (disposed || telling !== undefined) return
    telling = setTimeout(() => { telling = undefined; toldAt = Date.now(); if (!disposed) api.events.emit('migration', brief(), { to: 'person' }) }, Math.max(0, toldAt + TELL_MS - Date.now()))
    telling.unref()
  }

  function refusal(): IssueError {
    if (disposed) return new IssueError('moving', 'o registro das issues foi fechado; nada foi feito. Repita quando o tether voltar')
    if (moving || !failure) return new IssueError('moving', `as issues estão sendo levadas para a pasta que viaja entre as máquinas${progress && progress.total > 0 ? ` (${progress.done} de ${progress.total} neste passo)` : ''}; nada foi feito. Na primeira vez isso pode levar alguns minutos: repita daqui a pouco`)
    return new IssueError('moving', `as issues estão sendo levadas para a pasta que viaja entre as máquinas, e isso parou no meio: ${failure.words}. Nada foi feito e nada se perdeu; o tether tenta de novo sozinho ${failure.next ? `em ${whenWords(failure.next)}` : 'no próximo início'}. Repita depois disso`)
  }

  // ---- who asks --------------------------------------------------------------------------------

  const use: RecordUse = async (run) => {
    if (moving && !disposed) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([settled, new Promise<void>((r) => { timer = setTimeout(r, o.waitMs ?? WAIT_MS); timer.unref() })])
      clearTimeout(timer)
    }
    if (disposed || moving || !record) throw refusal()
    working++
    try { return await run(record.open.ctx) } finally { if (--working === 0) idle?.() }
  }

  /** Who shows issues and was refused, or shows the record of before, reads them again. */
  async function sayOpened(open: OpenRecord): Promise<void> {
    for (const l of openers) try { l() } catch (x) { log(`quem lê as issues não ouviu que o registro abriu: ${reasonOf(x)}`) }
    // From afar only an issue's change is heard, and one is enough for the lists and the boards to be read again.
    const [summary] = (await open.ctx.store.list({ limit: 1 })).issues
    if (summary && record?.open === open) api.events.emit('issue', { id: summary.id, rev: 0, summary })
  }
  function hear(e: IssueEvent): void {
    for (const l of listeners) try { l(e) } catch (x) { log(`um ouvinte da mudança de ${e.id} falhou: ${reasonOf(x)}`) }
  }

  // ---- a try -----------------------------------------------------------------------------------

  /** The clock of the impediments goes on from the day it began, in a file of its own: the folder of today is not written any more. */
  async function keepClock(): Promise<void> {
    const to = clockPath(api.home)
    if (await api.io.exists(to)) return
    const text = await api.io.tryReadText(join(api.home, 'issues', 'clock.json'))
    if (text !== undefined) await api.io.writeTextAtomic(to, text)
  }

  async function open(which: 'today' | 'new', names: PlaceNames): Promise<void> {
    if (which === 'new') await keepClock().catch((e: unknown) => log(`o dia em que o relógio dos impedimentos começou não foi levado: ${reasonOf(e)}`))
    if (disposed) return
    const next = o.open(which, names)
    // Heard from the start; it is in use, and closed with the rest, only once it opened.
    const off = next.ctx.store.onChange(hear)
    try { await next.ready } catch (e) {
      off()
      await next.close().catch(() => undefined)
      throw e
    }
    if (disposed) { off(); await next.close(); return }
    record = { which, open: { ...next, close: () => { off(); return next.close() } } }
  }

  async function attempt(): Promise<void> {
    if (disposed || moving) return
    clearTimeout(retry)
    retry = undefined
    moving = true
    progress = undefined
    settled = new Promise((r) => { settle = r })
    tell()
    try {
      if (working > 0) await new Promise<void>((r) => { idle = r })
      idle = undefined
      const before = record
      record = undefined
      await before?.open.close().catch((e: unknown) => log(`o fim da gravação falhou: ${reasonOf(e)}`))
      const names = await o.names()
      if (disposed) return
      const answers = { allow: [...said].filter(([, a]) => a === 'allow').map(([id]) => id), hide: [...said].filter(([, a]) => a === 'hide').map(([id]) => id) }
      const mine = last.then(() => (disposed ? undefined : (o.migrate ?? migrateIssues)({
        io: api.io, synced: o.synced, home: api.home, names, answers, log: (m) => api.log(m), onProgress: (p) => { progress = p; tell() },
      })))
      last = mine.catch(() => undefined)
      const got = await mine
      if (disposed || !got) return
      result = got
      said.clear()
      const stop = got.stopped
      failure = stop && { code: stop.code, words: STOP_WORDS[stop.code] ?? `uma leitura ou gravação falhou (${stop.code})`, ...(stop.issue ? { issue: stop.issue } : {}) }
      // It answers `old` too when it could not read how far it went: with issues already carried, today's record is not the good one.
      const which = got.use === 'old' ? (stop && stop.code !== 'findings' && await carriedBefore(api.io, api.home).catch(() => true) ? 'none' : 'today') : got.use
      if (which !== 'none') await open(which, names)
    } catch (e) {
      log(`o registro não abriu: ${reasonOf(e)}`)
      failure = { code: 'record', words: `${STOP_WORDS.record!}: ${reasonOf(e)}` }
    } finally {
      moving = false
      if (!disposed) ended()
      settle()
      tell()
    }
  }

  function ended(): void {
    if (record) {
      tries = 0
      log(record.which === 'new' ? 'o registro que viaja entre as máquinas está aberto' : `segue o registro de hoje: ${failure?.words ?? 'nada foi levado'}`)
      const { open: opened } = record
      sayOpened(opened).catch((e: unknown) => log(`quem está longe não ouviu que o registro abriu: ${reasonOf(e)}`))
      return
    }
    const wait = retryMs[tries++]
    failure ??= { code: 'record', words: STOP_WORDS.record! }
    if (wait === undefined) { log(`nenhum registro abriu: ${failure.words}; a próxima tentativa é no próximo início`); return }
    failure = { ...failure, next: new Date(Date.now() + wait).toISOString() }
    log(`nenhum registro abriu: ${failure.words}; nova tentativa em ${Math.round(wait / 1000)} s`)
    retry = setTimeout(() => { void attempt() }, wait)
    retry.unref()
  }

  async function answer({ allow = [], hide = [] }: { allow?: readonly string[]; hide?: readonly string[] }): Promise<MigrationState> {
    if (moving || disposed) throw refusal()
    const waiting = new Set((result?.findings ?? []).map((f) => f.id))
    const unknown = [...allow, ...hide].filter((id) => !waiting.has(id))
    if (unknown.length > 0) throw new IssueError('bad-arg', `migration-answer: ${unknown.slice(0, 3).join(', ')} não espera resposta; peça \`migration\` de novo e responda ao que está lá. Nada foi gravado`)
    // Said both ways, it stays: that can be undone.
    try { await keepAnswers(api.io, api.home, { allow: allow.filter((id) => !hide.includes(id)), hide }) } catch (e) {
      throw new IssueError('bad-state', `migration-answer: a resposta não foi gravada (${reasonOf(e)}). Nada mudou: repita`)
    }
    if (disposed) throw refusal()
    for (const id of allow) said.set(id, 'allow')
    for (const id of hide) said.set(id, 'hide')
    if (waiting.size > 0 && said.size === waiting.size) void attempt(); else tell()
    return state()
  }

  return {
    use, state,
    onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    onOpen(listener) { openers.add(listener); return () => { openers.delete(listener) } },
    answer: (a) => { const mine = saying.then(() => answer(a)); saying = mine.catch(() => undefined); return mine },
    start() { void attempt() },
    async dispose() {
      disposed = true
      clearTimeout(retry)
      clearTimeout(telling)
      settle()
      listeners.clear()
      openers.clear()
      const open = record
      record = undefined
      await open?.open.close()
    },
  }
}

export const clockPath = (home: string): string => join(home, 'issues-local', 'clock.json')

/** `ask`, or undefined when it does not come in time. */
export async function inTime<T>(ask: Promise<T> | undefined, ms: number = NAMES_MS): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); timer.unref() })
  try { return await Promise.race([ask, late]) } catch { return undefined } finally { clearTimeout(timer) }
}
