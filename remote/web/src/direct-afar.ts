// The Direto on the web (tether de bolso): the same chat as the PC's, the channel's own view over a conversation of two
// (extensions/channels/renderer/pair-host.ts), fed by the Direto's own source (extensions/for-agents/renderer/direct-source.ts)
// over the portal's `direct.*` lines instead of the daemon's requests. This file is that source's road: each request becomes
// the one line of the table it names, an answer the portal refused becomes words, and the session's three events of this slot
// (`direct.events`, `direct.card`, `direct.reset`) are handed to the source. "pensando…" comes from what the portal tells of
// the agent's turn (bolso-rules.ts thinkingOf), through the source.
//
// The Direto is open at the house only while this screen exists: the view's first read opens it (`direct.open`), disposing
// closes it (`direct.close`). Reading needs no presence; writing and answering go with an actId, on an unlocked session.
// Nothing of the conversation is kept on the device.
import { EVT, opByName, randomBytes, RES_STATUS, type Bytes } from '../../../src/remote/index.ts'
import { DIRECT_PAGE_MAX } from '../../../src/remote/direct.ts'
import { directSource, type DirectSource } from '../../../extensions/for-agents/renderer/direct-source.ts'
import type { PairPlace } from '../../../extensions/channels/renderer/pair-host.ts'
import type { MountedPair, PairMount } from '../../../extensions/channels/renderer/pair-mount.ts'
import type { PaneSnapshot } from '../../../extensions/channels/renderer/channel-pane.ts'
import { cardKindOf, portalRefusal, readRefusal, thinkingOf, workAfterCard, workAfterFeed, workAfterPage, type CardKind, type DirectState, type Work } from './bolso-rules.ts'
import type { Reply } from './live.ts'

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
  /** The views of the conversations of two of this session (pair-mount.ts): the draft and the reading place outlive the screen. */
  pairs: PairMount
}

export interface DirectAfar {
  readonly slot: string
  /** An event of the session. True when it was one of the Direto's (of any slot: another slot's is dropped here). */
  heard(evt: number, body: Record<string, unknown>): boolean
  /** The list changed: what it says of the agent may have. */
  listChanged(): void
  focus(): void
  /** What a test reads: the conversation's state, what the view draws, whether "pensando…" shows, and the requests made by name. */
  probe(): ReturnType<DirectSource['probe']> & { rows: number; draft: string; error: string; thinking: boolean; asked: Record<string, number> }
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

const NOTHING = { dispose() {} }

/**
 * The screen's services of the phone for a conversation of two: no disk (a path stays text), links of the web open in another
 * tab, the flat menu of the page. Nothing here needs the house.
 */
export function remotePairPlace(menu: (x: number, y: number, entries: unknown[]) => void): PairPlace {
  const refused = (): Promise<never> => Promise.reject(new Error('Daqui não dá.'))
  return {
    files: {
      inspect: async () => [], pick: async () => [], stageImage: async () => undefined, discard: () => {}, pathOf: () => '',
      look: async () => [], view: refused,
    },
    follow: target => { if (target.kind === 'external' && /^https?:\/\//i.test(target.url)) window.open(target.url, '_blank', 'noopener,noreferrer') },
    linkMenu: () => {},
    menu: (x, y, entries) => menu(x, y, entries),
    writeClipboard: text => { void navigator.clipboard?.writeText(text).catch(() => {}) },
    keyTable: () => ({ bindingsOf: () => [], hint: () => '' }),
    ask: refused,
    run: async () => undefined,
    peek: () => {},
    onDidChangeEmblems: () => NOTHING,
  }
}

export function mountDirect(place: HTMLElement, o: DirectAfarOptions): DirectAfar {
  const { slot, session } = o
  let work: Work
  let card: CardKind = 'unknown'
  let disposed = false
  const asked: Record<string, number> = {}
  const thinkListeners = new Set<() => void>()
  let thinkingNow = false
  const tellThinking = (): void => {
    const on = !disposed && thinkingOf({ work, card, listed: o.listed() })
    if (on === thinkingNow) return
    thinkingNow = on
    for (const l of [...thinkListeners]) l()
  }

  /** A reading: the body, or an error whose message the view shows in place of the conversation. */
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
      // The portal's "busy" is the agent's own (another message is going in): the source has the words for it.
      case RES_STATUS.limit: return { ok: false, reason: r.body.error === 'busy' ? 'busy' : portalRefusal('slow-down') }
      case RES_STATUS.presenceRequired: return { ok: false, reason: portalRefusal('no-credential') }
      case RES_STATUS.noScope: return { ok: false, reason: portalRefusal('no-scope') }
      case -1: return { ok: false, reason: portalRefusal('gone') }
      default: return { ok: false, reason: portalRefusal('failed') }
    }
  }

  const request = async <T>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    if (!isName(name)) throw new Error(name)
    asked[name] = (asked[name] ?? 0) + 1
    const slotId = String(args.slot ?? slot)
    switch (name) {
      case 'direct.open': return await read(name, { slotId }) as T
      case 'direct.close':
        // The screen is going: nobody waits for the answer (a session that ended let the reader go by itself).
        void session.request(OP[name], { slotId })
        return {} as T
      case 'direct.read': {
        const cursor = typeof args.cursor === 'string' ? args.cursor : undefined
        const limit = Math.min(typeof args.limit === 'number' ? args.limit : DIRECT_PAGE_MAX, DIRECT_PAGE_MAX)
        const body = await read(name, { slotId, limit, ...(cursor !== undefined ? { cursor } : {}) })
        const events = Array.isArray(body.events) ? body.events : []
        // The newest page says where the turn was left, while the agent's screen has not said what it does now.
        if (cursor === undefined) work = workAfterPage(work, events, card)
        tellThinking()
        return body as T
      }
      case 'direct.card': {
        const body = await read(name, { slotId })
        card = cardKindOf(body)
        work = workAfterCard(work, card)
        tellThinking()
        return body as T
      }
      case 'direct.send': return await write(name, { slotId, text: String(args.text ?? '') }) as T
      case 'direct.answer': return await write(name, { slotId, choice: String(args.choice ?? ''), id: String(args.id ?? '') }) as T
    }
  }

  const source = directSource(slot, {
    request,
    name: () => o.name(),
    thinking: {
      is: () => thinkingNow,
      onDidChange: l => { thinkListeners.add(l); return { dispose: () => { thinkListeners.delete(l) } } },
    },
  })
  const view: MountedPair = o.pairs.mount(place, source)
  // The box of a hand: on a touch screen with no keyboard to speak of Enter breaks the line (the button sends), as in the
  // channel's box of a room. The box's own key handler never sees that Enter.
  const onEnter = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Enter' || !touchOnly()) return
    const t = ev.target as HTMLElement | null
    if (t && t.tagName === 'TEXTAREA' && t.classList.contains('ch-field')) ev.stopPropagation()
  }
  place.addEventListener('keydown', onEnter, true)

  const snap = (): PaneSnapshot | undefined => view.snapshot()
  return {
    slot,
    heard: (evt, body) => {
      const mine = body.slot === slot && !disposed
      if (evt === EVT.directEvents.code) {
        if (mine && Array.isArray(body.events)) { work = workAfterFeed(work, body.events); source.feed(body.events); tellThinking() }
        return true
      }
      if (evt === EVT.directCard.code) {
        if (mine) { card = cardKindOf(body.card); work = workAfterCard(work, card); source.cardEvent(body.card); tellThinking() }
        return true
      }
      if (evt === EVT.directReset.code) {
        if (mine) { work = undefined; card = 'unknown'; source.reset(body.degraded === true); tellThinking() }
        return true
      }
      return false
    },
    listChanged: tellThinking,
    focus: () => view.focus(),
    probe: () => {
      const v = snap()
      const rows = (v?.rows ?? []).filter(r => r.kind === 'say' || r.kind === 'notice').length
      return { ...source.probe(), rows, draft: v?.composer?.text ?? '', error: v?.composer?.error ?? '', thinking: thinkingNow, asked: { ...asked } }
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      place.removeEventListener('keydown', onEnter, true)
      view.dispose()
    },
  }
}
