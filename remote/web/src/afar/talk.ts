// The device's half of the family `talk` (src/remote/afar/talk.ts): the Direto and the channels. The app's own views ask here what
// they ask tetherd on the PC, and get it in the same shapes; the list of channels is held and kept by the events, so a view that
// asks for it again costs the network nothing.
import { DIRECT_PAGE_MAX, DIRECT_TEXT_MAX } from '../../../../src/remote/direct.ts'
import { lastAtOf, TALK_PAGE_MAX, type SoulNews, type TalkChannel, type TalkMoved, type TalkSaid, type TalkState } from '../../../../src/remote/afar/talk.ts'
import type { OpName } from '../../../../src/remote/scopes.ts'
import type { HouseDigest } from './digest.ts'
import { listed, Refused, type AfarWire, type AskBody, type DeviceFamily } from './kinds.ts'

type Obj = Record<string, unknown>
/** The Soul's lines carry what its tools answered: fewer of them a page. */
const SOUL_PAGE_MAX = 20

/** The fields of `args` a line takes, those that are there. */
const pick = (args: AskBody, ...keys: string[]): Obj => Object.fromEntries(keys.flatMap((k) => (args[k] === undefined ? [] : [[k, args[k]]])))
/** What a line does not take would change the act if it were left behind: then nothing goes. */
const without = (args: AskBody, ...keys: string[]): void => { if (keys.some((k) => args[k] !== undefined && args[k] !== false)) throw new Refused('not-implemented') }
const pageLimit = (v: unknown, max: number): number => Math.min(typeof v === 'number' && v >= 1 ? Math.floor(v) : max, max)

export function talkFamily(wire: AfarWire, digest: HouseDigest): DeviceFamily {
  const { call, act } = wire
  const emit = (ext: string, name: string, payload: unknown): void => wire.emit({ t: 'ext-event', ext, name, payload })

  // ---- the channels
  /** The person's name in them, as the house said it last. */
  let moderator: unknown
  const told = (m: unknown): void => { if (m) moderator = m }
  const channels = listed<TalkChannel>(wire, 'talk.list', 'channels', (c) => c.id, { also: (p) => { told(p.moderator) } })
  /** One channel in the list moves, whatever the rest of its row is by then. */
  const move = (at: Map<string, TalkChannel>, id: string, to: (c: TalkChannel) => Partial<TalkChannel>): void => { const c = at.get(id); if (c) at.set(id, { ...c, ...to(c) }) }
  /** An act changed a channel: the view asks for the list right after it, before the event comes. */
  const again = async (channel: unknown): Promise<TalkChannel | undefined> => {
    const got = await call('talk.list', { channel }), [row] = got.channels as TalkChannel[]
    if (row) channels.tell((at) => { at.set(row.id, row) }, typeof got.mark === 'string' ? { mark: got.mark } : {})
    return row
  }
  /** One of the lines of today that manage a channel, answered as the extension answers the app. */
  const manage = (op: OpName, ...keys: string[]) => async (args: AskBody): Promise<Obj> => {
    const r = await act(op, pick(args, 'channel', ...keys))
    return { ...r, channel: await again(args.channel) }
  }

  // ---- what is new in them, by the digest of the house
  /** The view asked for the marks and the house was late with them: it is told when they come. */
  let owedMarks = false
  /** The channels whose asks were answered here, by a digest that has none; and those where a reaction or a poll came since, which the house answers. */
  const quiet = new Set<string>(), moved = new Set<string>()
  digest.onRooms(() => {
    if (owedMarks) {
      owedMarks = false
      // Nothing of the channel changed: at this the view looks at the channels again, and asks for the marks.
      const [any] = channels.at.values()
      if (any) emit('channels', 'channel', { channel: any })
    }
    // What this view was told is no longer so, and nothing said it: it reads the channel again.
    for (const channelId of quiet) if (!digest.quiet(channelId)) { quiet.delete(channelId); if (!moved.has(channelId)) { moved.add(channelId); emit('channels', 'stale', { channelId }) } }
  })
  const marks = async (): Promise<Obj> => {
    let rooms: Awaited<ReturnType<HouseDigest['rooms']>>
    try { rooms = await digest.rooms() } catch (e) { owedMarks = true; throw e }
    if (!rooms) return call('channels.marks')
    const open = [...(await channels.all()).values()].filter((c) => !c.closed)
    return {
      channels: open.map((c) => {
        const r = rooms.get(c.id)
        return { channel: c.id, name: c.name, seen: c.seenByUser, unread: r?.unread ?? 0, toMe: r?.toMe ?? 0, asks: r?.asks ?? 0, owed: r?.owed ?? 0, ...(r?.why ? { firstCall: { why: r.why, text: r.text ?? '' } } : {}) }
      }),
    }
  }

  // ---- what is said
  /** The channels a view here read a page of: their lines are drawn, so they must be whole. */
  const drawn = new Set<string>()
  /** The connection went: what those views hold may lack what was said meanwhile. */
  let behind = false
  let saying: Promise<void> = Promise.resolve()
  const say = async (s: TalkSaid): Promise<void> => {
    let line = s.line
    if (s.brief && drawn.has(s.channelId)) {
      // The house had let go of this channel (it came back meanwhile): the page says the line whole, and takes the channel again.
      const page = await call('talk.page', { channel: s.channelId, limit: 20 }).catch(() => undefined)
      const whole = (page?.lines as Obj[] | undefined)?.find((l) => l.seq === line.seq)
      if (!whole) { emit('channels', 'stale', { channelId: s.channelId }); return }
      line = whole
    }
    emit('channels', s.what, { channelId: s.channelId, room: s.room, line, ...(s.poll ? { poll: s.poll } : {}) })
  }

  /** A poll's card in the app's shape, from the one the lines of today give (its votes are a list there). */
  const pollOf = (state: unknown): Obj => {
    const { seq, open, result, closedAt } = state as { seq: number; open?: Obj & { votes?: (Obj & { id: string })[] }; result?: unknown; closedAt?: string }
    const votes = Object.fromEntries((open?.votes ?? []).map(({ id, ...v }) => [id, { at: '', ...v }]))
    return { ...(open ? { poll: { ...open, seq, votes } } : {}), ...(result ? { result, closedAt } : {}) }
  }

  // ---- the Direto: the extension names an agent `slot`, the lines `slotId`
  const slotId = (args: AskBody): Obj => ({ slotId: args.slot })
  const readTurns = async (op: 'direct.read' | 'talk.soul-read', who: Obj, args: AskBody, max: number): Promise<unknown> => {
    const body = { ...who, ...pick(args, 'cursor') }
    const limit = pageLimit(args.limit, max)
    try { return await call(op, { ...body, limit }) } catch (e) {
      // Very long speeches: fewer of them.
      if (e instanceof Refused && e.code === 'too-large' && limit > 5) return call(op, { ...body, limit: 5 })
      throw e
    }
  }

  return {
    // The card of a user, read only: `user-card-set` has no line, and the house says it is done on the computer.
    requests: {
      'user-card': (b) => call('users.card', pick(b, 'user')),
    },
    ext: {
      'for-agents/direct.open': (a) => call('direct.open', slotId(a)),
      'for-agents/direct.close': (a) => call('direct.close', slotId(a)),
      'for-agents/direct.read': (a) => readTurns('direct.read', slotId(a), a, DIRECT_PAGE_MAX),
      'for-agents/direct.card': (a) => call('direct.card', slotId(a)),
      'for-agents/direct.send': async (a) => {
        without(a, 'files')
        if (String(a.text ?? '').length > DIRECT_TEXT_MAX) return { ok: false, reason: `de longe, uma mensagem vai até ${DIRECT_TEXT_MAX} letras` }
        return act('direct.send', { ...slotId(a), ...pick(a, 'text') })
      },
      'for-agents/direct.answer': (a) => act('direct.answer', { ...slotId(a), ...pick(a, 'choice', 'id') }),
      'for-agents/direct.reply': (a) => act('talk.reply', { ...slotId(a), ...pick(a, 'ask', 'answers') }),
      'for-agents/direct.interrupt': (a) => act('talk.interrupt', slotId(a)),
      'for-agents/direct.controls': (a) => call('talk.controls', slotId(a)),
      'for-agents/direct.control': (a) => act('talk.control', { ...slotId(a), ...pick(a, 'id', 'value') }),

      'channels/list': async (a) => {
        const all = [...(await channels.all()).values()]
        if (behind) { behind = false; for (const channelId of drawn) emit('channels', 'stale', { channelId }) }
        return { channels: all.filter((c) => a.closed === true || !c.closed), ...(moderator ? { moderator } : {}) }
      },
      'channels/history': async (a) => {
        const channel = String(a.channel)
        drawn.add(channel)
        const page = await call('talk.page', { channel, limit: pageLimit(a.limit, TALK_PAGE_MAX), ...pick(a, 'before') })
        told(page.moderator)
        return page
      },
      'channels/members': (a) => call('talk.members', pick(a, 'channel', 'cursor', 'limit', 'query', 'desks', 'states', 'last')),
      'channels/asks': (a) => {
        const channel = String(a.channel)
        if (moved.has(channel) || !digest.quiet(channel)) return call('talk.asks', pick(a, 'channel'))
        quiet.add(channel)
        return Promise.resolve({ asks: [], polls: [] })
      },
      // What waits for the person in every channel, counted by the house: nothing is asked while its digest is here.
      'channels/marks': marks,
      'channels/pins': (a) => call('talk.pins', pick(a, 'channel')),
      'channels/round': async (a) => { without(a, 'close'); return call('talk.round', pick(a, 'channel', 'seq', 'state', 'limit', 'cursor')) },

      'channels/say': async (a) => {
        // A broadcast's speech names whom it reaches: it does not go without that.
        without(a, 'files', 'target', 'quick', 'mode')
        return { line: { seq: (await act('channels.say', pick(a, 'channel', 'text', 'to', 'reply', 'audRev'))).seq }, receipts: [] }
      },
      'channels/seen': (a) => call('channels.seen', pick(a, 'channel', 'seq')),
      'channels/react': (a) => act('channels.react', pick(a, 'channel', 'seq', 'reaction', 'remove')),
      'channels/vote': async (a) => { const r = await act('channels.vote', pick(a, 'channel', 'poll', 'vote', 'reason')); return { changed: r.changed, option: r.option, ...pollOf(r.state) } },
      'channels/poll': async (a) => {
        without(a, 'target', 'mode')
        const r = await act('channels.poll', pick(a, 'channel', 'question', 'options', 'to', 'timeoutMs'))
        const { poll } = pollOf(r.state) as { poll?: { closesAt?: string } }
        return { seq: r.seq, poll, closesAt: poll?.closesAt ?? '', deaf: r.deaf }
      },
      'channels/poll-close': async (a) => pollOf((await act('channels.poll-close', pick(a, 'channel', 'poll'))).state),
      'channels/create': async (a) => {
        without(a, 'kind', 'title')
        const r = await act('channels.create', pick(a, 'name'))
        return { channel: await again(r.channel) }
      },
      'channels/join': manage('channels.join', 'agent'),
      'channels/remove': manage('channels.remove', 'agent'),
      'channels/mute': manage('channels.mute', 'agent'),
      'channels/unmute': manage('channels.unmute', 'agent'),
      'channels/reopen': manage('channels.reopen'),
      'channels/close': manage('channels.close'),
      'channels/quiet': manage('talk.quiet', 'on'),
      'channels/edit': (a) => act('talk.edit', pick(a, 'channel', 'seq', 'text')),
      'channels/pin': (a) => act('talk.pin', pick(a, 'channel', 'seq')),
      'channels/unpin': (a) => act('talk.unpin', pick(a, 'channel', 'seq')),
      'channels/rename': async (a) => { const was = channels.at.get(String(a.channel))?.name; const r = await manage('channels.rename', 'name')(a); return { changed: true, was, ...r } },
      'channels/give': async (a) => ({ changed: true, ...await manage('channels.give', 'to')(a) }),
      'channels/star': async (a) => { const r = await act('channels.star', pick(a, 'channel', 'on')); await again(a.channel); return r },

      // A tab the PC has open is joined; the folder and the settings it was made of are the PC's, and do not go.
      'soul/chat.open': async (a) => {
        try { return await call('talk.soul', pick(a, 'chat')) } catch (e) {
          if (e instanceof Refused && (e.code === 'bad-request' || e.code === 'failed')) throw new Refused('not-open', 'Esta conversa não está aberta no computador. Abra lá e tente de novo.')
          throw e
        }
      },
      'soul/chat.read': (a) => readTurns('talk.soul-read', pick(a, 'chat'), a, SOUL_PAGE_MAX),
      'soul/chat.send': async (a) => {
        if (String(a.text ?? '').length > DIRECT_TEXT_MAX) return { ok: false, reason: 'too-long', message: `De longe, uma mensagem vai até ${DIRECT_TEXT_MAX} letras.` }
        return act('talk.soul-send', pick(a, 'chat', 'text'))
      },
      'soul/chat.answer': (a) => act('talk.soul-answer', pick(a, 'chat', 'id', 'choice', 'answers')),
      'soul/chat.interrupt': (a) => act('talk.soul-interrupt', pick(a, 'chat')),
    },
    events: {
      'direct.events': (b) => emit('for-agents', 'direct.events', b),
      'direct.card': (b) => emit('for-agents', 'direct.card', b),
      'direct.reset': (b) => emit('for-agents', 'direct.reset', b),
      'talk.control.changed': (b) => emit('for-agents', 'direct.control', b),
      'talk.soul.changed': (b) => {
        const { chat, reset, lines, view } = b as unknown as SoulNews
        if (reset) emit('soul', 'chat.reset', { chat, ...reset })
        if (lines) emit('soul', 'chat.lines', { chat, ...lines })
        if (view) emit('soul', 'chat.view', { chat, view })
      },
      'talk.channels.changed': (b) => {
        const rows = b.channels as TalkChannel[]
        channels.tell((at) => {
          for (const c of rows) at.set(c.id, c)
          for (const { id, ...to } of (b.moved ?? []) as TalkMoved[]) move(at, id, () => to)
        }, b)
        for (const c of rows) emit('channels', 'channel', { channel: c })
      },
      'talk.lines': (b) => {
        // A house of before says only by the line, and by the state below, what they move in the list.
        channels.tellOld((at) => { for (const s of b.said as TalkSaid[]) move(at, s.channelId, (c) => { const lastAt = lastAtOf(s.line, c.lastAt); return lastAt ? { lastAt } : {} }) })
        for (const s of b.said as TalkSaid[]) if (s.what !== 'line') moved.add(s.channelId)
        saying = saying.then(async () => { for (const s of b.said as TalkSaid[]) await say(s) }).catch((e) => console.error('talk.lines', e))
      },
      'talk.state.changed': (b) => {
        const { seen = [], reads = [], doing = [], rounds = [], stale = [] } = b as Partial<TalkState>
        channels.tellOld((at) => { for (const s of seen) move(at, s.channelId, () => ({ seenByUser: s.seenByUser })) })
        for (const s of seen) emit('channels', 'seen', s)
        for (const r of reads) emit('channels', 'read', r)
        for (const d of doing) emit('channels', 'doing', d)
        for (const r of rounds) emit('channels', 'round', r)
        for (const channelId of stale) emit('channels', 'stale', { channelId })
      },
    },
    lost: () => { behind = true; channels.lost(); quiet.clear(); moved.clear() },
  }
}
