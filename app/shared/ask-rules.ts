// The facts of the tether's one piece for an agent (or the tether itself) to tell or ask the person something: a notice
// that passes, or a question that waits for an answer, shown as one compact card in the corner (app/renderer/ask-card.ts).
// Several at once make a carousel ‹ n/m ›, never a stack: questions first, then the notices that expire, then the ones that
// never do. A notice's time runs only while it is the card in view and nobody holds it (pointer, focus, the expanded box),
// so three 5 s notices arriving together take 5 s each, one after the other. A question never expires and can always be
// declined, or (from the expanded box) answered with the person's own text: `replied`, which is neither a yes nor a refusal and
// grants nothing. Pure (no DOM, no clock): the card feeds it the elapsed time and draws what it says.

/** daemon → app: the open items of the agents (src/daemon/ask.ts); also the request a connecting app reads them with. */
export const ASK_ITEMS_EVENT = 'ask:items'
/** app → daemon: what became of an item ({@link AskAnswer}). */
export const ASK_ANSWER_REQUEST = 'ask:answer'

/** A notice's life when its sender names none: the same 8 s the toast always had. */
export const DEFAULT_NOTICE_MS = 8000

/** The person's own text as the answer to a question: at most this long (what `person_ask` allows its own body). */
export const ASK_REPLY_MAX = 2000

export type AskKind = 'notice' | 'question'

/** The agent's identity as agent-identity-rules.ts `IdentityInput` takes it (kept structural: this file has no renderer types). */
export interface AskIdentityInput {
  kind: string
  name: string
  seed: string
  emblem?: { name: string; color: string; icon: string } | undefined
  hue?: number | undefined
  type?: 'human' | 'soul' | 'agent' | undefined
}

/** Who speaks: absent, it is the tether itself (its own seal on the card). */
export interface AskAgent {
  identity: AskIdentityInput
  /** The agent's pane: a click on the identity opens it. */
  slotId: string
}

/** One choice of a question (a radio on the card; with no actions, a click on it is the answer). */
export interface AskOption { id: string; label: string }

/** A button of the item. `primary` is the filled one; `hint` is read in the expanded box. */
export interface AskAction { id: string; label: string; primary?: boolean; hint?: string }

/** A field that exists only in the expanded box ("opções avançadas"). Its value goes with the answer or the refusal. */
export type AskField =
  | { id: string; label: string; type: 'select'; choices: AskOption[]; value: string }
  | { id: string; label: string; type: 'check'; value: boolean }
  | { id: string; label: string; type: 'text'; value: string; placeholder?: string }

export interface AskAdvanced {
  /** Plain text (line breaks kept), shown only in the expanded box. */
  details?: string
  options?: AskField[]
}

export interface AskItem {
  id: string
  kind: AskKind
  agent?: AskAgent
  title: string
  body?: string
  options?: AskOption[]
  /** The option chosen at first; absent, the first one. */
  defaultOption?: string
  actions?: AskAction[]
  /** What only the expanded box shows. A notice offers "Ampliar" when it has this; a question always does. */
  advanced?: AskAdvanced
  /** A notice's life: absent → {@link DEFAULT_NOTICE_MS}; null → never expires. A question ignores it (never expires). */
  ttlMs?: number | null
  /**
   * The app's only: the card mirrors a question that lives elsewhere (a pane's request, app/renderer/pane-requests.ts). Its
   * actions are told and the card stays until it is removed; the ways out are its own actions, so there is no "Recusar".
   */
  mirror?: boolean
  /** The app's only: when a mirrored question ends (ms epoch), shown as a countdown. */
  until?: number
}

/**
 * What became of an item. `expired` is a notice's only; `declined` ("Recusar") and `replied` a question's. `replied`: she wrote
 * `text` instead of choosing. It approves nothing and is not a plain refusal: only `answered` may grant.
 */
export type AskOutcomeKind = 'answered' | 'declined' | 'replied' | 'expired' | 'dismissed'

export type AskValues = Record<string, string | boolean>

/** The `ask:answer` request and what the card tells its listeners. */
export interface AskAnswer {
  id: string
  outcome: AskOutcomeKind
  /** The option chosen (a question with options, answered). */
  optionId?: string
  /** The button pressed (answered). */
  actionId?: string
  /** The advanced fields the person changed (answered, declined or replied). */
  values?: AskValues
  /** What the person wrote (replied only): trimmed, never empty, at most {@link ASK_REPLY_MAX}. */
  text?: string
}

/** An agent's item as `ask:items` carries it: the agent's slot, not its identity (the app draws that from the slot). */
export type AskWireItem = Omit<AskItem, 'agent' | 'mirror' | 'until'> & {
  slotId: string
  /** The tether itself asks it for the agent, and the answer grants something (the control of the computer): answered at the PC only. */
  atPc?: true
}

/** The `ask:items` event, and the answer of the `ask:items` request the app makes when it connects. */
export interface AskItemsEvent { items: AskWireItem[] }

// ---------------------------------------------------------------- the carousel

export interface AskEntry {
  item: AskItem
  /** Arrival order: the tie-break inside a rank. */
  seq: number
  /** The life it had; null: never expires. */
  ttlMs: number | null
  /** What is left of it; null: never expires. */
  leftMs: number | null
  /** It came to the front of this one, which comes back into view when it leaves. */
  over?: string
}

export interface AskState {
  /** In carousel order ({@link rankOf}, then arrival). */
  entries: readonly AskEntry[]
  /** The card in view; absent when the carousel is empty. */
  visibleId: string | undefined
  seq: number
}

export const emptyAskState = (): AskState => ({ entries: [], visibleId: undefined, seq: 0 })

/** The life an item gets: a question never expires; a notice takes its own, else the default. */
export function ttlOf(item: AskItem): number | null {
  if (item.kind === 'question') return null
  if (item.ttlMs === null) return null
  return item.ttlMs !== undefined && Number.isFinite(item.ttlMs) && item.ttlMs > 0 ? item.ttlMs : DEFAULT_NOTICE_MS
}

/** 0 a question, 1 a notice that expires, 2 a notice that never does. */
export function rankOf(entry: Pick<AskEntry, 'item' | 'ttlMs'>): 0 | 1 | 2 {
  if (entry.item.kind === 'question') return 0
  return entry.ttlMs === null ? 2 : 1
}

export function orderEntries(entries: readonly AskEntry[]): AskEntry[] {
  return [...entries].sort((a, b) => rankOf(a) - rankOf(b) || a.seq - b.seq)
}

export function visibleEntry(state: AskState): AskEntry | undefined {
  return state.visibleId === undefined ? undefined : state.entries.find(e => e.item.id === state.visibleId)
}

export function visibleIndex(state: AskState): number {
  return state.visibleId === undefined ? -1 : state.entries.findIndex(e => e.item.id === state.visibleId)
}

/** "2/5" while more than one is open; undefined otherwise (the card shows no arrows). */
export function carouselLabel(state: AskState): string | undefined {
  return state.entries.length > 1 ? `${visibleIndex(state) + 1}/${state.entries.length}` : undefined
}

/**
 * Takes an item in. The card in view stays in view (a new arrival never pulls it from under the person); the first one
 * becomes the visible one. An id already open is replaced in place, keeping its arrival and what is left of its time.
 * `front`: it comes into view at once, and the card it covers comes back when it leaves ({@link removeItem}).
 */
export function addItem(state: AskState, item: AskItem, o: { front?: boolean } = {}): AskState {
  const ttlMs = ttlOf(item)
  const old = state.entries.find(e => e.item.id === item.id)
  const covers = o.front && state.visibleId !== undefined && state.visibleId !== item.id
  const over = covers ? state.visibleId : old?.over
  const entry: AskEntry = old
    ? { item, seq: old.seq, ttlMs, leftMs: ttlMs === null ? null : Math.min(ttlMs, old.leftMs ?? ttlMs) }
    : { item, seq: state.seq + 1, ttlMs, leftMs: ttlMs }
  if (over !== undefined) entry.over = over
  const entries = orderEntries([...state.entries.filter(e => e.item.id !== item.id), entry])
  return { entries, visibleId: covers ? item.id : state.visibleId ?? item.id, seq: old ? state.seq : state.seq + 1 }
}

/**
 * Takes an item out. When it was the one in view, the one it covered comes back; else the one now at its place shows (the last
 * when it was the last). Whoever covered the one that left covers what that one covered.
 */
export function removeItem(state: AskState, id: string): AskState {
  const at = state.entries.findIndex(e => e.item.id === id)
  if (at < 0) return state
  const under = state.entries[at]!.over
  const entries = state.entries.filter(e => e.item.id !== id).map((e): AskEntry => {
    if (e.over !== id) return e
    const { over: _gone, ...rest } = e
    return under !== undefined && under !== e.item.id ? { ...rest, over: under } : rest
  })
  if (state.visibleId !== id) return { ...state, entries }
  const next = entries.find(e => e.item.id === under) ?? entries[Math.min(at, entries.length - 1)]
  return { ...state, entries, visibleId: next?.item.id }
}

/** ‹ and ›: one step, stopping at the ends. */
export function stepCarousel(state: AskState, delta: -1 | 1): AskState {
  const i = visibleIndex(state)
  if (i < 0) return state
  const next = state.entries[Math.max(0, Math.min(state.entries.length - 1, i + delta))]
  return next ? { ...state, visibleId: next.item.id } : state
}

/** Whether time runs now: the card in view is a notice that expires and nothing holds it. */
export function isRunning(state: AskState, held: boolean): boolean {
  const v = visibleEntry(state)
  return !held && v !== undefined && v.leftMs !== null
}

/**
 * The clock: `dtMs` of time passes on the card in view only (nothing when it is held, a question, or a notice that never
 * expires). A notice that runs out leaves; the next one in view starts with its whole time (the rest of `dtMs` is not
 * carried over: it was spent looking at the one that left).
 */
export function tick(state: AskState, dtMs: number, held: boolean): { state: AskState; expired: string[] } {
  if (!isRunning(state, held) || !(dtMs > 0)) return { state, expired: [] }
  const v = visibleEntry(state)!
  const leftMs = (v.leftMs ?? 0) - dtMs
  if (leftMs > 0) return { state: { ...state, entries: state.entries.map(e => (e === v ? { ...v, leftMs } : e)) }, expired: [] }
  return { state: removeItem(state, v.item.id), expired: [v.item.id] }
}

/** The ring's fill, 0 (whole time ahead) to 1 (gone); 0 for what never expires. */
export function spentFraction(entry: AskEntry): number {
  if (entry.ttlMs === null || entry.leftMs === null) return 0
  return Math.max(0, Math.min(1, 1 - entry.leftMs / entry.ttlMs))
}

// ---------------------------------------------------------------- outcomes

/** The option chosen at first: the declared default when it is one of the options, else the first. */
export function initialOption(item: AskItem): string | undefined {
  const opts = item.options ?? []
  return opts.some(o => o.id === item.defaultOption) ? item.defaultOption : opts[0]?.id
}

/** The advanced fields the person changed from what the sender gave (only those travel). */
export function changedValues(item: AskItem, values: AskValues): AskValues | undefined {
  const out: AskValues = {}
  for (const f of item.advanced?.options ?? []) {
    const v = values[f.id]
    if (v !== undefined && v !== f.value) out[f.id] = v
  }
  return Object.keys(out).length ? out : undefined
}

/** Whether the card offers "Ampliar": every question (the person's own text is written there), and a notice with something more to show. */
export const canExpand = (item: AskItem): boolean => item.kind === 'question' || item.advanced !== undefined

/** A question with options and no buttons: a click on an option is the answer (as ask_user does). */
export const optionAnswers = (item: AskItem): boolean => item.kind === 'question' && !!item.options?.length && !item.actions?.length

/** The person's text as it travels: LF line breaks, no control characters, trimmed; undefined when empty or over {@link ASK_REPLY_MAX}. */
export function replyTextOf(raw: string | undefined): string | undefined {
  const t = (raw ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim()
  return t && t.length <= ASK_REPLY_MAX ? t : undefined
}

/**
 * The answer an item gets. `expired` belongs to a notice that expires, `declined` and `replied` to a question; any other
 * pairing is refused (undefined). Answered carries the action and, for a question with options, the option chosen; replied
 * carries the text and never an action or an option.
 */
export function outcomeOf(
  item: AskItem,
  outcome: AskOutcomeKind,
  pick: { actionId?: string | undefined; optionId?: string | undefined; values?: AskValues | undefined; text?: string | undefined } = {},
): AskAnswer | undefined {
  if (outcome === 'expired' && ttlOf(item) === null) return undefined
  if ((outcome === 'declined' || outcome === 'replied') && item.kind !== 'question') return undefined
  const answer: AskAnswer = { id: item.id, outcome }
  if (outcome === 'replied') {
    const text = replyTextOf(pick.text)
    if (text === undefined) return undefined
    answer.text = text
  }
  if (outcome === 'answered') {
    if (pick.actionId !== undefined) {
      if (!item.actions?.some(a => a.id === pick.actionId)) return undefined
      answer.actionId = pick.actionId
    }
    if (pick.optionId !== undefined && item.options?.some(o => o.id === pick.optionId)) answer.optionId = pick.optionId
    if (answer.actionId === undefined && answer.optionId === undefined) return undefined
  }
  if ((outcome === 'answered' || outcome === 'declined' || outcome === 'replied') && pick.values) {
    const changed = changedValues(item, pick.values)
    if (changed) answer.values = changed
  }
  return answer
}

// ---------------------------------------------------------------- the toast

/** The toast's spec (app/renderer/toast.ts `showToast`, `TetherUi.ui.toast.show`), without its callback. */
export interface ToastLike { text: string; ms?: number | undefined; action?: { label: string } | undefined }

/** The action id a toast's single button carries. */
export const TOAST_ACTION_ID = 'toast.action'

/** A toast is a notice of the tether itself (no agent): its text, at most one action, its time (8 s when it names none). */
export function noticeOfToast(id: string, spec: ToastLike): AskItem {
  const item: AskItem = { id, kind: 'notice', title: spec.text }
  if (spec.ms !== undefined) item.ttlMs = spec.ms
  if (spec.action) item.actions = [{ id: TOAST_ACTION_ID, label: spec.action.label }]
  return item
}
