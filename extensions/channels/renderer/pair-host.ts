// The channel's view over conversations of two (pair.ts): `pairHost(place)` is a ChannelHost whose channels are the sources added
// to it, one per conversation on screen, by their id. A transcript's line becomes a channel's Line with `seq = pos` (sparse, so
// the shape says `denseSeq: false`), the person's speech goes to the source's `say` (a quote as markdown `> …` before the text),
// and the members are the pair. What a channel has and the conversation has not is off by PAIR_SHAPE; the card, the way back and
// the degraded state are the host's `pair`. Pure: no DOM; the screen's services (files, links, menus) come from `place`.
//
// Cost: one entry per conversation on screen (a source is added while its view lives); the events go to the view's single
// listener per name, so a line is one call per view of its channel.
import type { FileSource } from '../attachments.ts'
import type { ChannelSummary, MemberInfo } from '../daemon/requests.ts'
import type { Line } from '../rules.ts'
import type { ChannelHost, ChannelHostPair, ChatShape, HostDisposable } from './host.ts'
import type { PairLine, PairPage, PairSource } from './pair.ts'
import { DEFAULT_MODERATOR_NAME, type HistoryPage, type MembersAnswer, type ViewLine } from './view-model.ts'

/** What a conversation of two has not, and the most lines its screen holds while it reads the end. */
export const PAIR_SHAPE: Readonly<ChatShape> = {
  members: false, addressing: false, channelMark: false, polls: false, pins: false, reactions: false, readers: false, channelRefs: false,
  quoteAsText: true, denseSeq: false, waitEndsOnLine: false, holdMax: 150,
}

/** The screen's services of where the view runs (the app's, the web's): the rest of the host is the pair's own. */
export type PairPlace = Pick<ChannelHost, 'files' | 'follow' | 'linkMenu' | 'menu' | 'writeClipboard' | 'keyTable' | 'ask' | 'run' | 'peek'>
  & Partial<Pick<ChannelHost, 'linkElement' | 'resolvePath' | 'toast' | 'busy' | 'moderatorName' | 'agent' | 'personEmblem' | 'onDidChangeEmblems' | 'actionBar' | 'identityMenu'>>

export interface PairHost {
  readonly host: ChannelHost
  /** A conversation on screen: its id becomes a channel of the host until disposed. */
  add(source: PairSource): HostDisposable
}

/** The words the degraded state shows when the source has none. */
const DEGRADED = 'Esta conversa não pode ser lida aqui.'

/** A quote of a speech as markdown, before the text the person wrote. */
export function quotedText(text: string, quote: string | undefined): string {
  const q = (quote ?? '').trim()
  if (q === '') return text
  return `${q.split(/\r?\n/).map(l => `> ${l}`).join('\n')}\n\n${text}`
}

/** A line of the conversation as the channel's view draws it. */
export function lineOfPair(l: PairLine, other: { id: string; name: string }, moderator: string): ViewLine {
  const at = l.at ?? ''
  if (l.who === 'activity') {
    return { seq: l.pos, at, kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, body: l.text, event: { type: 'activity' }, ...(l.detail ? { detail: l.detail } : {}), ...(l.tool ? { tool: l.tool } : {}), ...(l.covered ? { covered: true as const } : {}) }
  }
  if (l.who === 'me') return { seq: l.pos, at, kind: 'message', from: { seat: 'user', id: 'user', name: moderator, role: 'moderator' }, body: l.text }
  return { seq: l.pos, at, kind: 'message', from: { seat: other.id, id: other.id, name: other.name, role: 'member' }, body: l.text, ...(l.ask ? { to: [moderator] } : {}), ...(l.covered ? { covered: true as const } : {}) }
}

interface Held { source: PairSource; degraded: boolean; opened: Promise<void> | undefined; subs: HostDisposable[] }

const NOTHING: HostDisposable = { dispose() {} }

export interface PairHostOptions {
  /** The box attaches files (the place's `files`), and `say` hands them to the source. Absent: no clip. */
  attach?: boolean
}

export function pairHost(place: PairPlace, opts: PairHostOptions = {}): PairHost {
  const held = new Map<string, Held>()
  const lineListeners = new Set<(ev: { channelId: string; line: Line }) => void>()
  const resetListeners = new Set<(ev: { channelId: string }) => void>()
  const pairListeners = new Set<(channelId: string) => void>()
  const busyListeners = new Set<() => void>()
  const moderator = (): string => place.moderatorName?.() ?? DEFAULT_MODERATOR_NAME
  const tellPair = (id: string): void => { for (const l of [...pairListeners]) l(id) }
  const tellBusy = (): void => { for (const l of [...busyListeners]) l() }

  const summaryOf = (s: PairSource): ChannelSummary => {
    const name = s.other.name()
    return { id: s.id, name, title: name, owner: { kind: 'user' }, members: 1, seenByUser: 0, createdAt: '' }
  }
  const membersOf = (s: PairSource): MembersAnswer => {
    const m: MemberInfo = { id: s.other.id, name: s.other.name(), muted: false, since: '', by: '', alive: true, path: 'inside' } as MemberInfo
    return { channel: summaryOf(s), members: [m], removed: [] }
  }
  const of = (channelId: unknown): Held => {
    const h = typeof channelId === 'string' ? held.get(channelId) : undefined
    if (!h) throw Object.assign(new Error('Esta conversa não está aberta.'), { code: 'unknown-channel' })
    return h
  }
  /** Opened once per add (the first read waits for it); a reset that is not degraded reads again on the same reader. */
  const opened = (h: Held): Promise<void> => {
    h.opened ??= h.source.open().then(o => { h.degraded = o.degraded === true; if (h.degraded) tellPair(h.source.id) }, e => { h.opened = undefined; throw e })
    return h.opened
  }
  const pageOf = (h: Held, p: PairPage): HistoryPage & { epoch?: string } => {
    const other = { id: h.source.other.id, name: h.source.other.name() }
    const lines = p.lines.map(l => lineOfPair(l, other, moderator()))
    return { channel: summaryOf(h.source), lines, more: p.more, last: lines.at(-1)?.seq ?? 0, ...(p.epoch !== undefined ? { epoch: p.epoch } : {}) }
  }
  const byOther = (id: string): PairSource | undefined => { for (const h of held.values()) if (h.source.other.id === id) return h.source; return undefined }

  const pair: ChannelHostPair = {
    card: channelId => held.get(channelId)?.source.card?.now(),
    answer: async (channelId, choice, id) => {
      const card = held.get(channelId)?.source.card
      return card ? card.answer(choice, id) : undefined
    },
    keys: channelId => {
      const card = held.get(channelId)?.source.card
      return card?.keys ? (input, id) => card.keys!(input, id) : undefined
    },
    reply: channelId => {
      const card = held.get(channelId)?.source.card
      return card?.reply ? (answers, askId) => card.reply!(answers, askId) : undefined
    },
    talk: channelId => {
      const card = held.get(channelId)?.source.card
      return card?.talk ? askId => card.talk!(askId) : undefined
    },
    commands: channelId => held.get(channelId)?.source.commands?.() ?? [],
    places: channelId => held.get(channelId)?.source.places,
    apart: id => byOther(id)?.other.apart === true,
    back: channelId => held.get(channelId)?.source.back,
    degraded: channelId => { const h = held.get(channelId); return h?.degraded ? h.source.degradedText ?? DEGRADED : undefined },
    onDidChange: listener => { pairListeners.add(listener); return { dispose: () => { pairListeners.delete(listener) } } },
    controls: channelId => held.get(channelId)?.source.controls,
  }

  let placeBusy: HostDisposable | undefined
  const host: ChannelHost = {
    shape: PAIR_SHAPE,
    pair,
    talkOnly: true,
    ...(opts.attach ? { attachTalk: true } : {}),
    // The conversation's own words in place of a channel's (the Direto's "Carregando a conversa…"), from its source.
    words: channelId => held.get(channelId)?.source.words,
    request: async <T>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      const h = of(args.channel)
      if (name === 'members') return membersOf(h.source) as T
      if (name === 'history') {
        await opened(h)
        if (h.degraded) return { channel: summaryOf(h.source), lines: [], more: false, last: 0 } as T
        const limit = typeof args.limit === 'number' ? args.limit : 50
        const page = typeof args.before === 'number' ? await h.source.before(args.before, limit) : await h.source.newest(limit)
        return pageOf(h, page) as T
      }
      if (name === 'say') {
        const text = quotedText(typeof args.text === 'string' ? args.text : '', typeof args.quote === 'string' ? args.quote : undefined)
        // The refusal is the source's words: the box shows them as they are (no "Não consegui enviar:").
        const files = opts.attach && Array.isArray(args.files) ? args.files as FileSource[] : []
        try { await (files.length > 0 ? h.source.say(text, files) : h.source.say(text)) } catch (e) { throw Object.assign(new Error((e as Error).message), { refusal: true }) }
        return {} as T
      }
      if (name === 'interrupt') {
        const other = { id: h.source.other.id, name: h.source.other.name() }
        if (!h.source.interrupt) return { interrupted: [], skipped: [{ ...other, reason: 'unsupported' }] } as T
        const r = await h.source.interrupt()
        const done = r.state === 'stopped' || r.state === 'sent'
        return { interrupted: done ? [{ ...other, state: r.state }] : [], skipped: done ? [] : [{ ...other, reason: r.reason ?? r.state }] } as T
      }
      // Nothing else is asked of a conversation of two (seen, reactions…): answered as done.
      return {} as T
    },
    onEvent: <T>(name: string, listener: (ev: T) => void): HostDisposable => {
      const set = name === 'line' ? lineListeners : name === 'reset' ? resetListeners : undefined
      if (!set) return NOTHING
      const l = listener as unknown as (ev: never) => void
      ;(set as Set<unknown>).add(l)
      return { dispose: () => { (set as Set<unknown>).delete(l) } }
    },
    marks: {
      of: () => ({ unread: 0, toMe: 0, seen: Number.MAX_SAFE_INTEGER }),
      asksOf: () => [], owedOf: () => [],
      viewed: () => {}, attended: () => {}, paneChanged: () => {},
      onDidChange: () => NOTHING,
    },
    channels: () => [...held.values()].map(h => summaryOf(h.source)),
    agent: id => place.agent?.(id),
    busy: {
      // A card waiting is the person's turn, never "pensando"; a source that knows says it, else the place's busy state does.
      is: id => {
        const s = byOther(id)
        if (!s || s.card?.now()) return false
        return s.thinking ? s.thinking.is() : place.busy?.is(id) === true
      },
      words: id => byOther(id)?.thinking?.words?.(),
      onDidChange: listener => {
        busyListeners.add(listener)
        placeBusy ??= place.busy?.onDidChange(tellBusy)
        return { dispose: () => { busyListeners.delete(listener); if (busyListeners.size === 0) { placeBusy?.dispose(); placeBusy = undefined } } }
      },
    },
    interrupts: channelId => held.get(channelId)?.source.interrupt !== undefined,
    personEmblem: id => place.personEmblem?.(id),
    onDidChangeEmblems: listener => place.onDidChangeEmblems?.(listener) ?? NOTHING,
    moderatorName: () => place.moderatorName?.(),
    files: place.files,
    follow: (target, opts) => place.follow(target, opts),
    ...(place.resolvePath ? { resolvePath: place.resolvePath } : {}),
    linkMenu: (x, y, target) => place.linkMenu(x, y, target),
    ...(place.linkElement ? { linkElement: place.linkElement } : {}),
    menu: (x, y, entries, opener, surface) => place.menu(x, y, entries, opener, surface),
    ...(place.actionBar ? { actionBar: place.actionBar } : {}),
    ...(place.toast ? { toast: place.toast } : {}),
    ask: spec => place.ask(spec),
    run: (command, args) => place.run(command, args),
    peek: paneId => place.peek(paneId),
    copyLink: () => {},
    movePane: () => {},
    closePane: () => {},
    tabMenu: () => {},
    writeClipboard: text => place.writeClipboard(text),
    keyTable: () => place.keyTable(),
  }

  const add = (source: PairSource): HostDisposable => {
    held.get(source.id)?.subs.forEach(d => d.dispose())
    const h: Held = { source, degraded: false, opened: undefined, subs: [] }
    held.set(source.id, h)
    h.subs.push(
      source.onLines(lines => {
        const other = { id: source.other.id, name: source.other.name() }
        for (const l of lines) { const line = lineOfPair(l, other, moderator()); for (const fn of [...lineListeners]) fn({ channelId: source.id, line }) }
      }),
      source.onReset(degraded => {
        h.degraded = degraded
        tellPair(source.id)
        for (const fn of [...resetListeners]) fn({ channelId: source.id })
      }),
    )
    if (source.card) h.subs.push(source.card.onDidChange(() => { tellPair(source.id); tellBusy() }))
    if (source.places) h.subs.push(source.places.onDidChange(() => tellPair(source.id)))
    if (source.thinking) h.subs.push(source.thinking.onDidChange(tellBusy))
    let gone = false
    return {
      dispose: () => {
        if (gone) return
        gone = true
        for (const d of h.subs) d.dispose()
        if (held.get(source.id) === h) held.delete(source.id)
        source.close()
      },
    }
  }

  return { host, add }
}
