// The Direto on the web (tether de bolso, M5 5a): the app's own face of an agent's conversation (extensions/for-agents/
// renderer/direct-face.ts: the paged list with a window of rows, the card of a question or a permission as buttons, the
// box that keeps the text on a refusal), over the portal's `direct.*` lines instead of the daemon's requests. This file
// is the face's host from afar: each request of the face becomes the one line of the table it names, an answer the portal
// refused becomes words, and the session's three events of this slot (`direct.events`, `direct.card`, `direct.reset`) are
// handed to the face. It adds what the face of the PC does not draw: "pensando…" while the agent works.
//
// The Direto is open at the house only while this screen exists: mounting opens it (`direct.open`, the face's first
// request), disposing closes it (`direct.close`). Reading needs no presence; writing and answering go with an actId, on
// an unlocked session. Nothing of the conversation is kept on the device.
import { EVT, opByName, randomBytes, RES_STATUS, type Bytes } from '../../../src/remote/index.ts'
import { DIRECT_PAGE_MAX } from '../../../src/remote/direct.ts'
import { DirectFace, type FaceDeps } from '../../../extensions/for-agents/renderer/direct-face.ts'
import { cardKindOf, portalRefusal, readRefusal, TEXT, thinkingOf, workAfterCard, workAfterFeed, workAfterPage, type CardKind, type DirectState, type Work } from './bolso-rules.ts'
import type { Reply } from './live.ts'
import { el } from './ui-lite.ts'

export interface DirectSession { request(op: number, body: Record<string, unknown>, o?: { actId?: Bytes }): Promise<Reply> }

export interface DirectAfarOptions {
  slot: string
  /** The agent's name, as the list has it now. */
  name(): string
  session: DirectSession
  /** What the list says of this agent now (undefined: it is not listed any more). */
  listed(): DirectState | undefined
  /** A request answered "trancado": the session asks for presence. */
  onLocked(): void
  /** The text the person left in this agent's box (memory of the page, per house). */
  drafts: Map<string, string>
}

export interface DirectAfar {
  readonly slot: string
  /** An event of the session. True when it was one of the Direto's (of any slot: another slot's is dropped here). */
  heard(evt: number, body: Record<string, unknown>): boolean
  /** The list changed: what it says of the agent may have. */
  listChanged(): void
  focus(): void
  /** What a test reads: the face's own probe, whether "pensando…" shows, and the requests made by name. */
  probe(): ReturnType<DirectFace['probe']> & { thinking: boolean; asked: Record<string, number> }
  dispose(): void
}

const OP = {
  'direct.open': opByName('direct.open')!.code, 'direct.close': opByName('direct.close')!.code, 'direct.read': opByName('direct.read')!.code,
  'direct.card': opByName('direct.card')!.code, 'direct.send': opByName('direct.send')!.code, 'direct.answer': opByName('direct.answer')!.code,
} as const
type Name = keyof typeof OP
const isName = (n: string): n is Name => Object.hasOwn(OP, n)

/** A touch screen with no keyboard to speak of. */
const touchOnly = (): boolean => { try { return matchMedia('(hover: none) and (pointer: coarse)').matches } catch { return false } }

export function mountDirect(place: HTMLElement, o: DirectAfarOptions): DirectAfar {
  const { slot, session } = o
  let work: Work
  let card: CardKind = 'unknown'
  let disposed = false
  const asked: Record<string, number> = {}

  const think = el('div', 'bl-think')
  think.hidden = true
  think.setAttribute('role', 'status')
  think.append(el('i', 'bl-think-dot'), el('i', 'bl-think-dot'), el('i', 'bl-think-dot'), el('span', 'bl-think-t', TEXT.thinking))
  const paintThinking = (): void => {
    const on = !disposed && thinkingOf({ work, card, listed: o.listed() })
    if (think.hidden === on) think.hidden = !on
  }

  /** A reading: the body, or an error whose message the face shows in place of the conversation. */
  const read = async (name: Name, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await session.request(OP[name], body)
    if (r.status === RES_STATUS.ok) return r.body
    if (r.status === RES_STATUS.locked) o.onLocked()
    throw new Error(readRefusal(
      r.status === -1 || r.status === RES_STATUS.locked ? 'gone' : r.status === RES_STATUS.noScope ? 'no-scope'
        : r.status === RES_STATUS.notFound ? 'not-found' : r.status === RES_STATUS.limit ? 'limit' : 'failed'))
  }

  /** A write: the extension's own answer (`ok`, or its refusal by code), or the portal's refusal in words. */
  const write = async (name: Name, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await session.request(OP[name], body, { actId: randomBytes(16) })
    switch (r.status) {
      case RES_STATUS.ok: return r.body
      case RES_STATUS.locked: o.onLocked(); return { ok: false, reason: portalRefusal('gone') }
      // The portal's "busy" is the agent's own (another message is going in): the face has the words for it.
      case RES_STATUS.limit: return { ok: false, reason: r.body.error === 'busy' ? 'busy' : portalRefusal('slow-down') }
      case RES_STATUS.presenceRequired: return { ok: false, reason: portalRefusal('no-credential') }
      case RES_STATUS.noScope: return { ok: false, reason: portalRefusal('no-scope') }
      case -1: return { ok: false, reason: portalRefusal('gone') }
      default: return { ok: false, reason: portalRefusal('failed') }
    }
  }

  const request = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    if (!isName(name)) throw new Error(name)
    asked[name] = (asked[name] ?? 0) + 1
    const slotId = String(args.slot ?? slot)
    switch (name) {
      case 'direct.open': return read(name, { slotId })
      case 'direct.close':
        // The screen is going: nobody waits for the answer (a session that ended let the reader go by itself).
        void session.request(OP[name], { slotId })
        return {}
      case 'direct.read': {
        const cursor = typeof args.cursor === 'string' ? args.cursor : undefined
        const limit = Math.min(typeof args.limit === 'number' ? args.limit : DIRECT_PAGE_MAX, DIRECT_PAGE_MAX)
        const body = await read(name, { slotId, limit, ...(cursor !== undefined ? { cursor } : {}) })
        const events = Array.isArray(body.events) ? body.events : []
        // The newest page says where the turn was left, while the agent's screen has not said what it does now.
        if (cursor === undefined) work = workAfterPage(work, events, card)
        paintThinking()
        return body
      }
      case 'direct.card': {
        const body = await read(name, { slotId })
        card = cardKindOf(body)
        work = workAfterCard(work, card)
        paintThinking()
        return body
      }
      case 'direct.send': return write(name, { slotId, text: String(args.text ?? '') })
      case 'direct.answer': return write(name, { slotId, choice: String(args.choice ?? '') })
    }
  }

  /** A link of the agent's answer: an address of the web opens in another tab; a place of the app has no door from afar. */
  const linkElement = (target: { kind?: string; url?: string }): HTMLElement => {
    if (target.kind !== 'external' || typeof target.url !== 'string' || !/^https?:\/\//i.test(target.url)) return el('span', 'bl-nolink')
    const a = el('a', 'bl-link')
    a.href = target.url
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    return a
  }

  const ui = {
    daemon: { request },
    links: { element: linkElement },
    agents: { nameOf: () => o.name() },
  } as unknown as FaceDeps['ui']

  const face = new DirectFace(place, slot, {
    ui,
    toTerminal: () => {},
    draftOf: s => o.drafts.get(s) ?? '',
    keepDraft: (s, text) => { if (text) o.drafts.set(s, text); else o.drafts.delete(s) },
    gone: () => {},
  })
  // "pensando…" sits between the conversation and the card, inside the face's own column.
  place.querySelector('.fa-dr-list')?.after(think)
  // The box of a hand: a short placeholder (the PC's names its keys), and on a touch screen with no keyboard to speak of
  // Enter breaks the line, as in the channel's box (the button sends). The face's own key handler never sees that Enter.
  const box = place.querySelector<HTMLTextAreaElement>('.fa-dr-box')
  if (box) box.placeholder = TEXT.directBox
  const onEnter = (ev: KeyboardEvent): void => { if (ev.key === 'Enter' && ev.target === box && touchOnly()) ev.stopPropagation() }
  place.addEventListener('keydown', onEnter, true)

  return {
    slot,
    heard: (evt, body) => {
      const mine = body.slot === slot && !disposed
      if (evt === EVT.directEvents.code) {
        if (mine && Array.isArray(body.events)) { work = workAfterFeed(work, body.events); face.onEvents(body.events); paintThinking() }
        return true
      }
      if (evt === EVT.directCard.code) {
        if (mine) { card = cardKindOf(body.card); work = workAfterCard(work, card); face.onCard(body.card); paintThinking() }
        return true
      }
      if (evt === EVT.directReset.code) {
        if (mine) { work = undefined; card = 'unknown'; face.onReset(body.degraded === true); paintThinking() }
        return true
      }
      return false
    },
    listChanged: paintThinking,
    focus: () => face.focus(),
    probe: () => ({ ...face.probe(), thinking: !think.hidden, asked: { ...asked } }),
    dispose: () => {
      if (disposed) return
      disposed = true
      place.removeEventListener('keydown', onEnter, true)
      face.dispose()
      think.remove()
    },
  }
}
