// The one registry of functions: what an agent can find, read and run, from three sources.
//   core    declared in tetherd, in zod (`declare`)
//   verbs   the VerbRegistry of the agent door: each verb with the `mcp` exit is the function `<ns>.<name>`, read from there
//           whenever the verbs change, never declared again. A verb offered to beings with no exit at all (`exits: []`) is a
//           function too, and only that: no pane is offered it, neither as a tool nor on the command line
//   app     what a side of the app (its main process, its window) offered over the pipe, for as long as its connection lives
// An id has one owner: tetherd's own first, then the side of the app that offered it first; the rest of an offer stands.
//
// The functions of a side that left stay findable: running one answers `no-app` with what has to be open. A call to the app
// goes only to the connection that offered the function and lasts as long as the function does: what ends it is the answer, or
// that connection closing (a window that goes is answered for by the app). One that lasts is told in the log (../slow-wait.ts).
//
// What a being reaches is decided here and nowhere else, by asking door/reach.ts and never by a rule of its own: what exists for
// it (`exists`: in the search, in `describe` and in `run` alike) and what it may act on (`refusalFor`). A being of total reach
// (the kind `person`) has the person's power: nothing it asks is refused for its reach, and an id that does not exist is
// answered by the act itself.
//
// A call to the app is also the proof of who acts: the app hands its name back with the requests the act makes, and `authorOf`
// answers who called. That lasts until the command settles, which may be long after the caller had its answer: a command that
// opened a box, or was run with no input and did not end at once, answers `pending`. The app says when it settled, with a last
// result. A call that settled, or one of another connection, has no author; a connection that closes takes its calls along.
//
// A function with a `houseEffect` leaves a trace in tetherd's log: who ran it, with what, and how it ended. Of a verb, only a
// being's run does, in one line that says the target and nothing else of the input.
// Of any other function, only a being's run leaves a line: who, the id and how it ended, with nothing it was given or answered;
// an id that names no function is not repeated.
//
// Cost: each function is indexed for the search once, when it is declared or offered; the merged catalog is rebuilt on the
// first use after a change. A closing connection touches only its own calls.
import { randomBytes } from 'node:crypto'
import type { z } from 'zod'
import { isFunctionId, otherDesk, type AppFunctionHost, type FunctionCall, type FunctionInfo, type FunctionOutcome, type FunctionRefused, type FunctionScope, type JsonSchema } from '../../../app/shared/functions.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { jsonSchemaOf } from '../../core/json-schema.ts'
import { DoorError, type DoorReplyBody, type DoorRequestContext, type DoorRequestHandler } from '../door/port.ts'
import { Reach } from '../door/reach.ts'
import { offeredTo, type RegisteredVerb, type VerbRegistry } from '../door/verbs.ts'
import type { ActAuthor, VerbCaller, VerbContribution } from '../door/types.ts'
import type { ProcBy } from '../procs.ts'
import { tellSlow, type WaitClock } from '../slow-wait.ts'
import { invalidInputText, unknownShape, validateInput } from './validate.ts'

const LINE_MAX = 160
const LOG_INPUT_MAX = 400
/** How much of each target the line of a verb shows, and of how many. */
const LOG_TARGET_MAX = 80
const LOG_TARGETS = 5
/** Ends the line a search shows of a function with a `houseEffect`. */
export const HOUSE_MARK = ' [affects the whole house]'
/** What a being must reach for the functions of scope `house` to exist for it. */
const HOUSE = { kind: 'house', id: 'house' }
/** What a being reaches when it has all the power the person has; what the functions of scope `person` ask for. */
const PERSON = { kind: 'person', id: 'person' }
const HOSTS: readonly AppFunctionHost[] = ['main', 'window']

/** Who runs a function. It is always an agent: what it starts in the background is never the person's. */
export interface FunctionCaller {
  /** As whom the contributed verbs run; `being` in it says whose reach the call has. */
  verb: VerbCaller
  /** As whom the acts on processes are signed. */
  by: ProcBy
}

export const unknownFunction = (id: string): Extract<FunctionOutcome, { ok: false }> => (
  { ok: false, code: 'unknown-function', message: `There is no function ${JSON.stringify(id.slice(0, 100))}. Use find to search by what you want to do.` })

/** A refusal or failure of a function with a code of its own. */
export class FunctionError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'FunctionError'
    this.code = code
  }
}

/** A function of tetherd's own. */
export interface CoreFunction {
  info: FunctionInfo
  /** Gets the input already validated. What it throws is the error, with its `code` when it has one. */
  run(caller: FunctionCaller, input: Record<string, unknown>): unknown
}

/** Declares a function in zod; the schemas an agent reads are derived from it. */
export function defineFunction<A extends z.AnyZodObject>(def: {
  id: string; title: string; description: string; scope: FunctionScope; targets?: FunctionInfo['targets']; secret?: true; houseEffect?: string; input: A; output: z.ZodTypeAny
  run(caller: FunctionCaller, args: z.infer<A>): unknown
}): CoreFunction {
  const { id, title, description, scope, targets, secret, houseEffect } = def
  return {
    info: { id, title, description, input: jsonSchemaOf(def.input), output: jsonSchemaOf(def.output), host: 'daemon', scope, ...(targets ? { targets } : {}), ...(secret ? { secret } : {}), ...(houseEffect ? { houseEffect } : {}) },
    run: (caller, input) => {
      const read = def.input.safeParse(input)
      // zod's own messages may quote the value: only the field is named.
      if (!read.success) throw new FunctionError('invalid-input', `Nothing was run: ${id} did not accept ${read.error.issues.map((i) => i.path.join('.') || 'the input').join(', ')}. Call describe to see the schema.`)
      return def.run(caller, read.data)
    },
  }
}

/** The output of a verb that declares no schema: its text, and its data unless the text says it all. */
const VERB_OUTPUT: JsonSchema = { type: 'object', properties: { text: { type: 'string' }, data: { type: 'object' } }, required: ['text'] }

interface Indexed {
  info: FunctionInfo
  /** What a search shows. */
  line: string
  /** Normalized for the search: id and title, and the description. */
  head: string
  body: string
}
type Entry = Indexed & ({ from: 'core'; fn: CoreFunction } | { from: 'verb'; verb: RegisteredVerb } | { from: 'app'; host: AppFunctionHost })

/** One side's last offer. `conn` is absent while that side is away: it said so, or its connection closed. */
interface Offer { list: readonly Indexed[]; ids: ReadonlySet<string>; conn?: Conn }
/** `answer`: what the caller hears; only the first counts. */
interface CallUnderWay { answer(r: FunctionOutcome): void; author: ActAuthor }
/** A connection of the app that offered something, with the calls whose command did not settle, answered or not. */
interface Conn { id: number; send(call: FunctionCall): void; calls: Map<string, CallUnderWay> }

export interface FoundFunction { id: string; title: string; line: string }

/** Lowercase, with no accents: how both the words asked and the functions are compared. */
const normalize = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

function indexed(info: FunctionInfo): Indexed {
  const text = info.description.replace(/\s+/g, ' ').trim()
  const first = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text
  return {
    info,
    line: (first.length <= LINE_MAX ? first : `${first.slice(0, LINE_MAX - 1).trimEnd()}…`) + (info.houseEffect ? HOUSE_MARK : ''),
    head: ` ${normalize(`${info.id.replace(/[.-]/g, ' ')} ${info.id} ${info.title}`)}`,
    body: normalize(text),
  }
}

/** How well every word matches; undefined when one is nowhere. Each word found only in the description weighs over any gain in the head. */
function scoreOf(e: Indexed, words: readonly string[]): number | undefined {
  let score = 0
  for (const w of words) {
    if (e.head.includes(` ${w}`)) score += 2
    else if (e.head.includes(w)) score += 1
    else if (e.body.includes(w)) score -= 1000
    else return undefined
  }
  return score
}

export interface FunctionRegistryOptions {
  verbs: VerbRegistry
  log(msg: string): void
  /** What each being reaches. Default: one that reaches nothing. */
  reach?: Reach
  /** The desk the commands act on, the one in front of the person; undefined when it is not known. */
  inFront?(): string | undefined
  /** The window of the app on this connection closed, or its page is going away; the connection stands. */
  windowGone?(conn: number): void
  /** What the log of a call that lasts goes by (tests). */
  clock?: WaitClock
}

export class FunctionRegistry {
  private readonly opts: FunctionRegistryOptions
  private readonly reach: Reach
  private readonly core = new Map<string, Indexed & { fn: CoreFunction }>()
  private readonly offers = new Map<AppFunctionHost, Offer>()
  private readonly conns = new Map<number, Conn>()
  /** The merged functions, ordered by id; undefined after a change. */
  private merged: ReadonlyMap<string, Entry> | undefined
  /** Begins the names of this tetherd's calls, so that none is ever taken for a call of another tetherd. */
  private readonly callPrefix = `f${randomBytes(4).toString('hex')}-`
  private callSeq = 0

  constructor(opts: FunctionRegistryOptions) {
    this.opts = opts
    this.reach = opts.reach ?? new Reach()
    opts.verbs.onDidChange(() => { this.merged = undefined })
  }

  /** Functions of tetherd's own. An id already declared, or a schema the validator does not know, is a bug: it throws. */
  declare(functions: readonly CoreFunction[]): IDisposable {
    for (const { info } of functions) {
      const bad = !isFunctionId(info.id) ? 'id' : this.core.has(info.id) ? 'already declared' : unknownShape(info.input) ?? badTargets(info.targets, info.input)
      if (bad) throw new Error(`function ${info.id}: ${bad}`)
    }
    for (const fn of functions) this.core.set(fn.info.id, { ...indexed(fn.info), fn })
    this.merged = undefined
    return toDisposable(() => { for (const fn of functions) this.core.delete(fn.info.id); this.merged = undefined })
  }

  /** Of tetherd itself; what a caller is shown goes by `search` and `describe`. */
  get(id: string): FunctionInfo | undefined { return this.catalog().get(id)?.info }
  list(): FunctionInfo[] { return [...this.catalog().values()].map((e) => e.info) }

  /**
   * The functions there are for `caller` in which every word of `text` is found, best first: words in the id or title before words only in the
   * description. No word: all of them, by id. `after`: the id the previous page ended with; undefined when it is not there any more.
   */
  search(caller: FunctionCaller, text: string, limit: number, after?: string): { found: FoundFunction[]; total: number; next?: string } | undefined {
    const words = normalize(text).split(/\s+/).filter(Boolean)
    const hits: { e: Entry; score: number }[] = []
    for (const e of this.catalog().values()) {
      const score = this.exists(e, caller) ? scoreOf(e, words) : undefined
      if (score !== undefined) hits.push({ e, score })
    }
    hits.sort((a, b) => b.score - a.score) // stable: equal ones stay by id
    const from = after === undefined ? 0 : hits.findIndex((h) => h.e.info.id === after) + 1
    if (after !== undefined && from === 0) return undefined
    const page = hits.slice(from, from + limit)
    return {
      found: page.map(({ e }) => ({ id: e.info.id, title: e.info.title, line: e.line })),
      total: hits.length,
      ...(from + limit < hits.length ? { next: page.at(-1)!.e.info.id } : {}),
    }
  }

  /** One function whole, when there is one for `caller`. */
  describe(caller: FunctionCaller, id: string): FunctionInfo | undefined {
    const e = this.catalog().get(id)
    return e && this.exists(e, caller) ? e.info : undefined
  }

  /** Validates and runs. Never rejects. */
  async run(caller: FunctionCaller, id: string, input: unknown = {}): Promise<FunctionOutcome> {
    const e = this.catalog().get(id)
    const being = caller.verb.being !== undefined
    const say = (what: string): void => this.opts.log(`functions: ${callerText(caller)}: ${what}`)
    if (!e) {
      if (being) say('an unknown function was asked')
      return unknownFunction(id)
    }
    const house = e.info.houseEffect !== undefined
    const trace = house && (being || e.from !== 'verb') ? (what: string): void => say(`${id} ${what}`) : undefined
    // The one line of a being's run of a function without `houseEffect`: the id and the code, nothing else.
    const ended = being && !house ? (r: FunctionOutcome): void => say(`${id} ${endedText(r)}`) : undefined
    if (!this.exists(e, caller)) {
      trace?.('refused, out of reach')
      const unknown = unknownFunction(id)
      ended?.(unknown)
      return unknown
    }
    const fields = validateInput(e.info.input, input, { secret: e.info.secret === true })
    if (fields.length > 0) {
      trace?.(e.from === 'verb' ? 'refused, invalid input' : `refused, invalid input ${inputText(e.info, input)}`)
      const invalid: FunctionOutcome = { ok: false, code: 'invalid-input', message: invalidInputText(id, fields), fields }
      ended?.(invalid)
      return invalid
    }
    const args = input as Record<string, unknown>
    const { refusal, desk } = this.refusalFor(e, caller, args)
    if (refusal) {
      trace?.(`refused, out of reach ${inputText(e.info, args)}`)
      ended?.(refusal)
      return refusal
    }
    if (e.from !== 'verb') trace?.(`runs with ${inputText(e.info, args)}`)
    const r = await this.execute(e, caller, args, desk)
    trace?.(`${e.from === 'verb' ? targetText(e.verb.verb, args) : ''}${endedText(r)}`)
    ended?.(r)
    return r
  }

  // ---- the reach of a being ---------------------------------------------------------------------

  /** Whether there is this function for the caller. One there is not answers as an invented id does. */
  private exists(e: Entry, { verb }: FunctionCaller): boolean {
    const being = verb.being?.id
    if (being === undefined) return true
    if (e.from === 'verb') return offeredTo(e.verb.verb, being, this.reach)
    return e.info.scope === 'desk' || this.reach.sees(being, e.info.scope === 'person' ? PERSON : HOUSE)
  }

  /**
   * Why a being may not run it with this input, or, when it acts on the desk on the screen, that desk. One of total reach is
   * never refused, and no desk is named for it: it acts on whichever is on the screen, as the person does. A verb runs in the
   * being's scope (VerbRegistry.run), which shows it only what the being reaches.
   */
  private refusalFor(e: Entry, { verb }: FunctionCaller, args: Record<string, unknown>): { refusal?: FunctionOutcome; desk?: string } {
    const being = verb.being?.id
    if (being === undefined || e.from === 'verb' || this.reach.sees(being, PERSON)) return {}
    if (e.info.scope === 'desk' && e.info.undeclaredInput && Object.keys(args).length > 0) {
      return { refusal: { ok: false, code: 'undeclared-input', message: `Nothing was run: ${e.info.id} does not declare what it accepts, so it runs only without ${Object.keys(e.info.input.properties ?? {}).join(', ')}.` } }
    }
    let given = false
    for (const [field, kind] of Object.entries(e.info.targets ?? {})) {
      const value = Object.hasOwn(args, field) ? args[field] : undefined
      for (const id of value === undefined ? [] : Array.isArray(value) ? value as unknown[] : [value]) {
        given = true
        if (typeof id === 'string' && this.reach.sees(being, { kind, id })) continue
        const named = e.info.secret ? '' : ` ${(JSON.stringify(id) ?? '').slice(0, 100)}`
        return { refusal: { ok: false, code: 'unknown-target', message: `Nothing was run: there is no ${kind}${named} (in ${field}).` } }
      }
    }
    if (e.info.scope === 'house' || given) return {}
    const desk = this.opts.inFront?.()
    return desk !== undefined && this.reach.sees(being, { kind: 'desk', id: desk }) ? { desk } : { refusal: otherDesk(e.info.id) }
  }

  private async execute(e: Entry, caller: FunctionCaller, args: Record<string, unknown>, desk: string | undefined): Promise<FunctionOutcome> {
    try {
      if (e.from === 'app') return await this.callApp(e.host, e.info, caller, args, desk)
      if (e.from === 'core') return { ok: true, output: (await e.fn.run(caller, args)) ?? null }
      return await this.runVerb(e.verb, caller, args)
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      return { ok: false, code: typeof code === 'string' && code ? code : 'failed', message: err instanceof Error ? err.message : String(err) }
    }
  }

  // ---- the app's side of the pipe --------------------------------------------------------------

  /** `functions-offer`: replaces what that side had offered. With `away` the calls under way stay: that side still answers them. */
  readonly handleOffer: DoorRequestHandler = (req, ctx): DoorReplyBody => {
    const { conn, send } = appOf(ctx)
    const host = req.host as AppFunctionHost
    if (!HOSTS.includes(host)) throw new DoorError('bad-request', 'functions-offer pede host: main ou window')
    if (!Array.isArray(req.functions)) throw new DoorError('bad-request', 'functions-offer pede a lista functions')
    if (req.away !== undefined && req.away !== true) throw new DoorError('bad-request', 'functions-offer aceita away só como true')
    const taken = new Set([...this.core.keys(), ...this.functionVerbs().map(verbId)])
    for (const [other, o] of this.offers) if (other !== host) for (const id of o.ids) taken.add(id)
    const list: Indexed[] = []
    const refused: FunctionRefused[] = []
    for (const raw of req.functions as unknown[]) {
      const read = readInfo(raw, host)
      const why = typeof read === 'string' ? read : taken.has(read.id) ? 'the id already has an owner' : undefined
      if (why !== undefined) { refused.push({ id: String((raw as { id?: unknown } | null)?.id ?? ''), why }); continue }
      const info = read as FunctionInfo
      taken.add(info.id)
      list.push(indexed(info))
    }
    const away = req.away === true
    let c = this.conns.get(conn)
    if (!c && !away) this.conns.set(conn, c = { id: conn, send: (call) => send({ t: 'function-call', ...call }), calls: new Map() })
    this.offers.set(host, { list, ids: new Set(list.map((e) => e.info.id)), ...(away || !c ? {} : { conn: c }) })
    this.merged = undefined
    if (away && host === 'window') this.opts.windowGone?.(conn)
    this.opts.log(`functions: ${host} ${away ? 'is away, with' : 'offers'} ${list.length}${refused.length > 0 ? `; left out: ${refused.slice(0, 10).map((r) => `${r.id} (${r.why})`).join(', ')}${refused.length > 10 ? ', …' : ''}` : ''}`)
    return refused.length > 0 ? { refused } : {}
  }

  /** `function-result`: only from the connection the call went to; one for a call that settled is ignored. With `pending` the caller is answered and the command goes on. */
  readonly handleResult: DoorRequestHandler = (req, ctx): DoorReplyBody => {
    const { conn } = appOf(ctx)
    if (typeof req.call !== 'string' || typeof req.ok !== 'boolean') throw new DoorError('bad-request', 'function-result pede call e ok')
    if (req.pending !== undefined && req.pending !== true) throw new DoorError('bad-request', 'function-result aceita pending só como true')
    const calls = this.conns.get(conn)?.calls
    calls?.get(req.call)?.answer(req.ok
      ? { ok: true, output: req.output ?? null }
      : { ok: false, code: typeof req.code === 'string' && req.code ? req.code : 'failed', message: typeof req.message === 'string' ? req.message : '' })
    if (req.pending !== true) calls?.delete(req.call)
    return {}
  }

  /** Who made the call named `call` of the connection `conn`, while its command did not settle; undefined otherwise. */
  authorOf(conn: number | undefined, call: unknown): ActAuthor | undefined {
    return conn === undefined || typeof call !== 'string' ? undefined : this.conns.get(conn)?.calls.get(call)?.author
  }

  connClosed(conn: number): void {
    const c = this.conns.get(conn)
    if (!c) return
    this.conns.delete(conn)
    for (const offer of this.offers.values()) if (offer.conn === c) delete offer.conn
    for (const { answer } of c.calls.values()) answer({ ok: false, code: 'app-gone', message: 'The tether app closed or restarted during the call: it may or may not have been done. Check before repeating it.' })
  }

  // ---- inside ----------------------------------------------------------------------------------

  private callApp(host: AppFunctionHost, info: FunctionInfo, caller: FunctionCaller, input: Record<string, unknown>, desk: string | undefined): Promise<FunctionOutcome> {
    const conn = this.offers.get(host)?.conn
    if (!conn) return Promise.resolve({ ok: false, code: 'no-app', message: `Nothing was run: ${info.id} runs in ${host === 'window' ? 'the window of the tether app' : 'the tether app'}, which is not open. Ask the person to open it, then try again.` })
    const call = `${this.callPrefix}${++this.callSeq}`
    return new Promise((resolve) => {
      const heard = tellSlow((text) => this.opts.log(`functions: (${caller.verb.slotId}): ${info.id} ${text}`), this.opts.clock)
      const answer = (r: FunctionOutcome): void => { heard(); resolve(r) }
      conn.calls.set(call, { answer, author: authorOf(caller) })
      conn.send({ call, id: info.id, input, ...(desk !== undefined ? { desk } : {}) })
    })
  }

  private async runVerb(entry: RegisteredVerb, caller: FunctionCaller, args: Record<string, unknown>): Promise<FunctionOutcome> {
    const r = await this.opts.verbs.run(entry, caller.verb, args)
    const data = typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data) ? r.data as Record<string, unknown> : undefined
    if (r.isError) return { ok: false, code: typeof data?.error === 'string' ? data.error : 'failed', message: r.text }
    const image = r.image ? { image: r.image } : {}
    if (entry.verb.outputSchema && data) return { ok: true, output: data, ...image }
    return { ok: true, output: { text: r.text, ...(data && !entry.verb.textComplete ? { data } : {}) }, ...image }
  }

  /** The verbs that are functions: the ones on MCP, then those offered to beings and shown on no exit. */
  private functionVerbs(): RegisteredVerb[] {
    return [...this.opts.verbs.list('mcp'), ...this.opts.verbs.list().filter(({ verb }) => verb.beings !== undefined && verb.exits?.length === 0)]
  }

  private catalog(): ReadonlyMap<string, Entry> {
    if (this.merged) return this.merged
    const all = new Map<string, Entry>()
    const add = (e: Entry): void => { if (!all.has(e.info.id)) all.set(e.info.id, e) }
    for (const e of this.core.values()) add({ ...e, from: 'core' })
    for (const verb of this.functionVerbs()) add({ ...indexed(verbInfo(verb)), from: 'verb', verb })
    for (const host of HOSTS) for (const e of this.offers.get(host)?.list ?? []) add({ ...e, from: 'app', host })
    this.merged = new Map([...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    return this.merged
  }
}

function authorOf({ verb, by }: FunctionCaller): ActAuthor {
  return { id: verb.slotId, name: verb.being?.name ?? by.as ?? verb.state.name ?? verb.slotId, ...(verb.being ? { being: true as const } : {}) }
}

/** The caller's name and id, for the log. */
function callerText({ verb, by }: FunctionCaller): string {
  const name = by.as ?? verb.state.name
  return `${name ? `${JSON.stringify(name)} ` : ''}(${verb.slotId})`
}

/** How a run ended, for the log. */
function endedText(r: FunctionOutcome): string {
  return r.ok ? 'ended ok' : `ended ${JSON.stringify(r.code)}`
}

/** The input for the log: of a secret function, only which declared fields came (an undeclared name could be the secret itself). */
function inputText(info: FunctionInfo, input: unknown): string {
  if (info.secret) {
    const known = Object.keys((info.input.properties ?? {}) as object)
    return `fields ${typeof input === 'object' && input !== null ? known.filter((k) => Object.hasOwn(input, k)).join(', ') || '(none)' : '(none)'}`
  }
  const text = JSON.stringify(input) ?? '{}'
  return text.length <= LOG_INPUT_MAX ? text : `${text.slice(0, LOG_INPUT_MAX)}…`
}

/** What a verb acted on, for the log: the arguments that name it, cut, and of one that is not a name only that it came. */
function targetText(verb: VerbContribution, args: Record<string, unknown>): string {
  const named = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? JSON.stringify(v).slice(0, LOG_TARGET_MAX) : '…')
  const said = (verb.houseTargets ?? []).filter((f) => Object.hasOwn(args, f)).map((f) => {
    const v = args[f]
    return `${f} ${Array.isArray(v) ? `${v.slice(0, LOG_TARGETS).map(named).join(', ')}${v.length > LOG_TARGETS ? ', …' : ''}` : named(v)}`
  })
  return said.length > 0 ? `on ${said.join(', ')}: ` : ''
}

const verbId = ({ verb }: RegisteredVerb): string => `${verb.ns}.${verb.name}`

function verbInfo(entry: RegisteredVerb): FunctionInfo {
  const { verb } = entry
  return { id: verbId(entry), title: verb.help, description: verb.description, input: verb.input, output: verb.outputSchema ?? VERB_OUTPUT, host: 'daemon', scope: 'house', ...(verb.houseEffect ? { houseEffect: verb.houseEffect } : {}) }
}

/** Only the app offers functions and answers for them, from a connection tetherd can call back. */
function appOf(ctx: DoorRequestContext): { conn: number; send: NonNullable<DoorRequestContext['send']> } {
  if (ctx.client !== 'app' || ctx.conn === undefined || !ctx.send) throw new DoorError('app-only', 'só o app do tether oferece funções')
  return { conn: ctx.conn, send: ctx.send }
}

/** Why `targets` is not a map from fields of the input to kinds. */
function badTargets(targets: unknown, input: JsonSchema): string | undefined {
  if (targets === undefined) return undefined
  if (typeof targets !== 'object' || targets === null || Array.isArray(targets)) return 'targets is not an object'
  const fields = (input.properties ?? {}) as object
  const bad = Object.entries(targets).find(([field, kind]) => !Object.hasOwn(fields, field) || typeof kind !== 'string' || !kind)
  return bad && `targets.${bad[0]} is not a field of the input with a kind`
}

/** An offered function with only the fields of the contract, or why it cannot be taken. */
function readInfo(raw: unknown, host: AppFunctionHost): FunctionInfo | string {
  if (typeof raw !== 'object' || raw === null) return 'not an object'
  const f = raw as Partial<Record<keyof FunctionInfo, unknown>>
  if (!isFunctionId(f.id)) return 'malformed id'
  if (typeof f.title !== 'string' || !f.title.trim()) return 'no title'
  if (typeof f.description !== 'string' || !f.description.trim()) return 'no description'
  if (f.host !== host) return `host is not ${host}`
  if (f.scope !== 'desk' && f.scope !== 'house' && f.scope !== 'person') return 'scope is not desk, house or person'
  if (f.secret !== undefined && f.secret !== true) return 'secret is not true'
  if (f.houseEffect !== undefined && (typeof f.houseEffect !== 'string' || !f.houseEffect.trim())) return 'houseEffect is not a text'
  const bad = unknownShape(f.input)
  if (bad) return `input schema not known (${bad})`
  if ((f.input as JsonSchema).type !== 'object') return 'the input is not an object'
  if (f.undeclaredInput !== undefined && f.undeclaredInput !== true) return 'undeclaredInput is not true'
  const wrong = badTargets(f.targets, f.input as JsonSchema)
  if (wrong) return wrong
  if (typeof f.output !== 'object' || f.output === null || Array.isArray(f.output)) return 'no output schema'
  return { id: f.id, title: f.title, description: f.description, input: f.input as JsonSchema, output: f.output as JsonSchema, host, scope: f.scope, ...(f.targets ? { targets: f.targets as Record<string, string> } : {}), ...(f.undeclaredInput ? { undeclaredInput: true as const } : {}), ...(f.secret ? { secret: true as const } : {}), ...(f.houseEffect !== undefined ? { houseEffect: f.houseEffect } : {}) }
}
