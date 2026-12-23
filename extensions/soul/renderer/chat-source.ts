// The Soul chat as a conversation of two (channels/renderer/pair.ts), over the requests and events of ../chat-protocol.ts: what
// the channel's view reads to be the tab's screen. No DOM and no TetherUi: chat-pane.ts gives the request and routes the events.
//
// The view asks an older page by the place of its first line, tetherd by the cursor of the last page read, and the view lets go of
// old lines while it follows the end. So the lines read stay here until the page is read anew, and tetherd is asked only past them.
import type { PairAnswer, PairCard, PairControlResult, PairDisposable, PairLine, PairPage, PairSource, PairTool } from '../../channels/renderer/pair.ts'
import {
  CHAT_REQUEST as REQ, type ChatResult, type ChatSent, type ChatSettings, type Conversation, type ConversationsPage, type SoulChatView, type SoulLine, type SoulPage,
} from '../chat-protocol.ts'
import { CHAT_TEXT as T, COMMAND_HINTS } from './texts.ts'

/** What the tab keeps in layout.json to be the same conversation after a restart. */
export interface ChatParams extends ChatSettings {
  folder: string
  profileId?: string
  sessionId?: string
}

/** The params saved with a pane, read with care (the file may be of another version); undefined without a folder. */
export function chatParamsOf(raw: unknown): ChatParams | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  if (typeof r.folder !== 'string' || r.folder === '') return undefined
  const out: ChatParams = { folder: r.folder }
  for (const k of ['profileId', 'sessionId', 'model', 'effort', 'mode'] as const) { const v = r[k]; if (typeof v === 'string' && v !== '') out[k] = v }
  return out
}

/** The folder's own name: the conversation's. */
export const folderName = (folder: string): string => folder.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || folder

const EDITS: ReadonlySet<string> = new Set(['Edit', 'Write', 'NotebookEdit'])
const SEARCHES: ReadonlySet<string> = new Set(['Grep', 'Glob', 'ListDir'])

/** What the agent does now, by the engine's name of the tool; undefined: thinking. */
export function workWords(tool: string | undefined): string | undefined {
  if (tool === undefined) return undefined
  if (tool === 'Shell') return T.work.command
  if (tool === 'Read') return T.work.read
  if (EDITS.has(tool)) return T.work.edit
  return SEARCHES.has(tool) ? T.work.search : undefined
}

/** A call worth opening: a command, or a change to a file. */
function toolOf(l: SoulLine): PairTool | undefined {
  const t = l.tool
  if (!t || l.kind !== 'activity' || (t.name !== 'Shell' && !t.diff)) return undefined
  const icon = t.name === 'Shell' ? 'terminal-window' : t.diff?.kind === 'write' ? 'file-plus' : 'pencil-simple'
  return { icon, state: t.state, ...(t.result ? { result: t.result } : {}), ...(t.diff ? { diff: t.diff } : {}) }
}

/** The tools that work on the lent folder, by the icon each is drawn with. */
const HAND_ICONS: Readonly<Record<string, string>> = {
  Shell: 'terminal-window', Write: 'file-plus', Edit: 'pencil-simple', NotebookEdit: 'pencil-simple', Read: 'file-text',
  Grep: 'magnifying-glass', Glob: 'magnifying-glass', ListDir: 'folder-open', Mkdir: 'folder-open', Delete: 'trash',
}
/** Something the agent did in the lent folder. */
export interface HandAct { id: string; icon: string; text: string; state: PairTool['state']; at?: string }
const ACTS_MAX = 30

/** The last things done in the folder, the newest first. */
export function handActsOf(lines: Iterable<SoulLine>): HandAct[] {
  return [...lines].filter(l => l.kind === 'activity' && l.tool !== undefined && Object.hasOwn(HAND_ICONS, l.tool.name)).sort((a, b) => b.pos - a.pos).slice(0, ACTS_MAX)
    .map(l => ({ id: l.id, icon: HAND_ICONS[l.tool!.name]!, text: titleOf(l.text, l.tool!.state), state: l.tool!.state, ...(l.at ? { at: l.at } : {}) }))
}

/** The line's words as the block's title: the block says how it ended at its right, and a running call is not done yet. */
function titleOf(text: string, state: PairTool['state']): string {
  if (state === 'running') for (const [done, now] of T.running) if (text.startsWith(done)) return now + text.slice(done.length)
  return state === 'running' || state === 'done' ? text : text.replace(/ \([^()]*\)$/, '')
}

/** A line of the service as a line of the conversation. `covered`: the card on screen draws the same thing. */
export function pairLineOf(l: SoulLine, covered = false): PairLine {
  const tool = toolOf(l)
  return {
    pos: l.pos, id: l.id, who: l.kind === 'me' ? 'me' : l.kind === 'activity' ? 'activity' : 'them', text: tool ? titleOf(l.text, tool.state) : l.text,
    ...(l.at ? { at: l.at } : {}), ...(l.detail ? { detail: l.detail } : {}), ...(l.kind === 'ask' ? { ask: true as const } : {}),
    ...(tool ? { tool } : {}), ...(covered ? { covered: true as const } : {}),
  }
}

/** What came of a change to a setting. There is no terminal to look at: what is not known is said in its reason. */
export function controlResultOf(r: ChatResult): PairControlResult {
  if (r.ok) return { state: 'applied' }
  if (r.reason === 'not-ready') return { state: 'unavailable', reason: r.message }
  return r.reason === 'channel' || r.reason === 'timeout' ? { state: 'failed', reason: T.unproven } : { state: 'refused', reason: r.message }
}

/** The card of the view; `line`: the one of the call that waits, whose change the card shows. */
export function pairCardOf(view: SoulChatView | undefined, line?: SoulLine): PairCard | undefined {
  const c = view?.card
  if (view?.state !== 'ready' || !c || !('card' in c)) return undefined
  const { title, text, options, ask } = c.card
  const plan = c.state === 'permission' && ask?.changes !== undefined
  const base = { id: c.id, kind: plan ? T.card.plan : T.card[c.state], title, options, ...(text ? { text } : {}) }
  if (plan) return { ...base, ask: ask!, markdown: true }
  if (c.state === 'question') return { ...base, ...(ask ? { ask } : {}) }
  const diff = line?.tool?.diff
  return { ...base, ask: { id: c.id, questions: [], refuse: true }, ...(diff ? { diff } : {}) }
}

export interface ChatSourceDeps {
  /** A request of the chat to tetherd; it rejects with an error whose `code` is the refusal's. */
  request<T>(name: string, args: Record<string, unknown>): Promise<T>
  /** The view of the tab changed (its state, the turn, the context, the tasks…), or its page was read. */
  onView(): void
  places?: PairSource['places']
}

export interface SoulChatSource extends PairSource {
  /** The tab as tetherd last said it; undefined until it answers the first time. */
  view(): SoulChatView | undefined
  /** What to keep in the layout now. */
  params(): ChatParams
  /** Whether a line is held (what failed then goes over the box, not in the place of the conversation). */
  hasLines(): boolean
  /** What the agent did in the lent folder, of the lines read: the newest first. */
  acts(): HandAct[]
  linesEvent(p: { epoch?: unknown; events?: unknown }): void
  viewEvent(view: SoulChatView): void
  resetEvent(p: { degraded?: unknown }): void
  /** The connection to tetherd came back: it may be another tetherd, so the tab is opened again and read again. */
  reconnect(): void
  /** The same conversation again, after it failed; or another stored one, with the settings it had. */
  resume(c?: Conversation): Promise<void>
  /** A new conversation in the same tab. */
  fresh(): Promise<void>
  conversations(cursor?: string): Promise<ConversationsPage>
}

const PAGE_MAX = 200
const isUnknown = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'bad-request'

export function soulChatSource(chat: string, first: ChatParams, deps: ChatSourceDeps): SoulChatSource {
  let kept: ChatParams = first
  let view: SoulChatView | undefined
  let closed = false
  let reading: Promise<SoulChatView> | undefined
  /** The lines read, by place, of the conversation `epoch`. */
  let held = new Map<number, SoulLine>()
  let epoch: string | undefined
  let cursor: string | null = null
  let askedAnew = false
  let covered: number | undefined
  let cardDrawn = 'null'
  const on = { lines: new Set<(l: PairLine[]) => void>(), reset: new Set<(d: boolean) => void>(), card: new Set<() => void>(), work: new Set<() => void>(), controls: new Set<() => void>() }
  const listen = <F>(set: Set<F>, l: F): PairDisposable => { set.add(l); return { dispose: () => { set.delete(l) } } }
  const tellReset = (degraded: boolean): void => { for (const l of [...on.reset]) l(degraded) }

  const waiting = (): string | undefined => { const c = view?.state === 'ready' ? view.card : undefined; return c && 'card' in c ? c.id : undefined }
  const lineOf = (id: string | undefined): SoulLine | undefined => {
    if (id === undefined) return undefined
    let found: SoulLine | undefined
    for (const l of held.values()) if (l.id === id && l.pos > (found?.pos ?? -Infinity)) found = l
    return found
  }
  const cardNow = (): PairCard | undefined => pairCardOf(view, lineOf(waiting()))
  const drawn = (l: SoulLine): PairLine => pairLineOf(l, l.pos === covered)
  /** Chooses the covered line again and says the card if it changed; the lines that were covered or uncovered by it. */
  const settle = (): PairLine[] => {
    const line = lineOf(waiting())
    const before = covered
    covered = line?.pos
    const card = JSON.stringify(cardNow() ?? null)
    if (card !== cardDrawn) { cardDrawn = card; for (const l of [...on.card]) l() }
    if (before === covered) return []
    return [before, covered].flatMap(p => { const l = p === undefined ? undefined : held.get(p); return l ? [drawn(l)] : [] })
  }
  const tellLines = (lines: PairLine[]): void => { if (lines.length > 0) for (const l of [...on.lines]) l(lines) }

  /** Nothing to set while it opens (the values are not known yet) or after it failed. */
  const controlsNow = (): SoulChatView['controls'] => (view?.state === 'ready' || view?.state === 'recovering' ? view.controls : [])

  const setView = (next: SoulChatView): void => {
    const before = view
    const controls = JSON.stringify(controlsNow())
    view = next
    const { sessionId: _old, ...rest } = kept
    const settings: ChatSettings = {}
    for (const c of next.controls) if (c.value !== undefined) settings[c.id] = c.value
    // The view of one that did not open may not know it: what was being reopened stays the one to reopen.
    const sessionId = next.sessionId ?? (next.state === 'ready' ? undefined : kept.sessionId)
    kept = { ...rest, ...settings, ...(sessionId ? { sessionId } : {}) }
    tellLines(settle())
    if (before?.state !== next.state || before?.turn?.tool !== next.turn?.tool || !!before?.turn !== !!next.turn || before?.card.state !== next.card.state) for (const l of [...on.work]) l()
    if (JSON.stringify(controlsNow()) !== controls) for (const l of [...on.controls]) l()
    deps.onView()
  }

  /** `chat.open` joins the tab when tetherd has it, else it starts the conversation kept. One at a time. */
  const openChat = (): Promise<SoulChatView> => {
    reading ??= deps.request<SoulChatView>(REQ.open, { chat, ...kept }).then(v => { if (!closed) setView(v); return v }).finally(() => { reading = undefined })
    return reading
  }
  /** A call on the tab; one tetherd does not know (it restarted) opens the tab again, and `again` says whether to repeat the call. */
  const call = async <R>(name: string, args: Record<string, unknown>, again: boolean): Promise<R | undefined> => {
    try { return await deps.request<R>(name, { chat, ...args }) } catch (e) {
      if (!isUnknown(e) || closed) throw e
      await openChat()
      return again ? deps.request<R>(name, { chat, ...args }) : undefined
    }
  }
  const take = (events: readonly SoulLine[]): void => { for (const l of events) held.set(l.pos, l) }
  const newest = async (limit: number): Promise<PairPage> => {
    askedAnew = false
    const p = (await call<SoulPage>(REQ.read, { limit: Math.min(limit, PAGE_MAX) }, true))!
    held = new Map()
    epoch = p.epoch
    cursor = p.cursor
    take(p.events)
    covered = undefined
    settle()
    deps.onView()
    return { lines: p.events.map(drawn), more: p.cursor !== null, epoch: p.epoch }
  }
  const before = async (pos: number, limit: number): Promise<PairPage> => {
    const older = (): SoulLine[] => [...held.values()].filter(l => l.pos < pos).sort((a, b) => a.pos - b.pos)
    if (older().length === 0 && cursor !== null) {
      const at = epoch
      const p = (await call<SoulPage>(REQ.read, { cursor, limit: Math.min(limit, PAGE_MAX) }, false)) ?? { events: [], cursor, epoch, degraded: true }
      if (p.epoch !== at || epoch !== at) return { lines: [], more: false }
      if (p.degraded && p.events.length === 0) throw new Error(T.degraded)
      cursor = p.cursor
      take(p.events)
    }
    const lines = older()
    return { lines: lines.slice(-limit).map(drawn), more: lines.length > limit || cursor !== null, ...(epoch !== undefined ? { epoch } : {}) }
  }
  const readAnew = (degraded = false): void => { askedAnew = true; tellReset(degraded) }

  const act = async (args: Record<string, unknown>): Promise<string | undefined> => {
    try {
      const r = await call<ChatResult>(REQ.answer, args, false)
      if (!r) return T.unanswered
      return r.ok ? r.warning : r.message
    } catch (e) { return `${T.unanswered} ${(e as Error).message}`.trim() }
  }
  const replace = async (next: Promise<SoulChatView>): Promise<void> => {
    const v = await next
    if (closed) return
    held = new Map()
    setView(v)
    readAnew()
  }

  return {
    id: chat,
    other: { id: chat, name: () => folderName(kept.folder), apart: true },
    degradedText: T.degraded,
    words: { loading: T.loading, start: T.start, empty: T.empty, failed: T.failed, when: T.when },
    ...(deps.places ? { places: deps.places } : {}),
    open: async () => { await openChat(); return {} },
    newest,
    before,
    say: async text => {
      if (view?.state !== 'ready') throw new Error(view?.state === 'failed' ? view.reason ?? T.downReason : T.notReady)
      let r: ChatSent | undefined
      try { r = await call<ChatSent>(REQ.send, { text }, false) } catch (e) { throw new Error(`${T.unsent} ${(e as Error).message}`) }
      if (!r) throw new Error(T.wasGone)
      if (!r.ok) throw new Error(r.reason === 'not-ready' ? T.notReady : r.message)
    },
    onLines: l => listen(on.lines, l),
    onReset: l => listen(on.reset, l),
    card: {
      now: cardNow,
      onDidChange: l => listen(on.card, l),
      answer: (choice, id) => act({ id, choice }),
      reply: (answers: PairAnswer[], id) => act({ id, answers }),
      talk: id => act({ id, choice: 'talk' }),
    },
    thinking: {
      is: () => view?.state === 'ready' && (view.turn !== undefined || view.card.state === 'busy'),
      words: () => workWords(view?.turn?.tool),
      onDidChange: l => listen(on.work, l),
    },
    controls: {
      read: async () => controlsNow().map(c => ({ ...c, options: [...c.options] })),
      set: async (id, value) => controlResultOf((await call<ChatResult>(REQ.control, { id, value }, true))!),
      onDidChange: l => listen(on.controls, l),
    },
    commands: () => (view?.commands ?? []).map(name => ({ name, hint: COMMAND_HINTS[name] ?? '' })),
    interrupt: async () => (await call<{ state: string; reason?: string }>(REQ.interrupt, {}, false)) ?? { state: 'not-busy' },
    // The view goes when the tab moves or its window reloads, and the conversation goes on: closing it is chat-pane.ts's.
    close: () => { closed = true },

    view: () => view,
    params: () => kept,
    hasLines: () => held.size > 0,
    acts: () => handActsOf(held.values()),
    linesEvent: p => {
      if (closed || !Array.isArray(p.events)) return
      if (p.epoch !== epoch) {
        // Of a conversation this view has not read yet: its page brings them.
        if (!askedAnew) readAnew()
        return
      }
      const events = p.events as SoulLine[]
      take(events)
      const changed = settle().filter(c => !events.some(l => l.pos === c.pos))
      tellLines([...changed, ...events.map(drawn)])
    },
    viewEvent: v => { if (!closed) setView(v) },
    resetEvent: p => { if (!closed) readAnew(p.degraded === true && view?.state === 'ready') },
    reconnect: () => {
      if (closed || view === undefined) return // never opened: the first read does it
      void openChat().then(() => { if (!closed) readAnew() }, () => { /* the next connection tries again */ })
    },
    resume: c => {
      const settings = c ? { ...(c.model ? { model: c.model } : {}), ...(c.effort ? { effort: c.effort } : {}), ...(c.mode ? { mode: c.mode } : {}) } : {}
      const asked = async (): Promise<SoulChatView> => {
        try { return await deps.request<SoulChatView>(REQ.resume, { chat, ...(c ? { sessionId: c.id } : {}), ...settings }) } catch (e) {
          if (!isUnknown(e)) throw e
          return deps.request<SoulChatView>(REQ.open, { chat, ...kept, ...(c ? { sessionId: c.id } : {}), ...settings })
        }
      }
      return replace(asked())
    },
    fresh: () => replace((async () => {
      await deps.request(REQ.close, { chat })
      const { sessionId: _gone, ...rest } = kept
      kept = rest
      return deps.request<SoulChatView>(REQ.open, { chat, ...rest })
    })()),
    conversations: async at => (await call<ConversationsPage>(REQ.conversations, { ...(at ? { cursor: at } : {}) }, true))!,
  }
}
