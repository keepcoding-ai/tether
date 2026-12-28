// The family `talk` of the screen afar: the channels and the Direto. ./kinds.ts says what a family is; the portal's half is
// src/remoted/afar/talk.ts, the device's remote/web/src/afar/talk.ts. What already crosses by a line of today (`direct.*`, the
// writes of `channels.*`) goes by it; the lines here are what the app's own view of a channel needs and no line of today gives.
//
// Every shape is an allow list. What a person or an agent wrote crosses as it is, less the controls (../clean.ts multiline), as in
// `channels.page`; an attachment goes by its name and size, never by its path; what the machine fills names no path.
import { arr, ID_RE, int, iso, label, multiline, name64, oneOf, opt, pathsOut, rec } from '../clean.ts'
import type { EvtLine, OpRule } from '../scopes.ts'
import { all, op, pageOf, pending, type Asks } from './kinds.ts'

/** The scopes a line of this family may ask. */
export const TALK_SCOPES = ['channels', 'direct', 'direct:write', 'manage:destructive'] as const

export const TALK_CODES = {
  'talk.list': 0x0a00,
  'talk.page': 0x0a01,
  'talk.members': 0x0a02,
  'talk.asks': 0x0a03,
  'talk.pins': 0x0a04,
  'talk.marks': 0x0a05,
  'talk.round': 0x0a06,
  'talk.controls': 0x0a07,
  'talk.reply': 0x0a10,
  'talk.interrupt': 0x0a11,
  'talk.control': 0x0a12,
} as const

/**
 * Reading is `channels` / `direct`, as the lines of today. Answering all of an agent's questions is what `direct.answer` is for
 * one; stopping its turn takes nothing from it that a next word does not give back. A control never gives an agent more power
 * (`controlAllowed`): that is not an act of an unlocked device alone.
 */
export const TALK_LINES = {
  'talk.list': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['after', 'channel'], pipe: ['ext-request'] },
  'talk.page': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel', 'before', 'limit'], pipe: ['ext-request'] },
  'talk.members': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel', 'cursor', 'limit', 'query', 'desks', 'states', 'last'], pipe: ['ext-request'] },
  'talk.asks': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel'], pipe: ['ext-request'] },
  'talk.pins': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel'], pipe: ['ext-request'] },
  'talk.marks': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['after'], pipe: ['ext-request'] },
  'talk.round': { scope: 'channels', presence: 'unlocked', mutates: false, gesture: false, body: ['channel', 'seq', 'state', 'limit', 'cursor'], pipe: ['ext-request'] },
  'talk.controls': { scope: 'direct', presence: 'unlocked', mutates: false, gesture: false, body: ['slotId'], pipe: ['ext-request'] },
  'talk.reply': { scope: 'direct:write', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'ask', 'answers'], pipe: ['ext-request'] },
  'talk.interrupt': { scope: 'direct:write', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId'], pipe: ['ext-request'] },
  'talk.control': { scope: 'direct:write', presence: 'unlocked', mutates: true, gesture: true, body: ['slotId', 'id', 'value'], pipe: ['ext-request'] },
} as const satisfies { readonly [K in keyof typeof TALK_CODES]: OpRule }

/**
 * What changed: the channels that are not as last told, the lines said since, and the small things that only have a last value
 * (who read, the person's own mark, what a member is doing, the counts of a round). The Direto's feed has its own events.
 */
export const TALK_EVT = {
  talkChannels: { code: 0x0a00, name: 'talk.channels.changed', scope: 'channels', presence: 'unlocked' },
  talkLines: { code: 0x0a01, name: 'talk.lines', scope: 'channels', presence: 'unlocked' },
  talkState: { code: 0x0a02, name: 'talk.state.changed', scope: 'channels', presence: 'unlocked' },
  talkControl: { code: 0x0a03, name: 'talk.control.changed', scope: 'direct', presence: 'unlocked' },
} as const satisfies Record<string, EvtLine>

/** What the portal may send tetherd for these lines (src/remoted/reach.ts): the types of the pipe, their fields, the extension pairs. */
export const TALK_PIPE = {} as const
export const TALK_ARGS = {} as const
export const TALK_READS = {
  'talk.list': { ext: 'channels', name: 'list' },
  'talk.page': { ext: 'channels', name: 'history' },
  'talk.members': { ext: 'channels', name: 'members' },
  'talk.asks': { ext: 'channels', name: 'asks' },
  'talk.pins': { ext: 'channels', name: 'pins' },
  // The channels with something for her, by the marks; what waits in each, by its history and its asks.
  'talk.marks': { ext: 'channels', name: 'marks' },
  'talk.round': { ext: 'channels', name: 'round' },
  'talk.controls': { ext: 'for-agents', name: 'direct.controls' },
} as const
export const TALK_WRITES = {
  'talk.reply': { ext: 'for-agents', name: 'direct.reply' },
  'talk.interrupt': { ext: 'for-agents', name: 'direct.interrupt' },
  'talk.control': { ext: 'for-agents', name: 'direct.control' },
} as const

// ---- projections: the shapes are the channels extension's own (extensions/channels/rules.ts, daemon/requests.ts), field by field

/** The most of a speech a page carries; a longer one says that the rest is on the computer. */
export const TALK_BODY_MAX = 16_000
/** What a line of a channel nobody here has open carries: enough for the marks and a notice. */
export const TALK_BRIEF_MAX = 240
export const TALK_PAGE_MAX = 50
const CUT = '\n\n… (o resto desta fala está no computador)'
const MIME_RE = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/
const WORD_RE = /^[a-z][a-z0-9-]{0,31}$/
const CODE_RE = /^[\w.:-]{1,64}$/
type Home = string | undefined
type Obj = Record<string, unknown>

const idOf = (v: unknown): string | undefined => (typeof v === 'string' && ID_RE.test(v) ? v : undefined)
const word = (v: unknown): string | undefined => (typeof v === 'string' && WORD_RE.test(v) ? v : undefined)
const yes = (v: unknown): true | undefined => (v === true ? true : undefined)
const idsOf = (v: unknown, max = 1024): string[] => arr(v, max).flatMap((x) => idOf(x) ?? [])
const prose = (v: unknown, max: number): string => {
  const s = typeof v === 'string' ? multiline(v) : ''
  return s.length <= max ? s : s.slice(0, max).replace(/[\ud800-\udbff]$/, '') + (max === TALK_BODY_MAX ? CUT : '…')
}
const emojiOf = (v: unknown): string => (typeof v === 'string' ? multiline(v).slice(0, 32) : '')
const personOf = (v: unknown): { id: string; name: string } => { const p = rec(v); return { id: idOf(p.id) ?? '', name: name64(p.name) } }
const stamp = (v: unknown): Obj | undefined => { const s = rec(v), at = iso(s.at); return at ? opt<Obj>({ at }, { by: idOf(s.by) }) : undefined }

/** A channel as the app lists it (ChannelSummary); `memberIds`: who is in it, for a list that would otherwise ask channel by channel. */
export interface TalkChannel { id: string; name: string; title: string; members: number; seenByUser: number; memberIds?: string[]; [k: string]: unknown }

/** From a summary (`members` a count) or from the record an event carries (`members` a map). */
export function talkChannel(v: unknown, home: Home, memberIds?: readonly string[]): TalkChannel | undefined {
  const c = rec(v), id = idOf(c.id)
  if (!id) return undefined
  const owner = rec(c.owner), ended = rec(c.ownerEnded), quiet = rec(c.quiet), reserved = rec(c.reserved)
  const endedAt = iso(ended.at), quietSince = iso(quiet.since), reservedSince = iso(reserved.since), ownerId = idOf(owner.id)
  const ids = memberIds ? [...memberIds] : c.members && typeof c.members === 'object' ? Object.keys(c.members).flatMap((x) => idOf(x) ?? []) : undefined
  return opt<TalkChannel>({
    id, name: name64(c.name), title: label(c.title, 256, home),
    owner: owner.kind === 'agent' && ownerId ? { kind: 'agent', id: ownerId, name: name64(owner.name) } : { kind: 'user' },
    members: int(c.members) ?? ids?.length ?? 0, seenByUser: int(c.seenByUser) ?? 0, createdAt: iso(c.createdAt) ?? '',
  }, {
    desk: idOf(c.desk), memberIds: c.closed ? undefined : ids,
    ownerEnded: endedAt ? { at: endedAt, name: name64(ended.name), why: word(ended.why) ?? 'left' } : undefined,
    closed: c.closed ? stamp(c.closed) : undefined,
    quiet: quietSince ? { since: quietSince, by: idOf(quiet.by) ?? 'user' } : undefined,
    starred: yes(c.starred),
    reserved: reservedSince ? { since: reservedSince, heard: idsOf(reserved.heard) } : undefined,
    audRev: int(c.audRev, 1), kind: c.kind === 'broadcast' ? 'broadcast' : undefined,
  })
}

const pollSpec = (p: Obj, max: number): Obj => ({
  type: p.type === 'ok' ? 'ok' : 'choice', question: prose(p.question, Math.min(max, 2000)), options: arr(p.options, 6).map((o) => prose(o, 300)),
  to: arr(p.to, 512).map(personOf), closesAt: iso(p.closesAt) ?? '',
})
const reasonOf = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? prose(v, 1000) : undefined)
/** An open poll with the votes now; the receipts of its deliveries stay home. */
export function talkPoll(v: unknown): Obj | undefined {
  const p = rec(v), seq = int(p.seq, 1)
  if (seq === undefined) return undefined
  const votes = Object.entries(rec(p.votes)).slice(0, 512).flatMap(([who, x]) => {
    const w = rec(x), option = int(w.option, 1, 6)
    return idOf(who) && option ? [[who, opt<Obj>({ option, at: iso(w.at) ?? '', name: name64(w.name) }, { reason: reasonOf(w.reason) })] as const] : []
  })
  return opt<Obj>({ ...pollSpec(p, 2000), seq, author: personOf(p.author), votes: Object.fromEntries(votes) }, { afar: yes(p.afar) })
}
function pollResult(v: unknown): Obj | undefined {
  const r = rec(v), poll = int(r.poll, 1), by = word(r.by)
  if (poll === undefined || !by) return undefined
  return opt<Obj>({
    poll, by,
    tally: arr(r.tally, 6).map((x) => { const t = rec(x); return { option: int(t.option, 1, 6) ?? 0, text: prose(t.text, 300), voters: arr(t.voters, 512).map((w) => opt<Obj>(personOf(w), { reason: reasonOf(rec(w).reason) })) } }),
    missing: arr(r.missing, 512).flatMap((m) => { const why = word(rec(m).why); return why ? [{ ...personOf(m), why }] : [] }),
  }, { closer: r.closer ? personOf(r.closer) : undefined, away: yes(r.away) })
}

const names = (v: unknown, max = 512): string[] | undefined => (Array.isArray(v) ? arr(v, max).map(name64).filter((n) => n !== '') : undefined)
/** Whom a broadcast's message reached and the filter it was said with. */
function lineTarget(v: unknown): Obj | undefined {
  if (!v) return undefined
  const t = rec(v), s = rec(t.spec)
  const from = (Array.isArray(s.from) ? s.from : s.from ? [s.from] : []).slice(0, 16).flatMap((x: unknown) => {
    const f = rec(x), seq = int(f.seq, 1)
    return seq ? [opt<Obj>({ seq }, { options: Array.isArray(f.options) ? arr(f.options, 6).flatMap((o) => int(o, 1, 6) ?? []) : undefined, replied: yes(f.replied), notReplied: yes(f.notReplied), received: yes(f.received) })] : []
  })
  return opt<Obj>({ ids: idsOf(t.ids) }, {
    spec: t.spec ? opt<Obj>({}, { desks: names(s.desks), states: Array.isArray(s.states) ? arr(s.states, 3).flatMap((x) => word(x) ?? []) : undefined, names: names(s.names), from: from.length ? from : undefined, except: names(s.except), plus: names(s.plus) }) : undefined,
  })
}

/** A line of a channel (rules.ts Line). `brief`: for a channel no screen has open; its text is only a beginning. */
export function talkLine(v: unknown, home: Home, brief = false): Obj | undefined {
  const l = rec(v), seq = int(l.seq, 1), kind = oneOf(l.kind, ['message', 'notice', 'reaction', 'poll', 'vote'] as const)
  if (seq === undefined || !kind) return undefined
  const from = rec(l.from), ev = rec(l.event), react = rec(l.react), vote = rec(l.vote), amend = rec(l.amend)
  const max = brief ? TALK_BRIEF_MAX : TALK_BODY_MAX
  const type = word(ev.type), on = int(react.seq, 1), amended = int(amend.seq, 1), pinned = int(rec(l.pin).seq, 1), poll = int(vote.poll, 1), option = int(vote.option, 1, 6), round = int(rec(l.round).seq, 1)
  return opt<Obj>({
    seq, at: iso(l.at) ?? '', kind, from: { id: idOf(from.id) ?? '', name: name64(from.name), role: word(from.role) ?? 'member' },
    // A notice is the tether's own text: the machine wrote it.
    body: prose(kind === 'notice' && typeof l.body === 'string' ? pathsOut(l.body, home) : l.body, max),
  }, {
    to: names(l.to, 64), replyTo: int(l.replyTo, 1),
    event: type ? opt<Obj>({ type }, { who: idOf(ev.who), by: idOf(ev.by) }) : undefined,
    react: on ? { seq: on, emoji: emojiOf(react.emoji), op: react.op === 'remove' ? 'remove' : 'add' } : undefined,
    poll: kind === 'poll' && l.poll ? pollSpec(rec(l.poll), max) : undefined,
    vote: poll && option ? opt<Obj>({ poll, option }, { reason: reasonOf(vote.reason) }) : undefined,
    result: l.result ? pollResult(l.result) : undefined,
    amend: amended ? opt<Obj>({ seq: amended }, { body: typeof amend.body === 'string' ? prose(amend.body, max) : undefined }) : undefined,
    pin: pinned ? { seq: pinned } : undefined,
    editedAt: iso(l.editedAt), deletedAt: iso(l.deletedAt),
    // The app's view names a file by its path: here that is its name and its place in the line, which lead nowhere.
    files: Array.isArray(l.files) && l.files.length ? arr(l.files, 32).map((x, i) => { const f = rec(x), name = label(f.name, 128, home); return { name, path: `${seq}.${i}:${name.replace(/[\\/]/g, '')}`, size: int(f.size) ?? 0, type: typeof f.type === 'string' && MIME_RE.test(f.type) ? f.type : '' } }) : undefined,
    afar: yes(l.afar), reserved: yes(l.reserved), target: brief ? undefined : lineTarget(l.target), quick: yes(l.quick), mode: l.mode === 'open' ? 'open' : undefined,
    round: round ? { seq: round } : undefined,
  })
}

const pinRow = (v: unknown): Obj[] => { const p = rec(v), seq = int(p.seq, 1); return seq ? [{ seq, author: name64(p.author), authorId: idOf(p.authorId) ?? '', text: prose(p.text, 200), at: iso(p.at) ?? '' }] : [] }
const pinsOf = (s: { answer: unknown }): { pins: Obj[] } => ({ pins: arr(rec(s.answer).pins, 32).flatMap(pinRow) })

interface Answered { answer: unknown; home: Home }

/** A page in the shape of the extension's own `history`; the oldest lines go when it is over a page's size, and `more` says so. */
function page(s: Answered): Obj {
  const a = rec(s.answer)
  let size = 0
  const kept: Obj[] = []
  const lines = arr(a.lines, TALK_PAGE_MAX).flatMap((l) => talkLine(l, s.home) ?? [])
  for (let i = lines.length - 1; i >= 0; i--) {
    size += JSON.stringify(lines[i]).length
    if (kept.length > 0 && size > 64 * 1024) break
    kept.unshift(lines[i]!)
  }
  const has = new Set(kept.map((l) => l.seq))
  const about = (v: unknown): number | undefined => { const seq = int(rec(v).seq, 1); return seq !== undefined && has.has(seq) ? seq : undefined }
  return opt<Obj>({
    channel: talkChannel(a.channel, s.home) ?? {}, lines: kept,
    reactions: arr(a.reactions, TALK_PAGE_MAX).flatMap((r) => { const seq = about(r); return seq ? [{ seq, tallies: arr(rec(r).tallies, 32).map((t) => opt<Obj>({ emoji: emojiOf(rec(t).emoji), by: arr(rec(t).by, 128).map(personOf) }, { name: word(rec(t).name) })) }] : [] }),
    polls: arr(a.polls, TALK_PAGE_MAX).flatMap((p) => { const seq = about(p), r = rec(p); return seq ? [opt<Obj>({ seq }, { open: r.open ? talkPoll(r.open) : undefined, result: r.result ? pollResult(r.result) : undefined, closedAt: iso(r.closedAt) })] : [] }),
    pins: arr(a.pins, 32).flatMap(pinRow),
    more: a.more === true || kept.length < lines.length, last: int(a.last) ?? 0,
    members: arr(a.members, 1024).flatMap((m) => { const r = rec(m), id = idOf(r.id); return id ? [opt<Obj>({ id, name: name64(r.name) }, { muted: yes(r.muted), deafened: yes(r.deafened), outside: yes(r.outside) })] : [] }),
    moderator: { name: name64(rec(a.moderator).name) },
    doing: arr(a.doing, 256).flatMap((d) => { const r = rec(d), member = idOf(r.member); return member ? [{ member, name: name64(r.name), text: label(r.text, 160, s.home) }] : [] }),
  }, {})
}

function member(v: unknown): Obj[] {
  const m = rec(v), id = idOf(m.id), who = rec(m.commander), commander = idOf(who.id)
  if (!id) return []
  return [opt<Obj>({ id, name: name64(m.name), muted: m.muted === true, since: iso(m.since) ?? '', by: idOf(m.by) ?? 'user', alive: m.alive === true, path: oneOf(m.path, ['inside', 'terminal', 'wait', 'away'] as const) ?? 'away' }, {
    deafened: yes(m.deafened), outside: yes(m.outside), commander: commander ? { id: commander, name: name64(who.name) } : undefined,
    pausedSince: iso(m.pausedSince), asleep: yes(m.asleep), desk: idOf(m.desk), state: word(m.state), ended: yes(m.ended),
  })]
}
function members(s: Answered): Obj {
  const a = rec(s.answer), channel = talkChannel(a.channel, s.home) ?? {}
  if (Array.isArray(a.items)) return opt<Obj>({ channel, items: arr(a.items, 200).flatMap(member), total: int(a.total) ?? 0 }, { next: typeof a.next === 'string' ? a.next.slice(0, 512) : undefined })
  return { channel, members: arr(a.members, 1024).flatMap(member), removed: idsOf(a.removed) }
}

/** What waits for the person in one channel: the reactions that ask her and the polls that call her. */
export const talkAsks = (v: unknown): { asks: Obj[]; polls: Obj[] } => ({
  asks: arr(rec(v).asks, 256).flatMap((x) => { const a = rec(x), seq = int(a.seq, 1), on = int(a.on, 1); return seq && on ? [{ seq, on, emoji: emojiOf(a.emoji), by: name64(a.by) }] : [] }),
  polls: arr(rec(v).polls, 16).flatMap((x) => { const p = rec(x), seq = int(p.seq, 1); return seq ? [{ seq, closesAt: iso(p.closesAt) ?? '' }] : [] }),
})
/** One channel with something for her: the lines she has not seen, brief, and what waits. A channel with nothing is not here. */
export interface TalkMark { channel: string; lines: Obj[]; asks: Obj[]; polls: Obj[] }

/** A round of a broadcast: its counters and a page of its targets. */
function round(s: Answered): Obj {
  const a = rec(s.answer), r = rec(a.round), closed = rec(r.closed), closedAt = iso(closed.at)
  return opt<Obj>({
    round: opt<Obj>({ seq: int(r.seq, 1) ?? 0, kind: r.kind === 'poll' ? 'poll' : 'message', author: idOf(r.author) ?? 'user', mode: r.mode === 'open' ? 'open' : 'closed', openedAt: iso(r.openedAt) ?? '', closesAt: iso(r.closesAt) ?? '', counts: roundCounts(r.counts) }, { quick: yes(r.quick), closed: closedAt ? { at: closedAt, by: word(closed.by) ?? 'owner' } : undefined }),
    open: a.open === true, total: int(a.total) ?? 0,
    items: arr(a.items, 200).flatMap((x) => {
      const m = rec(x), id = idOf(m.id)
      return id ? [opt<Obj>({ id, name: name64(m.name), state: word(m.state) ?? 'queued' }, { at: iso(m.at), replies: Array.isArray(m.replies) ? arr(m.replies, 32).flatMap((n) => int(n, 1) ?? []) : undefined, prev: word(m.prev), woke: yes(m.woke), wake: word(m.wake), why: word(m.why) })] : []
    }),
  }, { next: typeof a.next === 'string' ? a.next.slice(0, 512) : undefined })
}
export const roundCounts = (v: unknown): Obj => Object.fromEntries(['targets', 'delivered', 'read', 'thinking', 'replied'].map((k) => [k, int(rec(v)[k]) ?? 0]))

// ---- the Direto

/** The controls a device sets, and the modes that leave an agent no freer than it is at rest. More power is not given from here. */
const CONTROLS = ['model', 'effort', 'mode', 'fast'] as const
const CALM_MODES: readonly unknown[] = ['default', 'plan']
export const controlAllowed = (id: unknown, value: unknown): boolean =>
  oneOf(id, CONTROLS) !== undefined && (typeof value === 'boolean' || (typeof value === 'string' && CODE_RE.test(value))) && (id !== 'mode' || CALM_MODES.includes(value))

/** The agent's controls with their values now; of the modes, those a device may set (the one that holds is said by its name). */
function controls(s: Answered): { controls: Obj[] } {
  return { controls: arr(rec(s.answer).controls, 16).flatMap((x) => {
    const c = rec(x), id = oneOf(c.id, CONTROLS)
    if (!id) return []
    const options = arr(c.options, 32).flatMap((o0) => {
      const o = rec(o0), value = typeof o.value === 'string' && CODE_RE.test(o.value) ? o.value : undefined
      return value === undefined ? [] : [opt<Obj>({ value, label: label(o.label, 64, s.home) }, { tone: oneOf(o.tone, ['strong', 'max', 'warn'] as const), description: typeof o.description === 'string' ? label(o.description, 200, s.home) : undefined, icon: word(o.icon), level: int(o.level, 1, 9) })]
    })
    const value = typeof c.value === 'boolean' || (typeof c.value === 'string' && CODE_RE.test(c.value)) ? c.value : undefined
    const settable = options.filter((o) => controlAllowed(id, o.value))
    const held = settable.length < options.length && !settable.some((o) => o.value === value) ? options.find((o) => o.value === value)?.label as string | undefined : undefined
    const toggle = c.kind === 'toggle'
    return [opt<Obj>({ id, label: label(c.label, 64, s.home), kind: toggle ? 'toggle' : 'choice' }, {
      options: toggle ? undefined : settable, mark: typeof c.mark === 'string' ? emojiOf(c.mark) : undefined, icon: word(c.icon), value,
      display: held ?? (typeof c.display === 'string' ? label(c.display, 64, s.home) : undefined),
    })]
  }) }
}
/** What became of an act on the agent, by its code; `reason` of a control is a sentence of the extension's, in Portuguese. */
const outcome = (s: Answered): Obj => { const a = rec(s.answer); return opt<Obj>({ state: word(a.state) ?? 'refused' }, { reason: typeof a.reason === 'string' ? label(a.reason, 300, s.home) : undefined }) }
const replied = (s: Answered): Obj => { const a = rec(s.answer); return a.ok === true ? { ok: true } : { ok: false, reason: word(a.reason) ?? 'failed' } }

type Paged = { after?: string | undefined }
const paged = <T>(name: string, rows: readonly T[], idOfRow: (r: T) => string, after: string | undefined): Obj => { const p = pageOf(rows, idOfRow, after); return { [name]: p.rows, ...(p.more ? { more: true } : {}) } }

export const TALK_RESULTS = {
  'talk.list': (s: Paged & { channels: readonly TalkChannel[] }) => paged('channels', s.channels, (c) => c.id, s.after),
  'talk.page': page,
  'talk.members': members,
  'talk.asks': (s: Answered) => talkAsks(s.answer),
  'talk.pins': pinsOf,
  'talk.marks': (s: Paged & { marks: readonly TalkMark[] }) => paged('marks', s.marks, (m) => m.channel, s.after),
  'talk.round': round,
  'talk.controls': controls,
  'talk.reply': replied,
  'talk.interrupt': outcome,
  'talk.control': outcome,
} as const satisfies { readonly [K in keyof typeof TALK_CODES]: (src: never) => unknown }

/** A line that was said, in the order tetherd said it: of the conversation, a reaction or of a poll (with the poll as it is then). */
export interface TalkSaid { what: 'line' | 'reaction' | 'poll'; channelId: string; room: string; line: Obj; poll?: Obj; brief?: true }
export interface TalkState {
  seen: { channelId: string; seenByUser: number }[]
  reads: { channelId: string; reads: { member: string; seq: number }[] }[]
  doing: { channelId: string; member: string; name: string; text: string | null }[]
  rounds: Obj[]
  /** Too much was said at once: what a screen holds of these channels is read again. */
  stale: string[]
}

export const TALK_EVENTS = {
  'talk.channels.changed': (s: { channels: readonly TalkChannel[] }) => ({ channels: s.channels }),
  'talk.lines': (s: { said: readonly TalkSaid[] }) => ({ said: s.said }),
  'talk.state.changed': (s: TalkState) => Object.fromEntries(Object.entries(s).filter(([, v]) => v.length > 0)),
  'talk.control.changed': (s: { payload: unknown; home: Home }) => { const p = rec(s.payload); return { slot: idOf(p.slot) ?? '', id: oneOf(p.id, CONTROLS) ?? '', ...outcome({ answer: p, home: s.home }) } },
} as const satisfies { readonly [K in (typeof TALK_EVT)[keyof typeof TALK_EVT]['name']]: (src: never) => unknown }

export const TALK_ASKS: Asks = {
  'ext for-agents/direct.open': op('direct.open'),
  'ext for-agents/direct.close': op('direct.close'),
  'ext for-agents/direct.read': op('direct.read'),
  'ext for-agents/direct.card': op('direct.card'),
  'ext for-agents/direct.send': op('direct.send'),
  'ext for-agents/direct.answer': op('direct.answer'),
  'ext for-agents/direct.reply': op('talk.reply'),
  'ext for-agents/direct.interrupt': op('talk.interrupt'),
  'ext for-agents/direct.controls': op('talk.controls'),
  'ext for-agents/direct.control': op('talk.control'),
  ...all('ext-event', 'for-agents/direct.events for-agents/direct.card for-agents/direct.reset', op('direct.open')),
  'ext-event for-agents/direct.control': op('talk.controls'),
  // The keys of a screen nobody knows: raw keys into an agent, which ask for the window, and its rows do not cross.
  'ext for-agents/direct.keys': pending,

  'ext channels/list': op('talk.list'),
  'ext channels/history': op('talk.page', 'talk.marks'),
  'ext channels/members': op('talk.members'),
  'ext channels/asks': op('talk.asks', 'talk.marks'),
  'ext channels/pins': op('talk.pins'),
  'ext channels/round': op('talk.round'),
  ...all('ext-event', 'channels/channel channels/line channels/reaction channels/poll channels/read channels/seen channels/round channels/doing channels/stale', op('talk.list')),
  'ext-event channels/reset': pending,
  'ext channels/marks': pending,
  ...Object.fromEntries('say seen react vote poll poll-close star create join remove mute unmute rename reopen give'.split(' ').map((n) => [`ext channels/${n}`, op(`channels.${n}`)])),
  // An act that destroys asks for its own proof, which this screen does not make yet.
  'ext channels/close': pending,
  ...all('ext', 'channels/quiet channels/deafen channels/undeafen channels/reserve channels/unreserve channels/share channels/edit channels/pin channels/unpin channels/interrupt channels/delete', pending),
  // The soul's own conversation, a Direto by another door.
  ...all('ext', 'soul/chat.open soul/chat.read soul/chat.resume soul/chat.close', pending),
  ...all('ext-event', 'soul/chat.lines soul/chat.view soul/chat.reset', pending),
}
