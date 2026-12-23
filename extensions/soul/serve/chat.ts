// The Soul chat's client in tetherd: a conversation with the power of the terminal, over `soul serve`. No screen here, and
// nothing translated: the caller gets the server's own events.
//
// A tab (SoulChat) is three things over a shared server (servers.ts):
//   - a `hands` process in the project's folder. It creates the session (the id comes in its `init` line) or reopens one (`-r`),
//     and lends that folder's files and shell to the agent;
//   - a channel connection (channel.ts), with its own channelId, that drives the session and receives its events;
//   - the numbers of the events received, to resume the feed.
//
// Rules of the server that shape this file:
//   - A session has ONE watcher, the last connection that attached, and the hands attaches when it opens the session: the chat
//     attaches after EVERY `init`, or it goes mute. With `resumeFrom`, what was said in between comes again.
//   - The hands' `init` lists its tools even when the session got no hands: it proves nothing, so nothing is concluded from it.
//   - A session nobody spoke in is not on disk and `-r` does not find it: a tab lost before its first prompt opens a new one
//     (its `sessionId` changes; `attached` says the new one).
//   - `hands` without `-w` climbs the folders to a `.workspace.json` and lends that whole folder: `-w` is always given.
//
// When the hands, the connection or the server goes away, the tab rebuilds itself: the hands again with `-r <id>`, then the
// attach. A few tries with a growing wait, then `failed`. A request in flight at that moment is rejected and never sent again
// (its outcome is unknown: a prompt could run twice). Nothing runs on a clock while a tab is idle.
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolveHandsLaunch, HANDS_CONFIG_DIR_ENV, HANDS_NO_UPDATE_ENV } from '../../../src/agents/hands.ts'
import { editedCommand } from '../../../src/agents/original-edits.ts'
import { resolveSoulLaunch } from '../../../src/agents/soul.ts'
import { canonicalDir } from '../../../src/core/paths.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { procEnv } from '../../../src/daemon/proc-launch.ts'
import { SoulChannel, type SoulEventEnvelope } from './channel.ts'
import { Children, type Child } from './child.ts'
import { messageOf, SoulChatError } from './errors.ts'
import { SoulServers, type Program, type ServeLease, type ServeSpec, type SoulServer } from './servers.ts'

export { SoulChatError, type SoulChatErrorCode } from './errors.ts'
export type { SoulEventEnvelope } from './channel.ts'
export type { ServeSpec } from './servers.ts'

/** The server's code for a `resumeFrom` older than what it keeps. */
const RESYNC_REQUIRED = 4100
/** The name the lent folder has for the agent. */
export const WORKSPACE = 'project'
/** The sessions' programs report to a terminal slot through these; a chat has none, so an inherited one must not reach them. */
const SLOT_REPORT = ['SOUL_SESSION_REPORT', 'HANDS_SESSION_EVENTS', 'HANDS_SLOT_ID', HANDS_CONFIG_DIR_ENV]

export interface SoulChatOptions extends ServeSpec {
  /** The folder lent to the agent, where its files and shell work. */
  projectDir: string
  /** The conversation to reopen; absent = a new one. */
  sessionId?: string
  model?: string
  effort?: string
  permissionMode?: string
}

/** `failed` is the end, as `closed`: open another chat with the same `sessionId` to go on. */
export type SoulChatState = 'starting' | 'ready' | 'recovering' | 'failed' | 'closed'

export interface SoulAttached {
  sessionId: string
  seq: number
  /** The server's answer as it came; its `status` holds what is pending now (a permission, a question). */
  snapshot: unknown
  /** Events may have been lost since the last one delivered: read the history again. */
  missed: boolean
  /** The model and the mode the hands said it opened the session with. */
  opening?: { model?: string; permissionMode?: string }
}

export interface SoulChatSink {
  /** Each event once, in order. */
  event(e: SoulEventEnvelope): void
  /** The chat is (again) the watcher of the session; the events after `seq` follow. */
  attached(a: SoulAttached): void
  state(state: SoulChatState, reason?: string): void
}

export type PermissionDecision = { behavior: 'allow' } | { behavior: 'deny'; message?: string }
export interface PromptReceipt { accepted: string; interactionId?: string; queueDepth?: number }
/** A page of a list of the server; `nextCursor` null = no more. */
export interface SoulListPage { items: unknown[]; nextCursor: string | null }

export interface SoulChatTimings {
  /** `soul serve` until its address. */
  serveStartMs: number
  /** `hands` until its `init`. */
  handsStartMs: number
  /** One request to the server. */
  requestMs: number
  /** What a process gets to leave on its own. */
  graceMs: number
  /** The wait before each try of a recovery; its length is how many tries there are. */
  backoffMs: readonly number[]
  /** A chat that stood this long starts the count of tries over. */
  stableMs: number
}

const TIMINGS: SoulChatTimings = { serveStartMs: 60_000, handsStartMs: 45_000, requestMs: 60_000, graceMs: 2000, backoffMs: [250, 2000, 8000], stableMs: 60_000 }

export interface SoulChatsOptions {
  api: Pick<TetherDaemon, 'home' | 'io' | 'log'>
  /** Test seams. */
  soul?: () => Promise<Program>
  hands?: () => Promise<Program>
  timings?: Partial<SoulChatTimings>
}

interface Shared { children: Children; servers: SoulServers; hands(): Promise<Program>; env(): Record<string, string>; timings: SoulChatTimings; log(msg: string): void }

/** What a tab holds while it is up; a rebuild makes a new one and the old one's callbacks are ignored. */
interface Link { channel?: SoulChannel; hands?: Child; dead?: string; attaching?: Promise<void>; attachAgain?: boolean }

export class SoulChat {
  private readonly s: Shared
  private readonly o: SoulChatOptions
  private readonly sink: SoulChatSink
  private readonly channelId = `tether-${randomUUID()}`
  private readonly abort = new AbortController()
  private current: SoulChatState = 'starting'
  private id: string | undefined
  /** The id the engine stores it by, once it is not the session's; a new run of the server knows only this one. */
  private storedId: string | undefined
  /** The session is ours and nothing was said in it yet. */
  private blank: boolean
  private lease: ServeLease | undefined
  private link: Link | undefined
  /** The start or the recovery under way; `close` waits for it, so nothing it started stays behind. */
  private work: Promise<void> = Promise.resolve()
  private closing: Promise<void> | undefined
  private epoch: string | undefined
  private lastSeq: number | undefined
  private opening: SoulAttached['opening']
  private readonly settings: { model?: string; effort?: string; permissionMode?: string }
  private tries = 0
  private readyAt = 0

  constructor(shared: Shared, o: SoulChatOptions, sink: SoulChatSink) {
    this.s = shared
    this.o = o
    this.sink = sink
    this.id = o.sessionId
    this.blank = !o.sessionId
    this.settings = { ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}), ...(o.permissionMode ? { permissionMode: o.permissionMode } : {}) }
  }

  get state(): SoulChatState { return this.current }
  get sessionId(): string | undefined { return this.id }

  /** After a `/clear` the engine goes on under another id (the `result` of the turn says it); the events keep the session's. */
  storedAs(id: string): void { this.storedId = id }

  /** Called once, by SoulChats.open. */
  async start(): Promise<void> {
    this.tell(() => this.sink.state('starting'))
    const work = this.build()
    this.work = work.catch(() => {})
    try { await work } catch (e) {
      await this.close()
      throw e
    }
    this.nowReady()
  }

  // ---- what the person does ----

  /** `accepted` runs as the receipt is read, before any event that follows it. */
  async prompt(text: string, accepted?: (r: PromptReceipt) => void): Promise<PromptReceipt> {
    const sent = this.verb('session/prompt', { text }, accepted && ((r) => this.tell(() => accepted(r as PromptReceipt))))
    if (this.current === 'ready') this.blank = false
    return await sent as PromptReceipt
  }
  async respondPermission(callId: string, decision: PermissionDecision): Promise<void> { await this.verb('session/respondPermission', { callId, decision }) }
  /** `answers`: the text of each question and the label chosen (or the text written). */
  async answerQuestion(callId: string, answers: Record<string, string>): Promise<void> { await this.verb('session/answerQuestion', { callId, answers }) }
  async setModel(model: string): Promise<void> { await this.verb('session/setModel', { model }); this.settings.model = model }
  async setEffort(effort: string): Promise<void> { await this.verb('session/setEffort', { effort }); this.settings.effort = effort }
  async setPermissionMode(mode: string): Promise<void> { await this.verb('session/setPermissionMode', { mode }); this.settings.permissionMode = mode }

  /** Stops the turn; `idle` when none was running. Over HTTP, so it works while the channel is being rebuilt. */
  async interrupt(): Promise<'requested' | 'idle'> {
    const server = this.lease?.server
    if (!server || !this.id) throw this.notReady()
    let status: number
    try {
      const r = await fetch(`${server.origin}/api/v1/sessions/${encodeURIComponent(this.id)}/interrupt`, { method: 'POST', headers: server.authorization(), signal: AbortSignal.timeout(this.s.timings.requestMs) })
      status = r.status
      await r.body?.cancel()
    } catch (e) {
      if (e instanceof Error && e.name === 'TimeoutError') throw new SoulChatError('timeout', 'o soul serve não respondeu à interrupção')
      throw new SoulChatError('channel', 'sem conexão com o soul serve')
    }
    if (status === 200) return 'requested'
    if (status === 409) return 'idle'
    throw new SoulChatError('refused', `o soul serve recusou a interrupção (${status})`, status)
  }

  /** The newest page of a conversation's stored messages, or the one before `cursor`. `id`: when the engine's id is no longer the session's (after `/clear`). */
  messages(o: { cursor?: string; limit?: number; id?: string } = {}): Promise<SoulListPage> {
    return this.ask('session/messages', { id: o.id ?? this.id, ...(o.cursor ? { cursor: o.cursor } : {}), ...(o.limit ? { limit: o.limit } : {}) })
  }
  /** The agent's stored conversations (of the profile served), newest first. */
  conversations(o: { cursor?: string; limit?: number } = {}): Promise<SoulListPage> {
    return this.ask('session/list', { ...(o.cursor ? { cursor: o.cursor } : {}), ...(o.limit ? { limit: o.limit } : {}) })
  }

  /** The stored side of the server answers over HTTP, not on the channel. */
  private async ask(method: string, params: Record<string, unknown>): Promise<SoulListPage> {
    const server = this.lease?.server
    if (!server || !this.id) throw this.notReady()
    let body: { result?: { items?: unknown; nextCursor?: unknown }; error?: { code?: number; message?: string } }
    try {
      const r = await fetch(`${server.origin}/api/v1/agentic/sessions`, {
        method: 'POST', headers: { ...server.authorization(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(this.s.timings.requestMs),
      })
      body = await r.json() as typeof body
    } catch (e) {
      if (e instanceof Error && e.name === 'TimeoutError') throw new SoulChatError('timeout', `o soul serve não respondeu a ${method}`)
      throw new SoulChatError('channel', 'sem conexão com o soul serve')
    }
    if (!Array.isArray(body?.result?.items)) throw new SoulChatError('refused', body?.error?.message ?? `${method} recusado`, body?.error?.code)
    return { items: body.result.items, nextCursor: typeof body.result.nextCursor === 'string' ? body.result.nextCursor : null }
  }

  /** Ends the tab: its hands stops, and the server too when this was its last tab. The conversation stays on disk. */
  close(): Promise<void> {
    this.closing ??= this.closeNow()
    return this.closing
  }

  private async closeNow(): Promise<void> {
    this.setState('closed')
    this.abort.abort()
    await this.drop()
    await this.work
    await this.letGo()
  }

  // ---- building ----

  private async build(): Promise<void> {
    if (this.lease && !this.lease.server.alive) {
      await this.letGo()
      if (this.storedId) this.id = this.storedId
    }
    if (!this.lease) {
      this.lease = await this.s.servers.acquire(this.o)
      this.checkOpen()
    }
    const server = this.lease.server
    const link: Link = {}
    this.link = link
    try {
      const channel = await SoulChannel.open(server, this.channelId, {
        event: (e) => { if (this.link === link) this.onEvent(link, e) },
        sessionClosed: (id, reason) => { if (id === this.id) this.lost(link, `a sessão foi encerrada no serve: ${reason}`) },
        closed: (reason) => this.lost(link, reason),
      }, this.s.timings.requestMs)
      link.channel = channel
      this.checkOpen()
      this.id = await this.startHands(link, server)
      const fresh = this.epoch !== channel.bootEpoch
      await this.attach(link)
      if (fresh) await this.applySettings(channel) // the session was opened by this run of the server, with its defaults
      this.checkOpen()
      if (link.dead !== undefined) throw new SoulChatError('channel', link.dead)
    } catch (e) {
      await this.drop(link)
      throw e
    }
  }

  /** Resolves with the session's id at the first `init`; each later one only attaches again. */
  private async startHands(link: Link, server: SoulServer): Promise<string> {
    const program = await this.s.hands().catch((e: unknown) => { throw new SoulChatError('hands-start', messageOf(e)) })
    const cwd = await canonicalDir(this.o.projectDir)
    this.checkOpen()
    let opened = false
    let init!: (id: string) => void
    const first = new Promise<string>((r) => { init = r })
    const hands = this.s.children.start({
      command: program.command,
      args: [...program.args, '-H', server.origin, '--config-dir', server.configDir, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '-w', `.:${WORKSPACE}`, ...(this.id ? ['-r', this.id] : [])],
      cwd, env: { ...this.s.env(), [HANDS_NO_UPDATE_ENV]: '1' }, stdin: 'open', graceMs: this.s.timings.graceMs,
      onLine: (line) => {
        if (!line.includes('"init"')) return // the feed of the session also passes here; only the init matters
        let m: { type?: unknown; subtype?: unknown; session_id?: unknown; model?: unknown; permissionMode?: unknown }
        try { m = JSON.parse(line) } catch { return }
        if (m?.type !== 'system' || m.subtype !== 'init' || typeof m.session_id !== 'string') return
        this.opening = { ...(typeof m.model === 'string' ? { model: m.model } : {}), ...(typeof m.permissionMode === 'string' ? { permissionMode: m.permissionMode } : {}) }
        if (opened) return this.reattach(link)
        opened = true
        init(m.session_id)
      },
    })
    link.hands = hands
    void hands.exited.then((why) => this.lost(link, `o hands saiu (${why})`))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const id = await Promise.race([
        first,
        hands.exited.then((why) => { throw new SoulChatError('hands-start', `o hands não abriu a conversa (${why})`) }),
        new Promise<never>((_, no) => { timer = setTimeout(() => no(new SoulChatError('hands-start', 'o hands não abriu a conversa a tempo')), this.s.timings.handsStartMs) }),
      ])
      if (this.id && id !== this.id) throw new SoulChatError('hands-start', 'o hands abriu outra conversa em vez da pedida')
      return id
    } finally { clearTimeout(timer) }
  }

  private async applySettings(channel: SoulChannel): Promise<void> {
    const { model, effort, permissionMode } = this.settings
    if (model) await channel.call('session/setModel', { sessionId: this.id, model })
    if (effort) await channel.call('session/setEffort', { sessionId: this.id, effort })
    if (permissionMode) await channel.call('session/setPermissionMode', { sessionId: this.id, mode: permissionMode })
  }

  // ---- the feed ----

  private async attach(link: Link): Promise<void> {
    const channel = link.channel!
    const known = this.lastSeq !== undefined
    const same = known && this.epoch === channel.bootEpoch
    const take = (missed: boolean) => (result: unknown): void => {
      if (this.link !== link || this.current === 'closed') return
      const r = result as { seq?: unknown; snapshot?: unknown }
      const seq = Number(r?.seq) || 0
      this.epoch = channel.bootEpoch
      this.lastSeq = same && !missed ? Math.max(this.lastSeq!, seq) : seq
      this.tell(() => this.sink.attached({ sessionId: this.id!, seq: this.lastSeq!, snapshot: r?.snapshot, missed, ...(this.opening ? { opening: this.opening } : {}) }))
    }
    if (same) {
      try {
        await channel.call('session/attach', { sessionId: this.id, resumeFrom: this.lastSeq }, take(false))
        return
      } catch (e) {
        if (!(e instanceof SoulChatError && e.rpcCode === RESYNC_REQUIRED)) throw e
      }
    }
    await channel.call('session/attach', { sessionId: this.id }, take(known))
  }

  /** Attaches again on a live link, one at a time; asked during one, it runs once more after it. */
  private reattach(link: Link): void {
    if (this.link !== link || link.dead !== undefined) return
    if (link.attaching) { link.attachAgain = true; return }
    link.attaching = this.attach(link).then(() => {
      link.attaching = undefined
      if (link.attachAgain) { link.attachAgain = false; this.reattach(link) }
    }, (e) => { link.attaching = undefined; this.lost(link, messageOf(e)) })
  }

  private onEvent(link: Link, e: SoulEventEnvelope): void {
    if (e.sessionId !== this.id || this.lastSeq === undefined || this.epoch !== link.channel?.bootEpoch) return
    if (e.seq <= this.lastSeq) return
    // A live event that overtook the replay, or a real hole: asked again from the last one delivered, it comes in order.
    if (e.seq > this.lastSeq + 1) return this.reattach(link)
    this.lastSeq = e.seq
    this.tell(() => this.sink.event(e))
  }

  // ---- losing and recovering ----

  private lost(link: Link, reason: string): void {
    if (this.link !== link || link.dead !== undefined) return
    link.dead = reason
    if (this.current === 'ready') this.work = this.recover(reason)
    // While building, `build` finds `dead` (or its own call rejected) and gives up by itself.
  }

  private async recover(reason: string): Promise<void> {
    this.setState('recovering', reason)
    this.s.log(`soul chat ${this.id}: ${reason}; reopening`)
    if (Date.now() - this.readyAt >= this.s.timings.stableMs) this.tries = 0
    await this.drop()
    if (this.blank) this.id = this.epoch = this.lastSeq = undefined
    let last = reason
    while (this.current === 'recovering') {
      const wait = this.s.timings.backoffMs[this.tries++]
      if (wait === undefined) {
        await this.letGo()
        this.setState('failed', last)
        return
      }
      try {
        await sleep(wait, undefined, { signal: this.abort.signal })
        await this.build()
        this.nowReady()
        return
      } catch (e) { last = messageOf(e) }
    }
  }

  private nowReady(): void {
    this.readyAt = Date.now()
    this.setState('ready')
    const dead = this.link?.dead // lost between the end of the build and here
    if (dead !== undefined) this.work = this.recover(dead)
  }

  /** Takes the link down: no callback of it counts from here on. */
  private async drop(link = this.link): Promise<void> {
    if (this.link === link) this.link = undefined
    link?.channel?.close()
    await link?.hands?.stop()
  }

  private async letGo(): Promise<void> {
    const lease = this.lease
    this.lease = undefined
    await lease?.release()
  }

  // ---- small things ----

  private verb(method: string, params: Record<string, unknown>, onResult?: (result: unknown) => void): Promise<unknown> {
    const channel = this.link?.channel
    if (this.current !== 'ready' || !channel) return Promise.reject(this.notReady())
    return channel.call(method, { sessionId: this.id, ...params }, onResult)
  }

  private notReady(): SoulChatError {
    return this.current === 'closed' || this.current === 'failed' ? new SoulChatError('closed', 'esta conversa foi fechada') : new SoulChatError('not-ready', 'a conversa ainda está abrindo')
  }

  private checkOpen(): void {
    if (this.closing) throw new SoulChatError('closed', 'esta conversa foi fechada')
  }

  private setState(state: SoulChatState, reason?: string): void {
    if (this.current === 'closed' || this.current === state) return
    this.current = state
    this.tell(() => this.sink.state(state, reason))
  }

  /** A fault of the caller's sink stays the caller's: it never breaks the feed. */
  private tell(f: () => void): void {
    try { f() } catch (e) { this.s.log(`soul chat ${this.id}: the listener failed: ${messageOf(e)}`) }
  }
}

/** The chats of one tetherd. Creating it starts nothing; `dispose` (or the exit of the process) ends every child. */
export class SoulChats {
  private readonly s: Shared
  private readonly chats = new Set<SoulChat>()
  private readonly onExit = (): void => this.s.children.killAllNow()
  private disposed = false

  constructor(o: SoulChatsOptions) {
    const { home, io } = o.api
    const log = (m: string): void => o.api.log(m)
    const timings = { ...TIMINGS, ...o.timings }
    const children = new Children()
    const env = (): Record<string, string> => {
      const e = procEnv(process.env, {})
      for (const k of SLOT_REPORT) delete e[k]
      return e
    }
    // What serve itself asks of whoever starts it, for long conversations.
    const serveEnv = (): Record<string, string> => {
      const e = env()
      if (!/max-old-space-size/.test(e.NODE_OPTIONS ?? '')) e.NODE_OPTIONS = `${e.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim()
      return e
    }
    const hands = o.hands ?? (async () => {
      const edited = editedCommand('hands')
      return edited ? { command: edited, args: [] } : resolveHandsLaunch(home)
    })
    const servers = new SoulServers({ children, io, soul: o.soul ?? (() => resolveSoulLaunch(home)), env: serveEnv, startMs: timings.serveStartMs, graceMs: timings.graceMs, log })
    this.s = { children, servers, hands, env, timings, log }
    process.once('exit', this.onExit)
  }

  /** Opens a tab; resolves when it is ready to talk, rejects (with nothing left running for it) when it could not. `signal`: gives up the opening. */
  async open(o: SoulChatOptions, sink: SoulChatSink, signal?: AbortSignal): Promise<SoulChat> {
    if (this.disposed) throw new SoulChatError('closed', 'o tether está encerrando')
    // One watcher per session: a second tab on it would leave the first one mute.
    if (o.sessionId && [...this.chats].some((c) => c.sessionId === o.sessionId)) throw new SoulChatError('in-use', 'esta conversa já está aberta em outra guia')
    const forget: SoulChatSink = {
      event: (e) => sink.event(e),
      attached: (a) => sink.attached(a),
      state: (s, reason) => {
        if (s === 'closed' || s === 'failed') this.chats.delete(chat)
        sink.state(s, reason)
      },
    }
    const chat: SoulChat = new SoulChat(this.s, o, forget)
    this.chats.add(chat)
    const giveUp = (): void => { void chat.close() }
    signal?.addEventListener('abort', giveUp, { once: true })
    try { await chat.start() } finally { signal?.removeEventListener('abort', giveUp) }
    return chat
  }

  /** Children alive now (serves and hands). */
  get running(): number { return this.s.children.size }

  async dispose(): Promise<void> {
    this.disposed = true
    this.s.servers.dispose()
    await Promise.all([...this.chats].map((c) => c.close()))
    await this.s.children.stopAll()
    process.removeListener('exit', this.onExit)
  }
}
