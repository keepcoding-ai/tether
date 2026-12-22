// The Direto's face as data (tether de bolso, the PC face; the service is daemon/direct.ts): the events loaded so far in
// chronological order, one per id (a reply the agent writes over several transcript lines comes again under the same id, grown:
// it replaces the one loaded, in its place); the cursor that walks back; the card the screen asks now; the draft and the short
// note under the box. Pure: no `ui`, no DOM. The Direto draws these events through the ChannelPane (pairHost).

import type { PairAsk, PairQuestion } from '../../channels/renderer/pair.ts'

export type DirectKind = 'me' | 'agent' | 'activity' | 'ask'

/** An event as the face uses it; unknown fields of the service are dropped. */
export interface DirectItem { id: string; kind: DirectKind; text: string; at?: string; detail?: string }

/** A part of the agent's screen as it is, answered with keys; `keys`: the ones it names, with what it says they do. */
export interface DirectScreenView { rows: string[]; keys: { key: string; does: string }[] }
/** The question as the person reads it (in her language when the conductor knows it); `id` names it in the answer. */
export interface DirectCardView { id: string; title: string; text: string; options: { id: string; label: string }[]; view?: DirectScreenView; /** The agent's questions as its hook reported them. */ ask?: PairAsk }
/**
 * What the screen asks now: a card waits for an answer, or nothing does ('none' covers busy, idle and unknown). 'screen': a screen
 * nobody knows, shown as it is.
 */
export type CardState = { state: 'none' } | { state: 'permission' | 'question' | 'dialog' | 'screen'; card: DirectCardView }

export type NoteKind = 'with-user' | 'busy' | 'unsent' | 'unsupported' | 'failed' | 'no-request' | 'answer-with-user' | 'changed'
export interface Note { kind: NoteKind; detail?: string }

export type SendResult = { ok: true } | { ok: false; reason: string }
export type AnswerResult = { ok: true } | { ok: false; reason: string }

const KINDS: ReadonlySet<string> = new Set<DirectKind>(['me', 'agent', 'activity', 'ask'])

/** An event of the service as a DirectItem; undefined when it is not one (no id, unknown kind). Unknown fields are ignored. */
export function itemOf(raw: unknown): DirectItem | undefined {
  const o = raw as { id?: unknown; kind?: unknown; text?: unknown; at?: unknown; detail?: unknown } | null
  if (!o || typeof o !== 'object' || typeof o.id !== 'string' || typeof o.kind !== 'string' || !KINDS.has(o.kind)) return undefined
  return {
    id: o.id, kind: o.kind as DirectKind, text: typeof o.text === 'string' ? o.text : '',
    ...(typeof o.at === 'string' ? { at: o.at } : {}),
    ...(typeof o.detail === 'string' && o.detail !== '' ? { detail: o.detail } : {}),
  }
}

/** The card of `direct.card` (or of its event) as a CardState: a card only with a title or options to answer. */
export function cardOf(raw: unknown): CardState {
  const o = raw as { state?: unknown; id?: unknown; view?: unknown; card?: { title?: unknown; text?: unknown; options?: unknown; said?: unknown; view?: unknown; ask?: unknown } } | null
  if (!o) return { state: 'none' }
  const id = typeof o.id === 'string' ? o.id : ''
  if (o.state === 'unknown') {
    const view = viewOf(o.view)
    return view && id ? { state: 'screen', card: { id, title: '', text: '', options: [], view } } : { state: 'none' }
  }
  if ((o.state !== 'permission' && o.state !== 'question' && o.state !== 'dialog') || !o.card) return { state: 'none' }
  const said = o.card.said && typeof o.card.said === 'object' ? o.card.said as { title?: unknown; text?: unknown; options?: unknown } : undefined
  const from = said ?? o.card
  const view = viewOf(o.card.view)
  const ask = askOf(o.card.ask)
  return { state: o.state, card: { id, title: typeof from.title === 'string' ? from.title : '', text: typeof from.text === 'string' ? from.text : '', options: optionsOf(from.options), ...(view ? { view } : {}), ...(ask ? { ask } : {}) } }
}

const optionsOf = (raw: unknown): DirectCardView['options'] => Array.isArray(raw)
  ? (raw as { id?: unknown; label?: unknown }[]).filter(x => x && typeof x.id === 'string').map(x => ({ id: String(x.id), label: typeof x.label === 'string' ? x.label : String(x.id) }))
  : []

/** `card.ask`, whole or not at all: an answer goes by the indexes, so a question or an option may not be dropped. */
function askOf(raw: unknown): PairAsk | undefined {
  const a = raw as { id?: unknown; questions?: unknown; changes?: unknown } | null | undefined
  if (!a || typeof a.id !== 'string' || a.id === '' || !Array.isArray(a.questions)) return undefined
  const changes = typeof a.changes === 'string' && a.changes !== '' ? a.changes : undefined
  if (a.questions.length === 0 && changes === undefined) return undefined
  const questions: PairQuestion[] = []
  for (const q of a.questions as ({ question?: unknown; header?: unknown; options?: unknown; multiSelect?: unknown } | null)[]) {
    if (!q || typeof q.question !== 'string' || q.question === '' || !Array.isArray(q.options)) return undefined
    const options: PairQuestion['options'] = []
    for (const o of q.options as ({ label?: unknown; description?: unknown } | null)[]) {
      if (!o || typeof o.label !== 'string') return undefined
      options.push({ label: o.label, ...(typeof o.description === 'string' && o.description !== '' ? { description: o.description } : {}) })
    }
    questions.push({ question: q.question, header: typeof q.header === 'string' ? q.header : '', options, multiSelect: q.multiSelect === true })
  }
  return { id: a.id, questions, ...(changes !== undefined ? { changes } : {}) }
}

function viewOf(raw: unknown): DirectScreenView | undefined {
  const v = raw as { rows?: unknown; keys?: unknown } | null | undefined
  if (!v || !Array.isArray(v.rows)) return undefined
  const keys = Array.isArray(v.keys) ? (v.keys as { key?: unknown; does?: unknown }[]).filter(k => k && typeof k.key === 'string').map(k => ({ key: String(k.key), does: typeof k.does === 'string' ? k.does : '' })) : []
  return { rows: v.rows.filter((r): r is string => typeof r === 'string'), keys }
}

/** A notes's key for a refusal of `direct.send` (the text stays as a draft in every one of them). */
function sendNote(reason: string): Note {
  if (reason === 'with-user' || reason === 'busy' || reason === 'unsent' || reason === 'unsupported') return { kind: reason }
  return { kind: 'failed', detail: reason }
}

export class DirectModel {
  /** Chronological; every id once. */
  readonly items: DirectItem[] = []
  private readonly ids = new Set<string>()
  /** undefined: no page read yet; null: the start of the conversation was reached; else the cursor of the next older page. */
  cursor: string | null | undefined
  degraded = false
  card: CardState = { state: 'none' }
  draft = ''
  note: Note | undefined
  /** Feed events that came before the first page (the face opens first, then reads): merged after it. */
  private early: DirectItem[] = []
  /** Where each id is in `items`; rebuilt when items are prepended (a page back), kept on appends. */
  private readonly at = new Map<string, number>()

  get loaded(): boolean { return this.cursor !== undefined }
  get atStart(): boolean { return this.cursor === null }
  has(id: string): boolean { return this.ids.has(id) }

  /** The newest page (on open and after a reset): it replaces what was loaded; feed events that came early follow it (or update it). */
  page(events: readonly unknown[], cursor: string | null, degraded: boolean): void {
    this.clear()
    this.degraded = degraded
    this.cursor = cursor
    this.push(events)
    const early = this.early
    this.early = []
    for (const e of early) this.put(e)
  }

  /** An older page: prepended, minus what is already here. Returns how many items came. */
  older(events: readonly unknown[], cursor: string | null): number {
    this.cursor = cursor
    const fresh: DirectItem[] = []
    for (const raw of events) {
      const e = itemOf(raw)
      if (!e || this.ids.has(e.id) || fresh.some(f => f.id === e.id)) continue
      fresh.push(e)
    }
    for (const e of fresh) this.ids.add(e.id)
    this.items.unshift(...fresh)
    if (fresh.length > 0) this.reindex()
    return fresh.length
  }

  /**
   * Events of the feed: a new id is appended; a known id replaces the event in its place when it differs (a reply that grew,
   * or a line of the page sent again, which then changes nothing). Before the first page they wait (the last of an id wins).
   */
  feed(events: readonly unknown[]): { added: DirectItem[]; updated: DirectItem[] } {
    const added: DirectItem[] = []
    const updated: DirectItem[] = []
    for (const raw of events) {
      const e = itemOf(raw)
      if (!e) continue
      if (!this.loaded) {
        const i = this.early.findIndex(x => x.id === e.id)
        if (i >= 0) this.early[i] = e; else this.early.push(e)
        continue
      }
      const r = this.put(e)
      if (r === 'added') added.push(e)
      else if (r === 'updated' && !added.some(x => x.id === e.id)) { const j = updated.findIndex(x => x.id === e.id); if (j >= 0) updated[j] = e; else updated.push(e) }
      else if (r === 'updated') added[added.findIndex(x => x.id === e.id)] = e
    }
    return { added, updated }
  }

  /** The index of an event in `items` (undefined: not loaded). */
  indexOf(id: string): number | undefined { return this.at.get(id) }

  /** The conversation changed file (`direct.reset`): what was loaded is gone until the page is read again. */
  reset(degraded: boolean): void {
    this.clear()
    this.early = []
    this.cursor = undefined
    this.degraded = degraded
  }

  setCard(raw: unknown): void { this.card = cardOf(raw) }

  /** The answer of `direct.send` for `text`: sent clears the draft; any refusal keeps the text as the draft, with a note. */
  sent(text: string, r: SendResult): void {
    if (r.ok) { if (this.draft === text) this.draft = ''; this.note = undefined; return }
    this.draft = text
    this.note = sendNote(r.reason)
  }

  /** A send that failed before an answer (the daemon away): the text stays. */
  sendFailed(text: string, message: string): void { this.draft = text; this.note = { kind: 'failed', detail: message } }

  /** The answer of `direct.answer`: `no-request` means the card is gone (read it again); `with-user` keeps the card. */
  answered(r: AnswerResult): void {
    if (r.ok) { this.card = { state: 'none' }; this.note = undefined; return }
    if (r.reason === 'no-request') { this.card = { state: 'none' }; this.note = { kind: 'no-request' }; return }
    this.note = r.reason === 'with-user' ? { kind: 'answer-with-user' } : { kind: 'failed', detail: r.reason }
  }

  private push(events: readonly unknown[]): void { for (const raw of events) { const e = itemOf(raw); if (e) this.put(e) } }

  private clear(): void { this.items.length = 0; this.ids.clear(); this.at.clear() }
  private reindex(): void { this.at.clear(); this.items.forEach((e, i) => this.at.set(e.id, i)) }

  /** Appends a new id; replaces a known one in place when its content differs. */
  private put(e: DirectItem): 'added' | 'updated' | 'same' {
    const i = this.at.get(e.id)
    if (i === undefined) {
      this.ids.add(e.id)
      this.at.set(e.id, this.items.length)
      this.items.push(e)
      return 'added'
    }
    const old = this.items[i]!
    if (old.text === e.text && old.kind === e.kind && old.detail === e.detail && old.at === e.at) return 'same'
    this.items[i] = e
    return 'updated'
  }
}

// ---- the window the face draws -----------------------------------------------------------------------------------------------

/** The face keeps at most this many events in the DOM; a slide moves the window by STEP. */
export const WINDOW_CAP = 150
export const WINDOW_STEP = 50

/** A window `[start, end)` over the items. */
export interface Span { start: number; end: number }

/** The newest `cap` items. */
export function tailSpan(total: number, cap = WINDOW_CAP): Span { return { start: Math.max(0, total - cap), end: total } }

/** `n` items were prepended to the model: the same items keep their place in the window (indexes move by n). */
export function shifted(w: Span, n: number): Span { return { start: w.start + n, end: w.end + n } }

/** The window moved up by `step` (towards older), cut to `cap` at the bottom. */
export function slideUp(w: Span, step = WINDOW_STEP, cap = WINDOW_CAP): Span {
  const start = Math.max(0, w.start - step)
  return { start, end: Math.min(w.end, start + cap) }
}

/** The window moved down by `step` (towards newer), cut to `cap` at the top. */
export function slideDown(w: Span, total: number, step = WINDOW_STEP, cap = WINDOW_CAP): Span {
  const end = Math.min(total, w.end + step)
  return { start: Math.max(w.start, end - cap), end }
}

/** New items at the end: a window that showed the end follows them (cut at the top); one scrolled up stays where it is. */
export function grown(w: Span, before: number, total: number, cap = WINDOW_CAP): Span {
  if (w.end !== before) return w
  return { start: Math.max(w.start, total - cap), end: total }
}
