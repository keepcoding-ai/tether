// The Direto as a conversation of two (channels/renderer/pair.ts): the agent's transcript over the `direct.*` requests, for the
// channel's view to be its screen. The same source serves the PC (the daemon's requests, direct.ts) and the phone (the portal's
// lines, remote/web/src/direct-afar.ts): each gives its own `request`. No DOM.
//
// The lines carry the transcript's `pos` (offset × POS_PER_LINE + n, stamped by the reader): an older page is read from the
// offset of the first line held. A refusal of `direct.send` rejects with its words, and the box keeps the text.
import { refusalText, type FileRefusal } from '../../channels/attachments.ts'
import type { PairCard, PairControl, PairControlResult, PairDisposable, PairLine, PairPage, PairSource } from '../../channels/renderer/pair.ts'
import { cardOf, itemOf, type CardState, type NoteKind } from './direct-model.ts'
import { DIRECT_TEXT as T } from './texts.ts'

/**
 * The reader's `pos` per transcript line (src/agents/direct-log-parse.ts POS_PER_LINE, the daemon's code, which the web's bundle
 * may not pull; a unit test holds the two equal): `pos / POS_PER_LINE` is the offset of the line, an older page's cursor.
 */
export const POS_PER_LINE = 1024

export const DIRECT_REQ = { open: 'direct.open', close: 'direct.close', read: 'direct.read', card: 'direct.card', send: 'direct.send', answer: 'direct.answer', interrupt: 'direct.interrupt', controls: 'direct.controls', control: 'direct.control' } as const

/** Counters of the Direto's requests, read by the tests (`ui.test.expose`). */
export const directStats = { pagesRead: 0, opens: 0, closes: 0 }

/** The channel id of an agent's Direto in the channel's view. */
export const directChannelId = (slot: string): string => `direct:${slot}`

export interface DirectDeps {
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
}

export interface DirectSource extends PairSource {
  readonly slot: string
  /** `direct.events` of this slot. */
  feed(events: readonly unknown[]): void
  /** `direct.card` of this slot. */
  cardEvent(card: unknown): void
  /** `direct.reset` of this slot (another session, /clear). */
  reset(degraded: boolean): void
  /** The connection to tetherd came back: it forgot this Direto; open again, then read again. */
  reconnect(): void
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
  // A file refused by the daemon (the box checks first, so rarely): the channel's words for it.
  if (FILE_REFUSALS.has(reason)) { const t = refusalText(reason as FileRefusal, file); return { kind: 'failed', words: `${t.lead} ${t.rest}` } }
  return { kind: 'failed', words: T.note.failed(reason) }
}

const PAGE_MAX = 200

export function directSource(slot: string, deps: DirectDeps): DirectSource {
  const lineListeners = new Set<(lines: PairLine[]) => void>()
  const resetListeners = new Set<(degraded: boolean) => void>()
  const cardListeners = new Set<() => void>()
  let card: CardState = { state: 'none' }
  let opened = false
  let closed = false
  let loaded = false
  let degraded = false
  let note: NoteKind | undefined
  const listen = <T>(set: Set<T>, l: T): PairDisposable => { set.add(l); return { dispose: () => { set.delete(l) } } }
  const setCard = (raw: unknown): void => { card = cardOf(raw); for (const l of [...cardListeners]) l() }
  const readCard = async (): Promise<void> => { const c = await deps.request<unknown>(DIRECT_REQ.card, { slot }); if (!closed) setCard(c) }
  const page = async (cursor: string | undefined, limit: number): Promise<PairPage> => {
    directStats.pagesRead++
    const r = await deps.request<{ events?: unknown[]; cursor?: string | null; epoch?: string }>(DIRECT_REQ.read, { slot, limit: Math.min(limit, PAGE_MAX), ...(cursor !== undefined ? { cursor } : {}) })
    const lines = (r.events ?? []).flatMap(e => { const l = pairLineOf(e); return l ? [l] : [] })
    return { lines, more: typeof r.cursor === 'string', ...(typeof r.epoch === 'string' ? { epoch: r.epoch } : {}) }
  }
  const open = async (): Promise<{ degraded?: boolean }> => {
    directStats.opens++
    const o = await deps.request<{ degraded?: boolean }>(DIRECT_REQ.open, { slot })
    opened = true
    if (closed) { closeNow(); return {} }
    degraded = o?.degraded === true
    if (!degraded) void readCard().catch(() => { /* the feed's card event still comes */ })
    return { degraded }
  }
  const closeNow = (): void => {
    if (!opened) return
    opened = false
    directStats.closes++
    void deps.request(DIRECT_REQ.close, { slot }).catch(() => { /* tetherd away: it forgot the reader already */ })
  }
  const cardNow = (): PairCard | undefined => card.state === 'none'
    ? undefined
    : { kind: T.card[card.state], title: card.card.title || T.card[card.state], ...(card.card.text ? { text: card.card.text } : {}), options: card.card.options }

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
      answer: async choice => {
        let words: string | undefined
        try {
          const r = await deps.request<{ ok?: boolean; reason?: string }>(DIRECT_REQ.answer, { slot, choice })
          if (!r?.ok) {
            const reason = r?.reason ?? 'failed'
            words = reason === 'no-request' ? T.note['no-request'] : reason === 'with-user' ? T.note['answer-with-user'] : T.note.failed(reason)
          }
        } catch (e) { words = T.note.failed((e as Error).message) }
        // What the screen asks now (the next card, or none) is read again, whatever the answer was.
        await readCard().catch(() => { /* the feed's card event still comes */ })
        return words
      },
    },
    close: () => { closed = true; closeNow() },
    feed: events => {
      if (closed) return
      const lines = events.flatMap(e => { const l = pairLineOf(e); return l ? [l] : [] })
      if (lines.length > 0) for (const l of [...lineListeners]) l(lines)
    },
    cardEvent: raw => { if (!closed) setCard(raw) },
    reset: d => {
      degraded = d
      loaded = false
      if (card.state !== 'none') setCard(undefined)
      for (const l of [...resetListeners]) l(d)
    },
    reconnect: () => {
      if (closed) return
      opened = false
      void open().then(o => { if (!closed) { loaded = false; for (const l of [...resetListeners]) l(o.degraded === true) } }, () => { /* the next connection tries again */ })
    },
    probe: () => ({ slot, loaded, degraded, card: card.state, note }),
  }
}
