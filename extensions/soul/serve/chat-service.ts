// The Soul chat tabs in tetherd: joins the client (chat.ts) and the accumulator (transcript.ts) behind the requests and events of
// ../chat-protocol.ts, for the app to draw. The protocol and what each request answers are described there.
//
// What a tab costs: its hands process and its connection; in memory, the calls and the text of the turn in course and, until it
// is read, one page. The conversation itself is the server's: a view that was lost reads it again. The agent's words come in many
// small deltas, each with the whole line: they are grouped, and one timer runs only while there is something to send.
//
// A tab ends when the app closes it. When the app itself goes away (its connection closes), its tabs wait ABANDON_MS for it (a
// window that reloads finds them as they were), an agent at work or waiting for an answer longer, and then close.
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { isRecord, str } from '../../../src/agents/direct-log-parse.ts'
import { canonicalDir } from '../../../src/core/paths.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { AT_PC_WORDS, COMMAND_AT_PC_WORDS, isCommand } from '../../../src/remote/direct.ts'
import {
  CHAT_EVENT, CHAT_REQUEST, EFFORT_OPTIONS, MODE_OPTIONS, MODEL_HIDDEN, MODEL_OPTIONS,
  type ChatControl, type ChatFailure, type ChatOpenArgs, type ChatRefusal, type ChatResult, type ChatSent, type ChatSettings, type ChatState, type Conversation,
  type ConversationsPage, type SoulChatView,
} from '../chat-protocol.ts'
import type { SoulEventEnvelope } from './channel.ts'
import { soulChoice, soulReply, TALK, type SoulAnswer, type SoulChoice } from './chat-card.ts'
import type { SoulLine } from './chat-lines.ts'
import { SoulChats, WORKSPACE, type SoulAttached, type SoulChat, type SoulChatSink, type SoulChatsOptions, type SoulChatState } from './chat.ts'
import { messageOf, SoulChatError } from './errors.ts'
import type { ServeSpec } from './servers.ts'
import { SoulTranscript, type SoulChange, type SoulPage } from './transcript.ts'

const FLUSH_MS = 60
const ABANDON_MS = 120_000
const PAGE = 60
const PAGE_MAX = 200
const CHAT_ID_RE = /^[\w.:-]{1,128}$/
/** The server's code for a permission or a question that no longer waits. */
const CONFLICT = 4090
/** Tools the engine has only when a folder was lent. */
const LENT_TOOLS = ['Read', 'Write', 'Edit']

export type SoulChatApi = Pick<TetherDaemon, 'home' | 'io' | 'log' | 'profiles'>
export interface SoulChatServiceOptions extends Omit<SoulChatsOptions, 'api'> {
  emit(name: string, payload: unknown): void
  flushMs?: number
  abandonMs?: number
}

class Refused extends Error {
  readonly code: ChatFailure
  constructor(code: ChatFailure, message: string) { super(message); this.code = code }
}

/** One conversation in a tab; another one in the same tab is another Run, and the old one's callbacks are ignored. */
interface Run {
  abort: AbortController
  /** Resolves when the opening settled, either way. */
  opened: Promise<void>
  chat?: SoulChat
  t: SoulTranscript
  state: ChatState
  code?: ChatFailure
  reason?: string
  /** The id to reopen it by. */
  id?: string
  /** It is (or may be) stored: it was reopened, or something was said. */
  stored: boolean
  settings: ChatSettings
  handsSeen?: 'lent' | 'missing'
  turn?: SoulChatView['turn']
  context?: SoulChatView['context']
  tasks?: SoulChatView['tasks']
  commands?: string[]
  /** Lines waiting to be sent, by place. */
  lines: Map<number, SoulLine>
  loading?: Promise<SoulPage>
  loadAgain: boolean
  /** The newest page, read and not asked for yet; any line after it drops it. */
  fresh?: SoulPage
  older?: { cursor: string; page: Promise<SoulPage> }
  /** What is shown may lack something: the next attach reads the history again. */
  doubt: boolean
}

interface Tab {
  id: string
  folder: string
  profileId?: string
  agentDir?: string
  readers: Set<number>
  run: Run
  flushTimer?: ReturnType<typeof setTimeout>
  abandonTimer?: ReturnType<typeof setTimeout>
  /** The last view sent, as JSON. */
  sent?: string
}

/** The options of a soul launch profile that mean something here; the rest are the terminal's. */
export function serveSpecOf(args: readonly string[]): { agentDir?: string; profile?: string; args: string[]; settings: ChatSettings; remote: boolean } {
  const out: ReturnType<typeof serveSpecOf> = { args: [], settings: {}, remote: false }
  for (let i = 0; i < args.length; i++) {
    const [, flag, inline] = /^(--[^=]+)=(.*)$/s.exec(args[i]!) ?? [undefined, args[i]!, undefined]
    const value = (): string => inline ?? args[++i] ?? ''
    switch (flag) {
      case '-g': case '--global': out.args.push('-g'); break
      case '-S': case '--shared-folder': out.args.push('-S', value()); break
      case '--config-dir': out.args.push('--config-dir', value()); break
      case '-P': case '--profile': out.profile = value(); break
      case '-a': case '--agent': out.agentDir = value(); break
      case '--model': out.settings.model = value(); break
      case '--effort': out.settings.effort = value(); break
      case '--permission-mode': out.settings.mode = value(); break
      case '-H': case '--host': case '--target': out.remote = true; value()
    }
  }
  return out
}

const emptyPage = (run: Run, degraded = false): SoulPage => ({ events: [], cursor: null, degraded, epoch: run.t.epoch })
const refusal = (e: unknown): ChatRefusal => {
  if (!(e instanceof SoulChatError)) throw e
  return e.rpcCode === CONFLICT ? noRequest() : { ok: false, reason: e.code, message: e.message }
}
const noRequest = (): ChatRefusal => ({ ok: false, reason: 'no-request', message: 'o pedido já não espera resposta' })

export class SoulChatService {
  private readonly api: SoulChatApi
  private readonly o: SoulChatServiceOptions
  private readonly tabs = new Map<string, Tab>()
  private chats: SoulChats | undefined
  private disposed = false

  constructor(api: SoulChatApi, o: SoulChatServiceOptions) {
    this.api = api
    this.o = o
  }

  /** Tabs open, and processes (serves and hands) alive for them. */
  get size(): { tabs: number; processes: number } { return { tabs: this.tabs.size, processes: this.chats?.running ?? 0 } }

  // ---- the tab -------------------------------------------------------------------------------------

  open(o: ChatOpenArgs, conn: number): SoulChatView {
    if (this.disposed) throw new DoorError('door-unavailable', 'o tether está encerrando')
    let tab = this.tabs.get(o.chat)
    if (!tab) {
      const made: Tab = { id: o.chat, folder: o.folder, ...(o.profileId ? { profileId: o.profileId } : {}), readers: new Set(), run: undefined as unknown as Run }
      tab = made
      this.tabs.set(o.chat, made)
      this.start(made, o)
    }
    tab.readers.add(conn)
    clearTimeout(tab.abandonTimer)
    tab.abandonTimer = undefined
    const view = this.view(tab)
    tab.sent = JSON.stringify(view)
    return view
  }

  /** The tab as it is, for a device: it starts none, and holds none open when the app is gone. */
  joined(id: string): SoulChatView { return this.view(this.tab(id)) }

  resume(id: string, o: ChatSettings & { sessionId?: string }): SoulChatView {
    const tab = this.tab(id)
    const old = tab.run
    const again = o.sessionId === undefined || o.sessionId === old.id
    const sessionId = o.sessionId ?? (old.stored ? old.id : undefined)
    clearTimeout(tab.flushTimer)
    tab.flushTimer = undefined
    // One tab per conversation: it leaves, wholly, before it comes back. A serve that was only its own stops with it, and the
    // new one lends the folder anew: a serve that kept the session gives no hands to who reopens it.
    this.start(tab, { ...old.settings, ...o, ...(sessionId ? { sessionId } : {}) }, again ? this.end(old) : undefined)
    // Another one: the old leaves after the new came, so the serve they share stays up.
    if (!again) void tab.run.opened.then(() => { void this.end(old) })
    this.reset(tab)
    this.touch(tab)
    return this.view(tab)
  }

  close(id: string): { closed: boolean } {
    const tab = this.tabs.get(id)
    if (!tab) return { closed: false }
    this.tabs.delete(id)
    clearTimeout(tab.flushTimer)
    clearTimeout(tab.abandonTimer)
    void this.end(tab.run)
    return { closed: true }
  }

  connClosed(conn: number): void {
    for (const tab of this.tabs.values()) if (tab.readers.delete(conn) && tab.readers.size === 0) this.abandon(tab)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const id of [...this.tabs.keys()]) this.close(id)
    await this.chats?.dispose()
  }

  private abandon(tab: Tab): void {
    tab.abandonTimer = setTimeout(() => {
      if (tab.run.t.busy && tab.run.state !== 'failed') return this.abandon(tab)
      this.close(tab.id)
    }, this.o.abandonMs ?? ABANDON_MS)
    tab.abandonTimer.unref()
  }

  private tab(id: string): Tab {
    const tab = this.tabs.get(id)
    if (!tab) throw new DoorError('bad-request', `não há o chat ${id}`)
    return tab
  }

  // ---- opening a conversation ---------------------------------------------------------------------

  /** `after`: what has to be over before it opens. */
  private start(tab: Tab, o: ChatSettings & { sessionId?: string }, after?: Promise<void>): void {
    const run: Run = {
      abort: new AbortController(), opened: Promise.resolve(), t: new SoulTranscript(`${randomUUID().slice(0, 8)}:`), state: 'starting', stored: o.sessionId !== undefined,
      settings: { ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}), ...(o.mode ? { mode: o.mode } : {}) },
      lines: new Map(), loadAgain: false, doubt: false, ...(o.sessionId ? { id: o.sessionId } : {}),
    }
    tab.run = run
    run.opened = this.launch(tab, run, o.sessionId, after).catch((e: unknown) => {
      if (run.abort.signal.aborted) return
      run.state = 'failed'
      run.code = e instanceof SoulChatError || e instanceof Refused ? e.code : 'channel'
      run.reason = messageOf(e)
      this.api.log(`soul chat ${tab.id}: did not open (${run.code}): ${run.reason}`)
      this.touch(tab, run)
    })
  }

  private async launch(tab: Tab, run: Run, sessionId: string | undefined, after?: Promise<void>): Promise<void> {
    await after
    const spec = await this.specOf(tab)
    run.settings = { ...spec.settings, ...run.settings }
    if (run.abort.signal.aborted) return
    tab.agentDir = spec.serve.agentDir
    this.chats ??= new SoulChats({ ...this.o, api: this.api })
    const { model, effort, mode } = run.settings
    const chat = await this.chats.open({
      ...spec.serve, projectDir: tab.folder, ...(sessionId ? { sessionId } : {}),
      ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(mode ? { permissionMode: mode } : {}),
    }, this.sink(tab, run), run.abort.signal)
    if (run.abort.signal.aborted) return chat.close()
    run.chat = chat
    if (run.t.needsHistory || run.doubt) this.reload(tab, run)
  }

  private async specOf(tab: Tab): Promise<{ serve: ServeSpec; settings: ChatSettings }> {
    const folder = await canonicalDir(tab.folder)
    if (!await this.api.io.stat(folder).then((s) => s.isDirectory, () => false)) throw new Refused('no-folder', `a pasta ${tab.folder} não existe`)
    const profile = tab.profileId ? this.api.profiles.get(tab.profileId) : this.api.profiles.defaultFor('soul')
    const own = serveSpecOf(profile?.args ?? [])
    if (own.remote) throw new Refused('remote-profile', `o perfil ${profile!.name} usa um Soul de outra máquina, e o chat abre só os desta`)
    const agentDir = await this.agentOf(own.agentDir ?? folder)
    if (!agentDir) throw new Refused('no-agent', `não há um agente Soul em ${own.agentDir ?? tab.folder} nem acima dela`)
    return { serve: { agentDir, ...(own.profile ? { profile: own.profile } : {}), args: own.args }, settings: own.settings }
  }

  /**
   * The agent a folder belongs to, by soul's own rule (soul-cli config/sharedFolders.ts `findAgentSoul`): the nearest `.soul` with
   * a genome, and the home folder is never one. Found here because the serves are shared by the agent's folder, not by the project's.
   */
  private async agentOf(from: string): Promise<string | undefined> {
    const home = await canonicalDir(homedir())
    for (let dir = await canonicalDir(from); dir !== home; dir = dirname(dir)) {
      if (await this.api.io.exists(join(dir, '.soul', 'genome.json'))) return dir
      if (dirname(dir) === dir) return undefined
    }
    return undefined
  }

  /** Resolves when nothing of it runs any more; never rejects. */
  private async end(run: Run): Promise<void> {
    run.abort.abort()
    await run.opened // an opening given up ends its own
    await run.chat?.close().catch((e: unknown) => this.api.log(`soul chat: closing failed: ${messageOf(e)}`))
  }

  // ---- what the client delivers -------------------------------------------------------------------

  private sink(tab: Tab, run: Run): SoulChatSink {
    const mine = <A extends unknown[]>(f: (...a: A) => void) => (...a: A): void => { if (tab.run === run && !run.abort.signal.aborted) f(...a) }
    return {
      event: mine((e) => this.onEvent(tab, run, e)),
      attached: mine((a) => this.onAttached(tab, run, a)),
      state: mine((s, reason) => this.onState(tab, run, s, reason)),
    }
  }

  private onState(tab: Tab, run: Run, state: SoulChatState, reason: string | undefined): void {
    if (state === 'closed') return // a failed opening: `start` says why
    run.state = state
    run.reason = state === 'ready' ? undefined : reason
    run.code = state === 'failed' ? 'lost' : undefined
    if (state !== 'ready') run.handsSeen = undefined
    this.touch(tab, run)
  }

  private onAttached(tab: Tab, run: Run, a: SoulAttached): void {
    if (!run.stored) run.id = a.sessionId // an empty conversation that was lost came back as another one
    else run.id ??= a.sessionId
    if (a.opening) {
      run.settings.model ??= a.opening.model
      run.settings.mode ??= a.opening.permissionMode
    }
    if (isRecord(a.snapshot)) this.setTurn(run, a.snapshot.status)
    this.apply(tab, run, run.t.attached(a))
    this.touch(tab, run)
    // While opening there is no chat to ask yet: `launch` does it.
    if (run.chat && (run.t.needsHistory || run.doubt)) this.reload(tab, run)
  }

  private onEvent(tab: Tab, run: Run, e: SoulEventEnvelope): void {
    const ev = isRecord(e.event) ? e.event : {}
    if (ev.type === 'status_changed') this.setTurn(run, ev.snapshot)
    else if (ev.type === 'message' && isRecord(ev.message) && typeof ev.message.parent_tool_use_id !== 'string') this.notice(tab, run, ev.message)
    this.apply(tab, run, run.t.event(e, new Date().toISOString()))
  }

  private setTurn(run: Run, status: unknown): void {
    const turn = isRecord(status) && isRecord(status.currentTurn) ? status.currentTurn : undefined
    run.turn = turn && { ...(str(turn.startedAt) ? { startedAt: str(turn.startedAt)! } : {}), ...(str(turn.activeTool) ? { tool: str(turn.activeTool)! } : {}) }
  }

  /** What a message says of the tab, besides its lines. */
  private notice(tab: Tab, run: Run, m: Record<string, unknown>): void {
    if (m.type === 'system' && m.subtype === 'context_state' && typeof m.percent_left === 'number') {
      run.context = { percentLeft: m.percent_left, ...(typeof m.used_tokens === 'number' ? { usedTokens: m.used_tokens } : {}), ...(typeof m.window_tokens === 'number' ? { windowTokens: m.window_tokens } : {}) }
    } else if (m.type === 'system' && m.subtype === 'init') {
      if (str(m.model)) run.settings.model = str(m.model)!
      if (str(m.permissionMode)) run.settings.mode = str(m.permissionMode)!
      if (Array.isArray(m.slash_commands)) run.commands = m.slash_commands.filter((c) => typeof c === 'string')
      const tools: unknown[] = Array.isArray(m.tools) ? m.tools : []
      run.handsSeen = LENT_TOOLS.every((t) => tools.includes(t)) ? 'lent' : 'missing'
    } else if (m.type === 'result') {
      // A `/clear`: the conversation goes on under a new id, empty until something is said.
      const id = str(m.session_id)
      if (!id || id === run.id) return
      run.id = id
      run.stored = false
      if (run.chat) this.reload(tab, run)
    } else if (m.type === 'assistant' && isRecord(m.message) && Array.isArray(m.message.content)) {
      for (const b of m.message.content) {
        if (!isRecord(b) || b.type !== 'tool_use' || b.name !== 'TodoWrite' || !isRecord(b.input) || !Array.isArray(b.input.todos)) continue
        run.tasks = b.input.todos.filter(isRecord).map((t) => ({ text: str(t.content) ?? '', state: t.status === 'completed' || t.status === 'in_progress' ? t.status : 'pending' }))
      }
    } else return
    this.touch(tab, run)
  }

  // ---- the page -----------------------------------------------------------------------------------

  async read(id: string, cursor?: string, limit?: number): Promise<SoulPage> {
    const tab = this.tab(id)
    const run = tab.run
    if (cursor !== undefined) return this.older(tab, run, cursor, limit)
    if (!run.chat || run.state !== 'ready') {
      run.doubt = true // `chat.reset` says when there is something to read
      return emptyPage(run, run.state === 'failed')
    }
    const page = run.fresh && !run.loading ? run.fresh : await this.load(tab, run, limit)
    run.fresh = undefined
    return page
  }

  /** The newest page, read once however many ask for it. */
  private load(tab: Tab, run: Run, limit = PAGE): Promise<SoulPage> {
    run.loading ??= (async () => {
      run.t.reread()
      run.lines.clear()
      let raw: unknown
      do {
        run.loadAgain = false
        run.doubt = false
        // One nobody spoke in is not stored: there is nothing to ask for.
        raw = !run.stored ? { items: [], nextCursor: null } : await run.chat!.messages({ limit, ...(run.id ? { id: run.id } : {}) }).catch((e: unknown) => {
          this.api.log(`soul chat ${tab.id}: reading the history failed: ${messageOf(e)}`)
          run.doubt = true
          return undefined
        })
      } while (run.loadAgain && raw !== undefined)
      return run.t.history(raw)
    })().finally(() => { run.loading = undefined })
    return run.loading
  }

  /** The daemon reads by itself what an attach left behind (the events wait for it), and tells the view to come for the page. */
  private reload(tab: Tab, run: Run): void {
    if (run.loading) { run.loadAgain = true; return }
    void this.load(tab, run).then((page) => {
      if (tab.run !== run) return
      run.fresh = page
      this.reset(tab, page.degraded)
    }).catch((e: unknown) => this.api.log(`soul chat ${tab.id}: ${messageOf(e)}`))
  }

  private older(tab: Tab, run: Run, cursor: string, limit = PAGE): Promise<SoulPage> {
    const epoch = run.t.epoch
    const nothing = (degraded: boolean): SoulPage => ({ ...emptyPage(run, degraded), cursor: run.t.cursor })
    if (!run.chat || run.loading || cursor !== run.t.cursor) return Promise.resolve(nothing(true))
    if (run.older?.cursor === cursor) return run.older.page
    const page = run.chat.messages({ cursor, limit, ...(run.id ? { id: run.id } : {}) }).catch((e: unknown) => {
      this.api.log(`soul chat ${tab.id}: reading an older page failed: ${messageOf(e)}`)
      return undefined
    }).then((raw) => (run.loading || run.t.epoch !== epoch ? nothing(true) : run.t.older(raw))).finally(() => { if (run.older?.page === page) run.older = undefined })
    run.older = { cursor, page }
    return page
  }

  async conversations(id: string, cursor?: string, limit?: number): Promise<ConversationsPage> {
    const { chat } = this.tab(id).run
    if (!chat) return { items: [], cursor: null, reason: 'a conversa ainda está abrindo' }
    try {
      const page = await chat.conversations({ ...(cursor ? { cursor } : {}), limit: limit ?? 30 })
      return { items: page.items.flatMap(conversationOf), cursor: page.nextCursor }
    } catch (e) { return { items: [], cursor: null, reason: messageOf(e) } }
  }

  // ---- what the person does -----------------------------------------------------------------------

  async send(id: string, text: string): Promise<ChatSent> {
    const tab = this.tab(id)
    const run = tab.run
    if (!run.chat) return notReady()
    const at = new Date().toISOString()
    try {
      const r = await run.chat.prompt(text, (receipt) => {
        if (!run.stored && run.id && run.id !== run.chat!.sessionId) run.chat!.storedAs(run.id)
        run.stored = true
        this.apply(tab, run, run.t.said(text, receipt.accepted, at))
        this.touch(tab, run)
      })
      return { ok: true, accepted: r.accepted }
    } catch (e) {
      // It may have been taken: then only the stored conversation has the person's words.
      if (e instanceof SoulChatError && (e.code === 'channel' || e.code === 'timeout')) run.stored = run.doubt = true
      return refusal(e)
    }
  }

  async interrupt(id: string): Promise<{ state: 'sent' | 'not-busy' | 'refused'; reason?: string; message?: string }> {
    const { chat } = this.tab(id).run
    if (!chat) { const r = notReady(); return { state: 'refused', reason: r.reason, message: r.message } }
    try { return { state: await chat.interrupt() === 'requested' ? 'sent' : 'not-busy' } } catch (e) {
      const r = refusal(e)
      return { state: 'refused', reason: r.reason, message: r.message }
    }
  }

  /** Answers the card that waits NOW, only if it is the one the person saw. `afar`: from a device, which allows this once and nothing beyond it. */
  async answer(id: string, cardId: string, choice: string | undefined, answers: readonly SoulAnswer[] | undefined, afar = false): Promise<ChatResult> {
    const tab = this.tab(id)
    const run = tab.run
    const { card } = run.t
    if (!run.chat) return notReady()
    if (!('card' in card) || card.id !== cardId) return noRequest()
    if (afar && !answers && card.state === 'permission' && choice !== 'yes' && choice !== 'no') return { ok: false, reason: 'at-pc', message: AT_PC_WORDS }
    const reply = answers ? soulReply(card, answers)
      : card.state === 'permission' ? soulChoice(card, choice ?? '')
        : choice === TALK ? soulChoice(card, choice)
        : card.card.options.some((o) => o.id === choice) ? soulReply(card, [{ choices: [Number(choice) - 1] }]) : undefined
    if (!reply) return { ok: false, reason: 'bad-value', message: 'a resposta não serve para este pedido' }
    try {
      if ('answers' in reply) {
        await run.chat.answerQuestion(cardId, reply.answers)
        return { ok: true }
      }
      // Before the answer goes: the call's end may be read before the receipt.
      if (reply.decision.behavior === 'deny') run.t.denied(cardId)
      await run.chat.respondPermission(cardId, reply.decision)
    } catch (e) { return refusal(e) }
    return this.modeAfter(tab, run, reply)
  }

  private async modeAfter(tab: Tab, run: Run, { mode }: SoulChoice): Promise<ChatResult> {
    if (!mode || !run.chat) return { ok: true }
    try { await run.chat.setPermissionMode(mode) } catch (e) { return { ok: true, warning: `a resposta foi dada, mas o modo não mudou: ${messageOf(e)}` } }
    run.settings.mode = mode
    this.touch(tab, run)
    return { ok: true }
  }

  async control(id: string, which: string, value: unknown): Promise<ChatResult> {
    const tab = this.tab(id)
    const run = tab.run
    const control = controlsOf(run.settings).find((c) => c.id === which)
    if (!control || typeof value !== 'string' || !control.options.some((o) => o.value === value)) return { ok: false, reason: 'bad-value', message: 'o soul não tem este ajuste' }
    if (!run.chat) return notReady()
    try {
      if (control.id === 'model') await run.chat.setModel(value)
      else if (control.id === 'effort') await run.chat.setEffort(value)
      else await run.chat.setPermissionMode(value)
    } catch (e) { return refusal(e) }
    run.settings[control.id] = value
    this.touch(tab, run)
    return { ok: true }
  }

  // ---- telling the app ----------------------------------------------------------------------------

  private apply(tab: Tab, run: Run, c: SoulChange): void {
    if (c.lines.length > 0) {
      run.fresh = undefined
      // With nobody to read, nothing is kept: whoever comes reads the page.
      if (tab.readers.size > 0) for (const l of c.lines) run.lines.set(l.pos, l)
    }
    if (c.lines.length > 0 || c.card) this.touch(tab, run)
  }

  private touch(tab: Tab, run = tab.run): void {
    if (tab.run !== run || tab.flushTimer || tab.readers.size === 0 || this.tabs.get(tab.id) !== tab) return
    tab.flushTimer = setTimeout(() => { tab.flushTimer = undefined; this.flush(tab) }, this.o.flushMs ?? FLUSH_MS)
  }

  private flush(tab: Tab): void {
    const { run } = tab
    const lines = [...run.lines.values()].sort((a, b) => a.pos - b.pos)
    run.lines.clear()
    if (tab.readers.size === 0) return
    if (lines.length > 0) this.o.emit(CHAT_EVENT.lines, { chat: tab.id, epoch: run.t.epoch, events: lines })
    const view = this.view(tab)
    const json = JSON.stringify(view)
    if (json === tab.sent) return
    tab.sent = json
    this.o.emit(CHAT_EVENT.view, { chat: tab.id, view })
  }

  private reset(tab: Tab, degraded = false): void {
    if (tab.readers.size > 0) this.o.emit(CHAT_EVENT.reset, { chat: tab.id, epoch: tab.run.t.epoch, degraded })
  }

  private view(tab: Tab): SoulChatView {
    const { run } = tab
    return {
      chat: tab.id, state: run.state, folder: tab.folder, card: run.t.card, controls: controlsOf(run.settings),
      hands: { state: run.state === 'ready' ? run.handsSeen ?? 'open' : 'away', name: WORKSPACE, path: tab.folder, writes: true },
      ...(run.code ? { code: run.code } : {}), ...(run.reason ? { reason: run.reason } : {}), ...(tab.agentDir ? { agentDir: tab.agentDir } : {}),
      ...(run.stored && run.id ? { sessionId: run.id } : {}), ...(run.turn ? { turn: run.turn } : {}), ...(run.context ? { context: run.context } : {}),
      ...(run.tasks ? { tasks: run.tasks } : {}), ...(run.commands ? { commands: run.commands } : {}),
    }
  }
}

const notReady = (): ChatRefusal => ({ ok: false, reason: 'not-ready', message: 'a conversa não está aberta agora' })

function controlsOf(s: ChatSettings): ChatControl[] {
  const hidden = s.model === undefined ? undefined : MODEL_HIDDEN[s.model]
  return [
    { id: 'model', label: 'Modelo', kind: 'choice', options: MODEL_OPTIONS, ...(s.model ? { value: s.model } : {}), ...(hidden ? { display: hidden } : {}) },
    { id: 'effort', label: 'Esforço', kind: 'choice', options: EFFORT_OPTIONS, ...(s.effort ? { value: s.effort } : {}) },
    { id: 'mode', label: 'Modo', kind: 'choice', options: MODE_OPTIONS, ...(s.mode ? { value: s.mode } : {}) },
  ]
}

function conversationOf(raw: unknown): Conversation[] {
  if (!isRecord(raw) || typeof raw.id !== 'string') return []
  const last = isRecord(raw.lastChoice) ? raw.lastChoice : {}
  const at = str(raw.updatedAt)
  return [{
    id: raw.id, title: str(raw.title) || str(raw.firstPrompt) || 'Conversa sem título', running: raw.running === true, ...(at ? { at } : {}),
    ...(str(last.model) ? { model: str(last.model)! } : {}), ...(str(last.effort) ? { effort: str(last.effort)! } : {}), ...(str(last.mode) ? { mode: str(last.mode)! } : {}),
  }]
}

// ---- the requests ----------------------------------------------------------------------------------

const bad = (what: string): DoorError => new DoorError('bad-request', what)

/** `value` as a non-empty string, absent when it is not given. */
function word(a: Record<string, unknown>, key: string): string | undefined {
  const v = a[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string' || v === '') throw bad(`${key}: um texto`)
  return v
}
const need = (a: Record<string, unknown>, key: string): string => word(a, key) ?? (() => { throw bad(`${key}: obrigatório`) })()
const limitOf = (a: Record<string, unknown>): number | undefined => (typeof a.limit === 'number' && Number.isFinite(a.limit) ? Math.min(PAGE_MAX, Math.max(1, Math.floor(a.limit))) : undefined)
const settingsOf = (a: Record<string, unknown>): ChatSettings => {
  const [model, effort, mode] = [word(a, 'model'), word(a, 'effort'), word(a, 'mode')]
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(mode ? { mode } : {}) }
}
function answersOf(v: unknown): SoulAnswer[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) throw bad('answers: uma lista de { choices, text? }')
  return v.map((x) => {
    if (!isRecord(x) || !Array.isArray(x.choices) || !x.choices.every(Number.isInteger) || (x.text !== undefined && typeof x.text !== 'string')) throw bad('answers: uma lista de { choices, text? }')
    return { choices: x.choices as number[], ...(typeof x.text === 'string' ? { text: x.text } : {}) }
  })
}

/** What the person does from afar too, in a tab the app has open (src/remote/afar/talk.ts); the rest is the app's. */
const AFAR: ReadonlySet<string> = new Set([CHAT_REQUEST.open, CHAT_REQUEST.read, CHAT_REQUEST.send, CHAT_REQUEST.answer, CHAT_REQUEST.interrupt])

/** Wiring in ../daemon.ts. The person only: no agent, no CLI. */
export function registerSoulChat(api: SoulChatApi & Pick<TetherDaemon, 'requests' | 'events'>, o: Omit<SoulChatServiceOptions, 'emit'> = {}): { service: SoulChatService; disposables: IDisposable[] } {
  const service = new SoulChatService(api, { ...o, emit: (name, payload) => api.events.emit(name, payload, { to: 'person' }) })
  const on = (name: string, run: (chat: string, a: Record<string, unknown>, conn: number, afar: boolean) => unknown): IDisposable => api.requests.handle(name, (raw, ctx: ExtRequestContext) => {
    const afar = ctx.client === 'remote'
    if (ctx.client !== 'app' && !(afar && AFAR.has(name))) throw new DoorError('app-only', 'o chat do Soul é só da pessoa, no app')
    const a = isRecord(raw) ? raw : {}
    const chat = need(a, 'chat')
    if (!CHAT_ID_RE.test(chat)) throw bad('chat: o id de uma guia')
    return run(chat, a, ctx.conn ?? -1, afar)
  })
  const R = CHAT_REQUEST
  const disposables: IDisposable[] = [
    on(R.open, (chat, a, conn, afar) => {
      if (afar) return service.joined(chat)
      const [sessionId, profileId] = [word(a, 'sessionId'), word(a, 'profileId')]
      return service.open({ chat, folder: need(a, 'folder'), ...settingsOf(a), ...(sessionId ? { sessionId } : {}), ...(profileId ? { profileId } : {}) }, conn)
    }),
    on(R.resume, (chat, a) => { const sessionId = word(a, 'sessionId'); return service.resume(chat, { ...settingsOf(a), ...(sessionId ? { sessionId } : {}) }) }),
    on(R.close, (chat) => service.close(chat)),
    on(R.read, (chat, a) => service.read(chat, word(a, 'cursor'), limitOf(a))),
    on(R.conversations, (chat, a) => service.conversations(chat, word(a, 'cursor'), limitOf(a))),
    on(R.send, (chat, a, _conn, afar) => {
      const text = need(a, 'text')
      if (text.trim() === '') throw bad('text: um texto')
      if (afar && isCommand(text)) return { ok: false, reason: 'command-at-pc', message: COMMAND_AT_PC_WORDS }
      return service.send(chat, text)
    }),
    on(R.interrupt, (chat) => service.interrupt(chat)),
    on(R.answer, (chat, a, _conn, afar) => service.answer(chat, need(a, 'id'), word(a, 'choice'), answersOf(a.answers), afar)),
    on(R.control, (chat, a) => service.control(chat, need(a, 'id'), a.value)),
    api.requests.onConnClosed((conn) => service.connClosed(conn)),
    toDisposable(() => { service.dispose().catch((e: unknown) => api.log(`soul chat: closing failed: ${messageOf(e)}`)) }),
  ]
  return { service, disposables }
}
