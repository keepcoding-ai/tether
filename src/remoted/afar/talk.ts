// The portal's half of the family `talk` (src/remote/afar/talk.ts): the channels as the app's own view reads them, and what of the
// Direto no line of today gives (src/remoted/direct.ts and ../house.ts answer the rest). The list of channels is read from
// tetherd once and kept by its events; the lines go as they are said, whole for the channels some screen has open and only
// their beginning for the others, which need it for the marks alone.
import { randomBytes } from 'node:crypto'
import { DIRECT_EVENT, DIRECT_TEXT_MAX } from '../../remote/direct.ts'
import type { AfarOp } from '../../remote/afar/index.ts'
import { PAGE_CHARS } from '../../remote/afar/kinds.ts'
import { controlAllowed, isCall, isCursor, lastAtOf, roundCounts, soulLine, soulView, type SoulLineBody, type SoulNews, TALK_EVT, TALK_PAGE_MAX, TALK_WRITES, talkAsks, talkChannel, talkLine, talkPoll, type TalkChannel, type TalkMark, type TalkMoved, type TalkSaid, type TalkState } from '../../remote/afar/talk.ts'
import { arr, int, iso, label, multiline, name64, rec } from '../../remote/clean.ts'
import { RES_STATUS } from '../../remote/index.ts'
import { isTalkRefusal, SAY_TEXT_MAX, TALK_REFUSALS } from '../../remote/talk.ts'
import { ReadError, SharedRead } from '../reads.ts'
import { WriteError } from '../writes.ts'
import { Ledger } from './digest.ts'
import { answer, badRequest, listAnswer, notImplemented, parts, refusal, refused, steps, type AfarAnswer, type AfarDue, type AfarFamily, type AfarHouse, type AfarNews } from './kinds.ts'

const ID = /^[\w.:-]{1,64}$/
const ASK = /^[a-z0-9]{1,64}$/
const STATE = /^[a-z][a-z-]{0,31}$/
/** The channels whose lines go whole: those a screen read a page of lately. */
const OPEN_MAX = 256
/** What waits for the tick at most; over it the screens read their channels again. */
const SAID_MAX = 500
/** The Soul's tabs some device joined, and the lines of one that wait for the tick; over it the page is read again. */
const SOULS_MAX = 64
const SOUL_LINES_MAX = 200
const CHOICE = /^[\w-]{1,32}$/
const EXT = 'channels'
const CHANNEL_EVENTS = [TALK_EVT.talkChannels.name, TALK_EVT.talkLines.name, TALK_EVT.talkState.name]

const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v)
const isSeq = (v: unknown): v is number => int(v, 1) !== undefined
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const texts = (v: unknown, max: number): string[] | undefined => (Array.isArray(v) && v.length <= max && v.every((x) => isText(x, 64)) ? (v as string[]) : undefined)

/** The answers to an agent's questions, rebuilt: the options by their number, and a text of the person's own. */
function answersOf(v: unknown): { choices: number[]; text?: string }[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > 16) return undefined
  const out: { choices: number[]; text?: string }[] = []
  for (const x of v) {
    const { choices, text } = rec(x)
    if (!Array.isArray(choices) || choices.length > 64 || !choices.every((n) => int(n, 0, 64) !== undefined) || (text !== undefined && !isText(text, 4000))) return undefined
    out.push({ choices: choices as number[], ...(text !== undefined ? { text: text as string } : {}) })
  }
  return out
}

/** The arguments of a page of members: the extension's own filters, each of its shape. The agents alone, as every screen asks them (extensions/channels/renderer/members-ask.ts). */
function memberArgs(b: Record<string, unknown>): Record<string, unknown> | undefined {
  const { channel, cursor, limit, query, desks, states, last } = b
  if (!isId(channel)) return undefined
  const lists = { desks: desks === undefined ? undefined : texts(desks, 512), states: states === undefined ? undefined : texts(states, 8), last: last === undefined ? undefined : texts(last, 1024) }
  if ((desks !== undefined && !lists.desks) || (states !== undefined && !lists.states) || (last !== undefined && !lists.last)) return undefined
  if ((cursor !== undefined && !isText(cursor, 512)) || (limit !== undefined && int(limit, 1, 200) === undefined) || (query !== undefined && !isText(query, 128))) return undefined
  return Object.fromEntries(Object.entries({ channel, agents: true, cursor, limit, query, ...lists }).filter(([, v]) => v !== undefined))
}

/** A refusal of the channels goes by its code, as in the lines of today. */
function told(e: unknown, target?: string): AfarAnswer {
  if ((e instanceof ReadError || e instanceof WriteError) && e.why === 'refused' && isTalkRefusal(e.code)) return refused(TALK_REFUSALS[e.code], e.code, target)
  const r = refusal(e)
  return target === undefined ? r : { ...r, target }
}

export function talkFamily(h: AfarHouse): AfarFamily {
  // ---- the channels, whole once and then by tetherd's events
  const channels = new Ledger<TalkChannel>(randomBytes(4).toString('hex'))
  let known = false
  /** The person's name in the channels, as the last read of the list said it. */
  let moderator: string | undefined
  /** What changed while the list was on its way: the event is newer. */
  let ahead: Map<string, TalkChannel> | undefined
  let flight: Promise<void> | undefined
  /** The channels whose record changed since the last event; of the others that changed, only the last speech or what the person saw did. */
  const renewed = new Set<string>()
  /** An event's record may not say when the channel was last used (its first message is yet to come, or was not looked for): what the list said stays. */
  const dated = (row: TalkChannel, was: TalkChannel | undefined): TalkChannel => (row.lastAt === undefined && was?.lastAt !== undefined ? { ...row, lastAt: was.lastAt } : row)
  const readChannels = (): Promise<void> => {
    if (flight) return flight
    ahead = new Map()
    return (flight = (async () => {
      const got = rec(await h.reads!.read('talk.list', { closed: true })), list = got.channels
      moderator = name64(rec(got.moderator).name) || undefined
      // Who is in each: the marks say it for every open channel in one read; without them the screen asks channel by channel.
      const marks = await h.reads!.read('channels.marks', {}).catch(() => undefined)
      const ids = new Map(arr(rec(marks).channels, 4096).map((m) => [rec(m).channel, arr(rec(m).members, 1024).filter(isId)]))
      channels.all(arr(list, 4096).flatMap((c) => { const row = talkChannel(c, h.home, ids.get(rec(c).id)); return row ? [[row.id, row] as const] : [] }))
      for (const [id, row] of ahead!) channels.set(id, dated(row, channels.get(id)))
      known = true
    })().finally(() => { flight = undefined; ahead = undefined }))
  }

  // ---- what was said, and the small things that keep only their last value
  /** The channels some screen has a page of, the one read last at the end. */
  const open = new Set<string>()
  let said: TalkSaid[] = []
  let stale = new Set<string>()
  const seen = new Map<string, number>(), reads = new Map<string, Map<string, number>>(), doing = new Map<string, TalkState['doing'][number]>(), rounds = new Map<string, Record<string, unknown>>()
  let controls: unknown[] = []
  const opened = (id: string): void => {
    open.delete(id)
    open.add(id)
    if (open.size > OPEN_MAX) open.delete(open.values().next().value!)
  }
  const forget = (): void => { said = []; stale.clear(); open.clear(); seen.clear(); reads.clear(); doing.clear(); rounds.clear() }
  /** Somebody follows, or is about to: with nobody, what is said is not kept. */
  let heard = false

  // ---- the Soul's tabs
  const souls = new Map<string, { lines: Map<number, SoulLineBody>; epoch: string; reset?: SoulNews['reset']; view?: SoulNews['view'] }>()
  const joined = (chat: string): void => {
    const at = souls.get(chat)
    souls.delete(chat)
    souls.set(chat, at ?? { lines: new Map(), epoch: '' })
    if (souls.size > SOULS_MAX) souls.delete(souls.keys().next().value!)
  }
  function hearSoul(name: string, p: Record<string, unknown>): void {
    const at = typeof p.chat === 'string' ? souls.get(p.chat) : undefined
    if (!at) return
    const epoch = isCall(p.epoch) ? p.epoch : ''
    if (name === 'chat.view') { at.view = soulView(p.view, h.home); return }
    if (name === 'chat.reset') { at.lines.clear(); at.reset = { epoch, degraded: p.degraded === true }; return }
    if (name !== 'chat.lines') return
    if (epoch !== at.epoch) { at.lines.clear(); at.epoch = epoch }
    for (const l0 of arr(p.events, SOUL_LINES_MAX)) { const l = soulLine(l0, h.home); if (l) at.lines.set(l.pos, l) }
    if (at.lines.size >= SOUL_LINES_MAX) { at.lines.clear(); at.reset = { epoch, degraded: false } }
  }
  const soulNews = (): SoulNews[] => [...souls].flatMap(([chat, at]) => {
    const out: SoulNews[] = []
    if (at.reset) out.push({ chat, reset: at.reset })
    for (const events of parts([...at.lines.values()], PAGE_CHARS)) out.push({ chat, lines: { epoch: at.epoch, events } })
    if (at.view) out.push({ chat, view: at.view })
    at.lines.clear()
    delete at.reset
    delete at.view
    return out
  })

  // ---- what waits for the person: only the channels the marks say have something are read
  const marks = new SharedRead(async (): Promise<TalkMark[]> => {
    const out: TalkMark[] = []
    for (const m0 of arr(rec(await h.reads!.read('talk.marks', {})).channels, 4096)) {
      const m = rec(m0), channel = m.channel
      if (!isId(channel) || ![m.unread, m.toMe, m.asks, m.owed].some((n) => (int(n) ?? 0) > 0)) continue
      const past = int(m.seen) ?? 0
      const [page, asks] = await Promise.all([h.reads!.read('talk.page', { channel, limit: TALK_PAGE_MAX }), h.reads!.read('talk.asks', { channel })])
      // A poll that waits keeps its question whatever she saw.
      const lines = arr(rec(page).lines, TALK_PAGE_MAX).filter((l) => (int(rec(l).seq) ?? 0) > past || rec(l).kind === 'poll')
      out.push({ channel, lines: lines.flatMap((l) => talkLine(l, h.home, true) ?? []), ...talkAsks(asks) })
    }
    return out
  }, { now: () => h.now() })

  async function serve(op: AfarOp, body: Record<string, unknown>, barred: () => boolean): Promise<AfarAnswer> {
    const { reads: from, writes } = h
    if (!from) return notImplemented()
    const { channel, after, slotId, chat } = body
    if (after !== undefined && !isId(after)) return badRequest()
    try {
      switch (op) {
        case 'talk.list': {
          if (body.since !== undefined && typeof body.since !== 'string') return badRequest()
          if (!known) await readChannels()
          heard = true
          if (channel === undefined) {
            channels.follow()
            const { rows, ...at } = listAnswer(channels, body)
            return answer(op, { channels: rows, ...at, moderator }, { follow: CHANNEL_EVENTS })
          }
          if (!isId(channel)) return badRequest()
          const row = channels.get(channel)
          return row ? answer(op, { channels: [row], mark: channels.mark }) : refused(RES_STATUS.notFound, 'unknown-channel')
        }
        case 'talk.marks': return answer(op, { marks: await marks.get(), after })
        case 'talk.page': {
          const { before, limit } = body
          if (!isId(channel) || (before !== undefined && !isSeq(before)) || (limit !== undefined && int(limit, 1, TALK_PAGE_MAX) === undefined)) return badRequest()
          // Before the read: a line said while it is on its way goes whole.
          opened(channel)
          return answer(op, { answer: await from.read(op, { channel, limit: limit ?? TALK_PAGE_MAX, ...(before !== undefined ? { before } : {}) }), home: h.home })
        }
        case 'talk.members': {
          const args = memberArgs(body)
          return args ? answer(op, { answer: await from.read(op, args), home: h.home }) : badRequest()
        }
        case 'talk.asks':
        case 'talk.pins':
          return isId(channel) ? answer(op, { answer: await from.read(op, { channel }), home: h.home }) : badRequest()
        case 'talk.round': {
          const { seq, state, limit, cursor } = body
          if (!isId(channel) || !isSeq(seq) || (state !== undefined && !(typeof state === 'string' && STATE.test(state))) || (limit !== undefined && int(limit, 1, 200) === undefined) || (cursor !== undefined && !isText(cursor, 512))) return badRequest()
          return answer(op, { answer: await from.read(op, Object.fromEntries(Object.entries({ channel, seq, state, limit, cursor }).filter(([, v]) => v !== undefined))), home: h.home })
        }
        case 'talk.controls':
          return isId(slotId) ? answer(op, { answer: await from.read(op, { slot: slotId }), home: h.home }, { follow: [TALK_EVT.talkControl.name] }) : badRequest()
        case 'talk.soul': {
          // Only a tab the PC has open: tetherd starts none for a device, and says so.
          if (!isId(chat)) return badRequest()
          // Before the read, for what is said while it is on its way; and after it, for a tick with nobody following lets go of the tabs.
          joined(chat)
          const view = await from.read(op, { chat })
          joined(chat)
          return answer(op, { answer: view, home: h.home }, { follow: [TALK_EVT.talkSoul.name] })
        }
        case 'talk.soul-read': {
          const { cursor, limit } = body
          if (!isId(chat) || (cursor !== undefined && !isCursor(cursor)) || (limit !== undefined && int(limit, 1, TALK_PAGE_MAX) === undefined)) return badRequest()
          return answer(op, { answer: await from.read(op, { chat, limit: limit ?? 20, ...(cursor !== undefined ? { cursor } : {}) }), home: h.home })
        }
      }
    } catch (e) { return told(e) }
    if (!writes) return notImplemented()
    const target = op.startsWith('talk.soul') ? chat : slotId ?? channel
    if (!isId(target)) return badRequest()
    const write = async (op: keyof typeof TALK_WRITES, args: Record<string, unknown>): Promise<AfarAnswer> => {
      if (barred()) return refused(RES_STATUS.failed, 'failed', target)
      try { return answer(op, { answer: await writes.write(op, args).answer, home: h.home } as never, { target }) } catch (e) { return told(e, target) }
    }
    const act = (op: keyof typeof TALK_WRITES, args: Record<string, unknown>): Promise<AfarAnswer> => write(op, { slot: target, ...args })
    const { seq, text } = body
    switch (op) {
      case 'talk.reply': {
        const answers = answersOf(body.answers)
        return typeof body.ask === 'string' && ASK.test(body.ask) && answers ? act(op, { ask: body.ask, answers }) : badRequest()
      }
      case 'talk.interrupt': return act(op, {})
      case 'talk.control': return controlAllowed(body.id, body.value) ? act(op, { id: body.id, value: body.value }) : badRequest()
      case 'talk.edit': return isSeq(seq) && isText(text, SAY_TEXT_MAX) && multiline(text).trim() !== '' ? write(op, { channel: target, seq, text: multiline(text) }) : badRequest()
      case 'talk.pin':
      case 'talk.unpin': return isSeq(seq) ? write(op, { channel: target, seq }) : badRequest()
      case 'talk.quiet': return typeof body.on === 'boolean' ? write(op, { channel: target, on: body.on }) : badRequest()
      case 'talk.soul-send': return isText(text, DIRECT_TEXT_MAX) && multiline(text).trim() !== '' ? write(op, { chat: target, text: multiline(text) }) : badRequest()
      case 'talk.soul-interrupt': return write(op, { chat: target })
      case 'talk.soul-answer': {
        const { id, choice } = body
        const answers = body.answers === undefined ? undefined : answersOf(body.answers)
        if (!isCall(id) || (choice === undefined) === (answers === undefined) || (choice !== undefined && !(typeof choice === 'string' && CHOICE.test(choice)))) return badRequest()
        return write(op, { chat: target, id, ...(answers ? { answers } : { choice }) })
      }
    }
    return notImplemented()
  }

  function hear(name: string, p: Record<string, unknown>): void {
    if (name === 'channel') {
      const row = talkChannel(p.channel, h.home)
      if (!row) return
      ahead?.set(row.id, row)
      if (!known) return
      channels.set(row.id, dated(row, channels.get(row.id)))
      renewed.add(row.id)
      return
    }
    const id = p.channelId
    if (!isId(id)) return
    if (name === 'seen') {
      const at = int(p.seenByUser)
      if (at === undefined) return
      const row = channels.get(id)
      if (row) channels.set(id, { ...row, seenByUser: at })
      if (heard) seen.set(id, at)
      return
    }
    if (name === 'line') {
      const row = channels.get(id), lastAt = row && lastAtOf(p.line, row.lastAt)
      if (row && lastAt) channels.set(id, { ...row, lastAt })
    }
    if (!heard) return
    switch (name) {
      case 'line': case 'reaction': case 'poll': {
        if (stale.has(id)) return
        if (said.length >= SAID_MAX) { stale = new Set([...stale, ...said.map((s) => s.channelId), id]); said = []; return }
        const brief = !open.has(id), line = talkLine(p.line, h.home, brief)
        if (!line) return
        const poll = p.poll ? talkPoll(p.poll) : undefined
        said.push({ what: name, channelId: id, room: channels.get(id)?.name ?? '', line, ...(poll ? { poll } : {}), ...(brief ? { brief: true } : {}) })
        return
      }
      case 'read': {
        if (!open.has(id)) return
        const at = reads.get(id) ?? new Map<string, number>()
        for (const r0 of arr(p.reads, 1024)) { const r = rec(r0), seq = int(r.seq); if (isId(r.member) && seq !== undefined) at.set(r.member, seq) }
        reads.set(id, at)
        return
      }
      case 'doing':
        if (open.has(id) && isId(p.member)) doing.set(`${id}/${p.member}`, { channelId: id, member: p.member, name: name64(p.name), text: typeof p.text === 'string' ? label(p.text, 160, h.home) : null })
        return
      case 'round': {
        const seq = int(p.seq, 1), closed = rec(p.closed), at = iso(closed.at), by = typeof closed.by === 'string' && STATE.test(closed.by) ? closed.by : 'owner'
        if (open.has(id) && seq) rounds.set(`${id}/${seq}`, { channelId: id, seq, counts: roundCounts(p.counts), ...(at ? { closed: { at, by } } : {}) })
      }
    }
  }

  return {
    serve,
    news(n: AfarNews): void {
      if (n.t !== 'ext-event') return
      if (n.ext === EXT) hear(n.name, rec(n.payload))
      else if (n.ext === 'soul') hearSoul(n.name, rec(n.payload))
      else if (n.ext === 'for-agents' && n.name === DIRECT_EVENT.control && controls.length < 64) controls.push(n.payload)
    },
    take(_nowMs, followed): AfarDue[] {
      const due: AfarDue[] = []
      const { talkChannels, talkLines, talkState, talkControl, talkSoul } = TALK_EVT
      if (!followed(talkSoul.name)) souls.clear()
      else for (const src of soulNews()) due.push({ line: talkSoul, src })
      if (followed(talkControl.name)) for (const payload of controls) due.push({ line: talkControl, src: { payload, home: h.home } })
      controls = []
      if (!followed(talkLines.name)) { channels.unfollow(); renewed.clear(); if (heard) { heard = false; forget() } return due }
      const n = channels.news()
      if (n) {
        const moved = n.rows.filter((c) => !renewed.has(c.id)).map((c): TalkMoved => ({ id: c.id, seenByUser: c.seenByUser, ...(typeof c.lastAt === 'string' ? { lastAt: c.lastAt } : {}) }))
        const srcs = [...parts(n.rows.filter((c) => renewed.has(c.id)), PAGE_CHARS).map((channels) => ({ channels })), ...parts(moved, PAGE_CHARS).map((m) => ({ channels: [], moved: m }))]
        for (const src of steps<{ channels: TalkChannel[]; moved?: TalkMoved[] }>(srcs, n)) due.push({ line: talkChannels, src })
      }
      renewed.clear()
      for (const part of parts(said, PAGE_CHARS)) due.push({ line: talkLines, src: { said: part } })
      const state: TalkState = {
        seen: [...seen].map(([channelId, seenByUser]) => ({ channelId, seenByUser })),
        reads: [...reads].map(([channelId, at]) => ({ channelId, reads: [...at].map(([member, seq]) => ({ member, seq })) })),
        doing: [...doing.values()], rounds: [...rounds.values()], stale: [...stale],
      }
      if (Object.values(state).some((v) => v.length > 0)) due.push({ line: talkState, src: state })
      said = []
      stale = new Set()
      seen.clear(); reads.clear(); doing.clear(); rounds.clear()
      return due
    },
  }
}
