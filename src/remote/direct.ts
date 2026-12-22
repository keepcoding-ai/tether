// The Direto from afar (tether de bolso): the arguments a device may send for each `direct.*` line, rebuilt field by field
// into the ONE request of the for-agents extension that line names (src/remoted/reach.ts), and the shapes the projectors
// (./projection.ts) give back. The device names a slot by its id; it never names the extension nor the request. Pure.
//
// The names of the extension's requests and events live here, pure, so tetherd's reach (src/remoted/reach.ts) and the
// extension (extensions/for-agents/daemon/direct.ts) read the same ones without loading each other.

export const DIRECT_REQUEST = {
  read: 'direct.read', card: 'direct.card', send: 'direct.send', answer: 'direct.answer', open: 'direct.open', close: 'direct.close',
  /** The app only (no line from afar yet): the person interrupts the agent's turn. */
  interrupt: 'direct.interrupt',
  /** The app only (no line from afar yet): a key or a short text for a question that is answered with keys. */
  keys: 'direct.keys',
  /** The app only (no line from afar yet): the answers to all the agent's questions at once (`card.ask`). */
  reply: 'direct.reply',
  /** The app only (no line from afar yet): the agent's controls (model, effort, mode...) and changing one. */
  controls: 'direct.controls', control: 'direct.control',
} as const
export const DIRECT_EVENT = {
  events: 'direct.events', card: 'direct.card', reset: 'direct.reset',
  /** The app only: what became of a change that waited on a question of the agent's. */
  control: 'direct.control',
} as const

/** The slot ids tetherd makes (the same rule as the extension's SLOT_ID_RE). */
const SLOT_ID_RE = /^[\w.:-]{1,64}$/
/** A page's cursor as the extension gives it: the byte offset where that page began (src/agents/direct-log.ts). */
export const DIRECT_CURSOR_RE = /^\d{1,15}$/
/** The most events one page from afar asks (the extension's own ceiling is 200; a page must fit one answer, READ_BODY_MAX). */
export const DIRECT_PAGE_MAX = 30
/** The most one text from afar carries: a speech's in a channel (projection.ts LINE_BODY_MAX; a unit test keeps them equal). */
export const DIRECT_TEXT_MAX = 4000
/** An answer: a named choice, or the number of the option (the extension's own rule). */
const CHOICE_RE = /^(yes|session|always|no|[1-9][0-9]?)$/
/** The name of the question being answered, as `direct.card` gave it (extensions/for-agents/daemon/direct-screen.ts). */
export const DIRECT_ASK_RE = /^[0-9a-f]{8}-[0-9]{1,9}$/
/** The most Diretos one device holds open at once (each one is a watcher at tetherd while open). */
export const DIRECT_OPEN_PER_DEVICE = 8

export type DirectOp = 'direct.open' | 'direct.close' | 'direct.read' | 'direct.card' | 'direct.send' | 'direct.answer'

/** What the extension's request takes (`slot`, the page's `cursor`/`limit`, the `text`, the `choice` and the `id` of the question). */
export interface DirectArgs { slot: string; cursor?: string; limit?: number; text?: string; choice?: string; id?: string }

/**
 * The request's arguments from the line's strict body, or `bad-request`. The gate already refused any other key; here each
 * value is checked: the slot by the ids' rule, the cursor by its shape, the limit within the page, the text not blank and
 * within its ceiling, the choice by the extension's list, the question's id by its shape.
 */
export function directArgs(op: DirectOp, body: Readonly<Record<string, unknown>>): DirectArgs | 'bad-request' {
  const slot = body.slotId
  if (typeof slot !== 'string' || !SLOT_ID_RE.test(slot)) return 'bad-request'
  switch (op) {
    case 'direct.open':
    case 'direct.close':
    case 'direct.card':
      return { slot }
    case 'direct.read': {
      const { cursor, limit } = body
      if (cursor !== undefined && cursor !== null && !(typeof cursor === 'string' && DIRECT_CURSOR_RE.test(cursor))) return 'bad-request'
      if (limit !== undefined && !(typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 && limit <= DIRECT_PAGE_MAX)) return 'bad-request'
      return { slot, limit: limit ?? DIRECT_PAGE_MAX, ...(typeof cursor === 'string' ? { cursor } : {}) }
    }
    case 'direct.send': {
      const text = body.text
      if (typeof text !== 'string' || text.trim() === '' || text.length > DIRECT_TEXT_MAX) return 'bad-request'
      return { slot, text }
    }
    case 'direct.answer': {
      const choice = body.choice
      const id = body.id
      if (typeof choice !== 'string' || !CHOICE_RE.test(choice) || typeof id !== 'string' || !DIRECT_ASK_RE.test(id)) return 'bad-request'
      return { slot, choice, id }
    }
  }
}
