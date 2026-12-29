// The Direto as a conversation of two (channels/renderer/pair.ts): the agent's transcript over the `direct.*` requests, for the
// channel's view to be its screen. The same source serves the PC (the daemon's requests, direct.ts) and the phone (the portal's
// lines, remote/web/src/direct-afar.ts): each gives its own `request`. No DOM.
//
// The lines carry the transcript's `pos` (offset × POS_PER_LINE + n, stamped by the reader): an older page is read from the
// offset of the first line held. A refusal of `direct.send` rejects with its words, and the box keeps the text.
import { refusalText, type FileRefusal } from '../../channels/attachments.ts'
import type { PairAnswer, PairAsk, PairCard, PairControl, PairControlChange, PairControlResult, PairDisposable, PairKeys, PairLine, PairPage, PairSource } from '../../channels/renderer/pair.ts'
import { cardOf, itemOf, type CardState, type NoteKind } from './direct-model.ts'
import { DIRECT_TEXT as T } from './texts.ts'

/**
 * The reader's `pos` per transcript line (src/agents/direct-log-parse.ts POS_PER_LINE, the daemon's code, which the web's bundle
 * may not pull; a unit test holds the two equal): `pos / POS_PER_LINE` is the offset of the line, an older page's cursor.
 */
export const POS_PER_LINE = 1024

export const DIRECT_REQ = { open: 'direct.open', close: 'direct.close', read: 'direct.read', card: 'direct.card', send: 'direct.send', answer: 'direct.answer', keys: 'direct.keys', reply: 'direct.reply', interrupt: 'direct.interrupt', controls: 'direct.controls', control: 'direct.control' } as const

/** Counters of the Direto's requests, read by the tests (`ui.test.expose`). */
export const directStats = { pagesRead: 0, opens: 0, closes: 0 }

/** The channel id of an agent's Direto in the channel's view. */
export const directChannelId = (slot: string): string => `direct:${slot}`

export interface DirectDeps {
  /** Opening this one made the house let another go: that one hears nothing more until it is opened again. */
  released?(slot: string): void
  /** A request of the Direto by its name (DIRECT_REQ), answered as the daemon answers it. */
  request<T>(name: string, args: Record<string, unknown>): Promise<T>
  /** The agent's name now. */
  name(): string
  back?: { label: string; run(): void }
  thinking?: PairSource['thinking']
  /** The conversation offers "Interromper" (`direct.interrupt`, the app's daemon only). Absent: not offered (the phone). */
  interrupts?: boolean
  /** The conversation offers the agent's settings by the box (`direct.controls`/`direct.control`, the app's daemon only). Absent: none (the phone). */
  controls?: boolean
  /** A question answered with keys can be answered here (`direct.keys`, the app's daemon only). Absent: shown, with no keys (the phone). */
  keys?: boolean
  /** The agent's questions can be answered all at once (`direct.reply`, the app's daemon only). Absent: the screen's card (the phone). */
  replies?: boolean
}

export interface DirectSource extends PairSource {
  readonly slot: string
  /** `direct.events` of this slot. */
  feed(events: readonly unknown[]): void
  /** `direct.card` of this slot. */
  cardEvent(card: unknown): void
  /** `direct.control` of this slot: what came of a change of a setting that waited on a question. */
  controlEvent(change: unknown): void
  /** `direct.reset` of this slot (another session, /clear). */
  reset(degraded: boolean): void
  /**
   * The connection to tetherd came back, or the house had let this Direto go: open again, then read again. `failed`: the
   * open did not happen, so nothing follows it.
   */
  reconnect(failed?: () => void): void
  probe(): { slot: string; loaded: boolean; degraded: boolean; card: CardState['state']; note: NoteKind | undefined }
}

/** An event of the service as a line of the conversation; undefined without a `pos` or a known kind. */
export function pairLineOf(raw: unknown): PairLine | undefined {
  const e = itemOf(raw)
  const pos = (raw as { pos?: unknown } | null)?.pos
  if (!e || typeof pos !== 'number' || !Number.isSafeInteger(pos) || pos < 0) return undefined
  const base = { pos, id: e.id, text: e.text, ...(e.at ? { at: e.at } : {}), ...(e.detail ? { detail: e.detail } : {}) }
  if (e.kind === 'me') return { ...base, who: 'me' }
  if (e.kind === 'activity') return { ...base, who: 'activity' }
  return { ...base, who: 'them', ...(e.kind === 'ask' ? { ask: true as const } : {}) }
}

const FILE_REFUSALS: ReadonlySet<string> = new Set<FileRefusal>(['secret-file', 'too-large', 'is-folder', 'not-found', 'too-many', 'copy-failed'])

/** The words of a refusal of `direct.send`; `file`: the name of the file a file's refusal is about. */
export function sendRefusal(reason: string, file = ''): { kind: NoteKind; words: string } {
  if (reason === 'with-user' || reason === 'busy' || reason === 'unsent' || reason === 'unsupported') return { kind: reason, words: T.note[reason] }
  if (reason === 'command-at-pc' || reason === 'waits-at-pc' || reason === 'left-at-pc') return { kind: 'failed', words: T.note[reason] }
  // A file refused by the daemon (the box checks first, so rarely): the channel's words for it.
  if (FILE_REFUSALS.has(reason)) { const t = refusalText(reason as FileRefusal, file); return { kind: 'failed', words: `${t.lead} ${t.rest}` } }
  return { kind: 'failed', words: T.note.failed(reason) }
}

/** The words of a refusal of an answer or of a key; the question stays, and the one there now is read again. */
export function answerRefusal(reason: string): { kind: NoteKind; words: string } {
  switch (reason) {
    case 'no-request': return { kind: 'no-request', words: T.note['no-request'] }
    case 'with-user': return { kind: 'answer-with-user', words: T.note['answer-with-user'] }
    case 'changed': return { kind: 'changed', words: T.note.changed }
    case 'busy': return { kind: 'busy', words: T.note['answer-busy'] }
    case 'unsupported': return { kind: 'unsupported', words: T.note['answer-unsupported'] }
    case 'at-pc': return { kind: 'failed', words: T.note['at-pc'] }
    default: return { kind: 'failed', words: T.note.failed(reason) }
  }
}

/** The words of a refusal of `direct.reply`: an answer the agent did not take, or cannot take, is given at its terminal. */
export function replyRefusal(reason: string): { kind: NoteKind; words: string } {
  if (reason === 'unsent') return { kind: 'unsent', words: T.note['reply-unsent'] }
  if (reason === 'bad-request') return { kind: 'failed', words: T.note['reply-bad'] }
  return answerRefusal(reason)
}

/** The text of the transcript's `ask` line of these questions (src/agents/direct-log-claude.ts). */
const lineTextOf = (ask: PairAsk): string => ask.questions.map(q => q.question).join('\n').trim()

const PAGE_MAX = 200

export function directSource(slot: string, deps: DirectDeps): DirectSource {
  const lineListeners = new Set<(lines: PairLine[]) => void>()
  const resetListeners = new Set<(degraded: boolean) => void>()
  const cardListeners = new Set<() => void>()
  const controlListeners = new Set<(change: PairControlChange) => void>()
  let card: CardState = { state: 'none' }
  let opened = false
  let closed = false
  let loaded = false
  let degraded = false
  let note: NoteKind | undefined
  const listen = <T>(set: Set<T>, l: T): PairDisposable => { set.add(l); return { dispose: () => { set.delete(l) } } }
  // Never twice: while the card draws the agent's questions, or its plan, the transcript's line of that same request is covered.
  /** The `ask` lines seen, by `pos`. */
  const asks = new Map<number, PairLine>()
  /** The newest speech seen: an `ask` line older than it is a question of before. */
  let spoke = -1
  let covered: { ask: string; pos: number } | undefined
  const mark = (l: PairLine): PairLine => (l.pos === covered?.pos ? { ...l, covered: true } : l)
  const learn = (lines: readonly PairLine[]): void => {
    for (const l of lines) {
      if (l.ask) asks.set(l.pos, l)
      else if (l.who !== 'activity') spoke = Math.max(spoke, l.pos)
    }
  }
  /** The request the card draws now: its name while it stays, and the words of its `ask` line. */
  const drawnAsk = (): { key: string; text: string } | undefined => {
    if (card.state === 'none') return undefined
    const { title, ask } = card.card
    // The plan's card is known by its title, which is the line's words: with or without the hook's plan, here or from afar.
    if (title === T.planAsks) return { key: 'plan', text: title }
    return deps.replies && ask && ask.questions.length > 0 ? { key: ask.id, text: lineTextOf(ask) } : undefined
  }
  /** Chooses the covered line again; returns the lines that changed, as they are now. */
  const recover = (): PairLine[] => {
    const ask = drawnAsk()
    let pos: number | undefined
    if (ask) {
      for (const l of asks.values()) if (l.pos > spoke && l.pos > (pos ?? -1) && l.text.trim() === ask.text) pos = l.pos
      // Once covered it stays so while its request is open, whatever is said after it.
      if (pos === undefined && covered?.ask === ask.key) pos = covered.pos
    }
    const before = covered?.pos
    covered = ask && pos !== undefined ? { ask: ask.key, pos } : undefined
    if (before === covered?.pos) return []
    return [before, covered?.pos].flatMap(p => { const l = p === undefined ? undefined : asks.get(p); return l ? [mark(l)] : [] })
  }
  const tellLines = (lines: PairLine[]): void => { if (lines.length > 0) for (const l of [...lineListeners]) l(lines) }
  /** Lines just read, as they are to be shown; `changed`: lines held from before that are covered or uncovered by them. */
  const take = (lines: PairLine[]): { lines: PairLine[]; changed: PairLine[] } => {
    learn(lines)
    const changed = recover().filter(c => !lines.some(l => l.pos === c.pos))
    return { lines: lines.map(mark), changed }
  }
  const setCard = (raw: unknown): void => {
    card = cardOf(raw)
    tellLines(recover())
    for (const l of [...cardListeners]) l()
  }
  const readCard = async (): Promise<void> => { const c = await deps.request<unknown>(DIRECT_REQ.card, { slot }); if (!closed) setCard(c) }
  const page = async (cursor: string | undefined, limit: number): Promise<PairPage> => {
    directStats.pagesRead++
    const r = await deps.request<{ events?: unknown[]; cursor?: string | null; epoch?: string }>(DIRECT_REQ.read, { slot, limit: Math.min(limit, PAGE_MAX), ...(cursor !== undefined ? { cursor } : {}) })
    const lines = (r.events ?? []).flatMap(e => { const l = pairLineOf(e); return l ? [l] : [] })
    const taken = take(lines)
    tellLines(taken.changed)
    return { lines: taken.lines, more: typeof r.cursor === 'string', ...(typeof r.epoch === 'string' ? { epoch: r.epoch } : {}) }
  }
  const open = async (): Promise<{ degraded?: boolean }> => {
    directStats.opens++
    const asked = deps.request<{ degraded?: boolean; released?: unknown }>(DIRECT_REQ.open, { slot })
    // Owed from the moment it is asked: a close while the answer is on its way leaves right behind it, in order, and never
    // after an open that a later view of this slot asked (the house holds one per device, whoever asked).
    opened = true
    let o: Awaited<typeof asked>
    try { o = await asked } catch (e) { opened = false; throw e }
    if (typeof o?.released === 'string') deps.released?.(o.released)
    if (closed) return {}
    degraded = o?.degraded === true
    // The agent may ask before there is a conversation (login, theme, a new MCP server), or where it cannot be read.
    void readCard().catch(() => { /* the feed's card event still comes */ })
    return { degraded }
  }
  const closeNow = (): void => {
    if (!opened) return
    opened = false
    directStats.closes++
    void deps.request(DIRECT_REQ.close, { slot }).catch(() => { /* tetherd away: it forgot the reader already */ })
  }
  const cardNow = (): PairCard | undefined => {
    if (card.state === 'none') return undefined
    const { id, title, text, options, view, ask } = card.card
    return { id, kind: T.card[card.state], title: title || (card.state === 'screen' ? T.card.screenTitle : T.card[card.state]), ...(text ? { text } : {}), options, ...(view ? { view } : {}), ...(view && card.state === 'screen' ? { net: true } : {}), ...(ask && deps.replies ? { ask } : {}), ...(ask?.changes !== undefined ? { markdown: true as const } : {}) }
  }
  /** Types for the question `id` and reads what the screen asks then (the next one, or none), whatever the answer was. */
  const act = async (name: string, args: Record<string, unknown>, refused = answerRefusal): Promise<string | undefined> => {
    let words: string | undefined
    try {
      const r = await deps.request<{ ok?: boolean; reason?: string }>(name, { slot, ...args })
      const refusal = r?.ok ? undefined : refused(r?.reason ?? 'failed')
      note = refusal?.kind
      words = refusal?.words
    } catch (e) { note = 'failed'; words = T.note.failed((e as Error).message) }
    await readCard().catch(() => { /* the feed's card event still comes */ })
    return words
  }

  return {
    slot,
    id: directChannelId(slot),
    other: { id: slot, name: () => deps.name() },
    degradedText: T.degraded,
    // The Direto's own words in the channel's view, where a channel's would be wrong.
    words: { loading: T.loading, start: T.start, empty: T.empty, failed: T.failed, when: T.when },
    ...(deps.back ? { back: deps.back } : {}),
    ...(deps.thinking ? { thinking: deps.thinking } : {}),
    ...(deps.interrupts ? { interrupt: () => deps.request<{ state: string; reason?: string }>(DIRECT_REQ.interrupt, { slot }) } : {}),
    ...(deps.controls ? {
      controls: {
        read: async () => { const r = await deps.request<{ controls?: PairControl[] }>(DIRECT_REQ.controls, { slot }); return Array.isArray(r?.controls) ? r.controls : [] },
        set: (id: string, value: string | boolean) => deps.request<PairControlResult>(DIRECT_REQ.control, { slot, id, value }),
        onChange: (l: (change: PairControlChange) => void) => listen(controlListeners, l),
      },
    } : {}),
    open,
    newest: async limit => { const p = await page(undefined, limit); loaded = true; return p },
    before: (pos, limit) => page(String(Math.floor(pos / POS_PER_LINE)), limit),
    say: async (text, files) => {
      let r: { ok?: boolean; reason?: string; file?: string }
      // The files go as the box gives them ({ path, name }): the daemon copies them and types their paths after the text.
      const attached = files?.length ? { files: files.map(f => ({ path: f.path, ...(f.name ? { name: f.name } : {}) })) } : {}
      try { r = await deps.request<{ ok?: boolean; reason?: string; file?: string }>(DIRECT_REQ.send, { slot, text, ...attached }) } catch (e) {
        note = 'failed'
        throw new Error(T.note.failed((e as Error).message))
      }
      if (r?.ok) { note = undefined; return }
      const refusal = sendRefusal(r?.reason ?? 'failed', r?.file)
      note = refusal.kind
      throw new Error(refusal.words)
    },
    onLines: l => listen(lineListeners, l),
    onReset: l => listen(resetListeners, l),
    card: {
      now: cardNow,
      onDidChange: l => listen(cardListeners, l),
      answer: (choice, id) => act(DIRECT_REQ.answer, { choice, id }),
      ...(deps.keys ? { keys: (input: PairKeys, id: string) => act(DIRECT_REQ.keys, { ...input, id }) } : {}),
      ...(deps.replies ? { reply: (answers: PairAnswer[], askId: string) => act(DIRECT_REQ.reply, { ask: askId, answers }, replyRefusal) } : {}),
    },
    close: () => { closed = true; closeNow() },
    feed: events => {
      if (closed) return
      const lines = events.flatMap(e => { const l = pairLineOf(e); return l ? [l] : [] })
      const taken = take(lines)
      tellLines([...taken.changed, ...taken.lines])
    },
    cardEvent: raw => { if (!closed) setCard(raw) },
    controlEvent: raw => {
      const c = raw as { id?: unknown; state?: unknown; reason?: unknown } | null
      if (closed || !c || typeof c.id !== 'string' || typeof c.state !== 'string') return
      for (const l of [...controlListeners]) l({ id: c.id, state: c.state, ...(typeof c.reason === 'string' ? { reason: c.reason } : {}) })
    },
    reset: d => {
      degraded = d
      loaded = false
      asks.clear()
      spoke = -1
      covered = undefined
      // The question is the screen's, not the conversation's: the one held goes, and the screen says whether it still stands.
      if (card.state !== 'none') setCard(undefined)
      if (!closed) void readCard().catch(() => { /* the feed's card event still comes */ })
      for (const l of [...resetListeners]) l(d)
    },
    reconnect: failed => {
      if (closed) return
      opened = false
      // A failure is left to the next connection, or to who asked.
      void open().then(o => { if (!closed) { loaded = false; for (const l of [...resetListeners]) l(o.degraded === true) } }, () => { if (!closed) failed?.() })
    },
    probe: () => ({ slot, loaded, degraded, card: card.state, note }),
  }
}
