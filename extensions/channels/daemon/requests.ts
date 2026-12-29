// The person's requests (contract 5.2) over the extension seam of the pipe (N1): the channel's pane asks, the daemon answers.
// A thin shell over the fan-out (fanout.ts): every refusal of the rules comes back as the request's error with the same code
// as the verbs (`not-owner`, `closed`, `unknown-channel`...). The list of channels and of members is open to every client; what
// was said (`history`, `pins`, `asks`, `marks`) is the person's, who sees every line, from the `app` or from afar (`remote`): an
// agent reads only through `channels read`, which keeps to what it sees (rules.ts `visibleTo`);
// the speech (say, react, vote, poll, seen) is the person's, from the `app` or from afar (`remote`); managing the channel (create,
// join, remove, mute, unmute, close, reopen, close a poll) too, since RR5, and from afar its system line carries the mark.
// The star (`star`) is the person's alone: no agent verb has it.
// Any other client is refused with `not-moderator`.
// Memory: one timer for every channel (`seen`), cleared on dispose; the ids of the channels made from afar, at most their
// live ceiling (src/daemon/afar-caps.ts: a device creates at most so many an hour, and so many standing).
import { beingIsThere, identityOf, typeOf } from './beings.ts'
import { slotIsLive } from '../../../app/shared/agent-info.ts'
import { toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { AfarCaps, afarDevice, AfarMade } from '../../../src/daemon/afar-caps.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext, Identity } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { deskOwnerFeed, type DeskOwnerFeed } from '../../for-agents/desk-owners.ts'
import { agentsOf, isNumberName, isOutOfReserve, NUMBER_NAME_TEXT, personBarred, pinViewOf, readersOf, REACTION_WINDOW, sumReactions, USER, type Channel, type ChannelOwner, type PinView, type ChannelId, type Line, type OpenPoll, type PollResult, type ReactionTally } from '../rules.ts'
import { refusalText, type FileRefusal } from '../attachments.ts'
import type { PersonInterrupted } from '../../for-agents/daemon/interrupt-act.ts'
import { TO_PERSON, type ActVia, type Channels, type Outcome } from './fanout.ts'
import { onlyRemoteUploads, parseSources } from './files.ts'
import { allMarks, owedOf, pendingOf } from './marks.ts'
import { PAGE } from './store.ts'
import { ROUND_FILTERS, ROUND_PAGE_MAX, type RoundFilter } from '../broadcast.ts'
import { membersPage, pageArgsOf, type MemberFacts } from './members-page.ts'
import { PROPS_BYTES_MAX, propsBytes, propsSchema } from '../props.ts'
import { paneStateOf } from '../../../app/shared/pane-state.ts'

/** How long `seen` waits before it writes the index: a pane that scrolls sends many. */
export const SEEN_DELAY_MS = 1500

/** `desks` (optional) tells a sleeping desk from a stopped process, for the card's "quem falta". */
export type RequestsApi = Pick<TetherDaemon, 'requests' | 'slots' | 'delivery'> & Partial<Pick<TetherDaemon, 'desks' | 'events' | 'users' | 'reach'>>

/** Event `seen`: the person's "seen" of a channel advanced. Thin on purpose: the id and the new mark, never text. */
export interface SeenEvent { channelId: ChannelId; seenByUser: number }

/** A being as the boxes that choose someone list it; `id` is its seat, as a member's. */
export interface BeingChoice { id: string; type: Identity['type']; name: string; online: boolean }

/** The channel as the pane lists it. */
export interface ChannelSummary {
  id: ChannelId
  name: string
  title: string
  desk?: string
  owner: ChannelOwner
  ownerEnded?: Channel['ownerEnded']
  closed?: Channel['closed']
  /** The whole channel is muted: only the person speaks. Absent: no. */
  quiet?: Channel['quiet']
  /** How many agents are in it (the person is not counted). */
  members: number
  /** Who they are (slot ids), of an open channel: with the list, so no screen asks channel by channel. */
  memberIds?: string[]
  seenByUser: number
  createdAt: string
  /** When its last message was said; before the first one, when it was made. Absent: the daemon does not say. */
  lastAt?: string
  /** Only in `list`: the seq of its last line, when the store knows it without reading. Up to `seenByUser`, no line waits for the person. */
  lastSeq?: number
  /** Only in `list`: how many open polls wait for her vote. Absent: none, or the daemon does not say (it says nothing without `lastSeq`). */
  owed?: number
  /** The channel belongs to a record of another extension (an effort). Never set by the daemon: the renderer marks it (renderer/embed.ts). */
  linked?: true
  /** The person's star (a favourite). Absent: none. */
  starred?: true
  /** A reserved conversation lasts: since when and who hears it besides the person (agent ids). Absent: none. */
  reserved?: { since: string; heard: string[] }
  /** `Channel.audRev` (0 when absent): the person's speech in a reserved conversation carries it back. Absent: 0. */
  audRev?: number
  /** `broadcast` (`!`): one owner, a target per message. Absent: a common channel. */
  kind?: 'broadcast'
  /** Where the person stands. Absent: a member with her voice. */
  person?: PersonState
}

/**
 * `out`: not in the channel, having never entered it (she speaks, and is in). `muted`, `removed`: by who commands it; `by` is that one's
 * seat, when known.
 */
export interface PersonState { state: 'out' | 'muted' | 'removed'; by?: string }

function personStateOf(ch: Channel): PersonState | undefined {
  const state = personBarred(ch)
  if (state === undefined) return Object.hasOwn(ch.members, USER) ? undefined : { state: 'out' }
  const by = state === 'removed' ? ch.personRemovedBy : ch.members[USER]!.muted!.by
  return { state, ...(by !== undefined ? { by } : {}) }
}

/** A member of a channel: an agent, a soul or the person, in one shape. */
export interface MemberInfo {
  /** The seat: `user` for the person, a pane's slotId, a being's id in the registry. */
  id: string
  /** What the user in that seat is, and the id it goes by. Absent: nobody is there any more. */
  type?: Identity['type']
  userId?: string
  name: string
  muted: boolean
  /** Out of the conversation (the person deafened it): it hears nothing until she calls it back. Absent: it hears. */
  deafened?: boolean
  /** Left out of the reserved conversation that lasts (and not deafened on its own): it hears again when it ends. */
  outside?: true
  /**
   * The agent that commands the desk this member's pane is in (for-agents), when it is another agent: it may read this pane's
   * screen, so what this member hears in a reserved conversation may reach it (decision 6, the alert of the reserve).
   */
  commander?: { id: string; name: string }
  since: string
  by: string
  alive: boolean
  /** How a line reaches it; `screen`: the person sees it on her screen, nothing is delivered. */
  path: 'inside' | 'terminal' | 'wait' | 'away' | 'screen'
  /** Only of a being: whether it is connected now. Away, its lines are still kept for it (`path` stays `inside`). */
  online?: boolean
  /** Since when the tether's pause holds it (ISO): what is said to it waits, kept, until the person resumes. Absent: not held. */
  pausedSince?: string
  /** Not running because its desk (or its pane) sleeps: the card says "mesa dormindo" instead of "parado". */
  asleep?: true
}

/** `members` asked with page arguments (members-page.ts): the page's rows with their desk and state, where the next page starts, how many pass. */
export interface MembersPageAnswer { channel: ChannelSummary; items: Array<MemberInfo & MemberFacts>; next?: string; total: number }

export type { PollOwed } from '../mark-board.ts'

/** `ownerType` says what the owner is; without it the summary does not. */
export function summaryOf(ch: Channel, ownerType?: (id: string) => Identity['type']): ChannelSummary {
  const person = personStateOf(ch)
  return {
    id: ch.id, name: ch.name, title: ch.title, ...(ch.desk !== undefined ? { desk: ch.desk } : {}),
    owner: ownerType && ch.owner.kind === 'agent' ? { ...ch.owner, type: ownerType(ch.owner.id) } : ch.owner, ...(ch.ownerEnded ? { ownerEnded: ch.ownerEnded } : {}), ...(ch.closed ? { closed: ch.closed } : {}),
    ...(ch.quiet ? { quiet: ch.quiet } : {}),
    ...(ch.starred === true ? { starred: true as const } : {}),
    ...(ch.reserved ? { reserved: { since: ch.reserved.since, heard: [...ch.reserved.heard] } } : {}),
    ...(ch.audRev ? { audRev: ch.audRev } : {}),
    ...(ch.kind === 'broadcast' ? { kind: 'broadcast' as const } : {}),
    ...(person ? { person } : {}),
    members: agentsOf(ch).length, ...(ch.closed ? {} : { memberIds: agentsOf(ch) }), seenByUser: ch.seenByUser, createdAt: ch.createdAt, lastAt: ch.lastAt ?? ch.createdAt,
  }
}

export type { PinView }

/** The strip of a channel: its pinned speeches, one small read each (at most PINS_MAX); one deleted meanwhile is left out. */
export async function pinsOf(c: Channels, ch: Channel): Promise<PinView[]> {
  const out: PinView[] = []
  for (const seq of ch.pins ?? []) {
    const [l] = await c.store.peek(ch.id, seq, seq)
    if (!l || l.seq !== seq || l.kind !== 'message' || l.deletedAt !== undefined) continue
    out.push(pinViewOf(l))
  }
  return out
}

/** The reactions of one message as the pane draws them: who gave which emoji, in the order they came. */
export interface MessageReactions { seq: number; tallies: ReactionTally[] }

/** An open poll as the pane gets it: the votes now, never the receipts of the deliveries. */
export type PollOpenView = Omit<OpenPoll, 'asked' | 'changes'>

/**
 * What the pane draws of one poll line: the poll still open (`open`), or its result (`result`, with the close line's time), or
 * neither when it closed long ago (the index keeps the last POLLS_CLOSED_KEPT results): then the card only says it closed.
 */
export interface PollState { seq: number; open?: PollOpenView; result?: PollResult; closedAt?: string }

export const openView = (p: OpenPoll): PollOpenView => {
  const { asked: _asked, changes: _changes, ...rest } = p
  return rest
}

/** A line the pane never draws as a row of the conversation: a reaction, a vote and a poll's close (the card shows them). */
const apart = (l: Line): boolean => l.kind === 'reaction' || l.kind === 'vote' || (l.kind === 'notice' && (l.event?.type === 'poll-close' || l.event?.type === 'edit' || l.event?.type === 'delete' || l.event?.type === 'pin' || l.event?.type === 'unpin'))

/**
 * The sum of the reactions of the messages of a page. A reaction to a message sits within REACTION_WINDOW lines after it, so the page
 * and that much past its end are read (the same bound as `channels read`: never the whole channel, a file or two).
 */
function reactionsOf(page: readonly Line[], after: readonly Line[], lines: readonly Line[]): MessageReactions[] {
  if (!lines.some((l) => l.kind === 'message')) return []
  const sums = sumReactions([...page, ...after])
  const out: MessageReactions[] = []
  for (const l of lines) {
    const tallies = l.kind === 'message' ? sums.get(l.seq) : undefined
    if (tallies?.length) out.push({ seq: l.seq, tallies })
  }
  return out
}

/**
 * The state of each poll among `lines`: the index for an open one; for a closed one its result line, found among the page and what
 * follows it, or where the index says the last closed ones are (one line read each, never a scan).
 */
async function pollsOf(c: Channels, ch: Channel, lines: readonly Line[], near: readonly Line[]): Promise<PollState[]> {
  const results = new Map<number, Line>()
  for (const l of near) if (l.kind === 'notice' && l.event?.type === 'poll-close' && l.result) results.set(l.result.poll, l)
  const out: PollState[] = []
  for (const l of lines) {
    if (l.kind !== 'poll') continue
    const open = ch.polls?.[String(l.seq)]
    if (open) { out.push({ seq: l.seq, open: openView(open) }); continue }
    let closed = results.get(l.seq)
    const at = closed ? undefined : ch.pollsClosed?.find((p) => p.poll === l.seq)?.line
    if (at !== undefined) closed = (await c.store.since(ch.id, at - 1, 1)).find((x) => x.seq === at)
    out.push({ seq: l.seq, ...(closed?.result ? { result: closed.result, closedAt: closed.at } : {}) })
  }
  return out
}

/** A member as a page carries it: the seat, who is in it (`MemberInfo`), the name, whether it is muted and whether it is out of the conversation (the `members` request has the rest). */
export interface PageMember { id: string; type?: Identity['type']; userId?: string; name: string; muted?: true; deafened?: true; outside?: true }

/** Who is in a seat, in the fields of a member. */
const userOf = (api: RequestsApi, seat: string): Pick<MemberInfo, 'type' | 'userId'> => {
  const user = identityOf(api, seat)
  return user ? { type: user.type, userId: user.id } : {}
}

/** The members of a channel now, the person among them, in the order they joined, with the names the channel shows. */
export function pageMembersOf(api: RequestsApi, c: Pick<Channels, 'nameOf'>, ch: Channel): PageMember[] {
  return Object.entries(ch.members).map(([id, m]) => ({ id, ...userOf(api, id), name: c.nameOf(id), ...(m.muted !== undefined ? { muted: true as const } : {}), ...(m.deafened !== undefined ? { deafened: true as const } : {}), ...(isOutOfReserve(ch, id) ? { outside: true as const } : {}) }))
}

/** What the person reads when the channel is another's: she commands it, and what is still its owner's alone she does once she takes it (`give` to herself). */
const NOT_HERS: Partial<Record<string, string>> = {
  'not-owner': 'só o dono do canal faz isto; para fazer você, torne-se a dona dele antes',
  muted: 'a sua voz foi tirada neste canal; para falar, devolva a sua voz',
  removed: 'você está fora deste canal; para falar, volte a ele',
}

const refuse =(code: string, message: string): DoorError => new DoorError(code as ErrorCode, message)

const asRecord = (args: unknown): Record<string, unknown> => {
  if (args === undefined || args === null) return {}
  if (typeof args !== 'object' || Array.isArray(args)) throw refuse('bad-request', 'os argumentos do pedido são um objeto')
  return args as Record<string, unknown>
}
const text = (a: Record<string, unknown>, key: string, optional = false): string => {
  const v = a[key]
  if (typeof v === 'string' && v !== '') return v
  if (optional && (v === undefined || v === '')) return ''
  throw refuse('bad-request', `o argumento ${key} é um texto`)
}
const int = (a: Record<string, unknown>, key: string): number | undefined => {
  const v = a[key]
  if (v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw refuse('bad-request', `o argumento ${key} é um inteiro`)
  return v
}
const names = (a: Record<string, unknown>, key: string): string[] | undefined => {
  const v = a[key]
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw refuse('bad-request', `o argumento ${key} é uma lista de textos`)
  return v as string[]
}

/** The person's interrupt of one agent's turn (for-agents' interrupt-act.ts `interruptAsPerson`), handed in by the wiring. */
export type InterruptAgent = (slotId: string) => Promise<PersonInterrupted>

/** Without the wiring (tests, a host with no conductors): nothing is sent. */
const NO_INTERRUPT: InterruptAgent = async () => ({ state: 'refused', reason: 'no-conductor' })

/** The answer of `interrupt`: who stopped (or got the key), who was left as they were and why, and the line written (when any). */
export interface InterruptAnswer {
  interrupted: Array<{ id: string; name: string; state: 'stopped' | 'sent' }>
  /** `not-busy`, `with-user` (the person is typing in that pane), `no-conductor`, `unsupported`, `conductor-failed`... */
  skipped: Array<{ id: string; name: string; reason: string }>
  seq?: number
}

/**
 * Whom the person's "Interromper" reaches. One member asked: that one, when it is mid-turn. Else every member in the
 * conversation that is mid-turn: a muted or deafened one is out of it (the "pensando" line leaves it out too), so its work,
 * likely another conversation's, is left alone. `not-member`: the one asked is not a member. `busy` comes from the tether's
 * own state of the slot. The person has no turn to interrupt.
 */
export function interruptTargets(ch: Pick<Channel, 'members'>, busy: (id: string) => boolean, agent?: string): { reach: string[]; idle: string[] } | 'not-member' {
  if (agent !== undefined) {
    if (!agentsOf(ch).includes(agent)) return 'not-member'
    return busy(agent) ? { reach: [agent], idle: [] } : { reach: [], idle: [agent] }
  }
  const reach = agentsOf(ch).filter((id) => { const m = ch.members[id]!; return m.muted === undefined && m.deafened === undefined && busy(id) })
  return { reach, idle: [] }
}

/** Registers the requests; they wait for `ready` (the record opens once tetherd owns its pipe). */
export function registerChannelRequests(
  api: RequestsApi, ready: Promise<Channels>, delayMs = SEEN_DELAY_MS, afarCaps = new AfarCaps(), deskOwners: Pick<DeskOwnerFeed, 'get'> = deskOwnerFeed,
  interruptAgent: InterruptAgent = NO_INTERRUPT,
): IDisposable[] {
  /** The channels made from afar that still exist, for the live ceiling of `afarCaps` (memory: at most that ceiling of ids). */
  const afarMade = new AfarMade()
  let timer: NodeJS.Timeout | undefined
  let channels: Channels | undefined
  void ready.then((c) => { channels = c }, () => {})

  const summary = (ch: Channel): ChannelSummary => summaryOf(ch, (id) => typeOf(api, id))
  const live = async (): Promise<Channels> => channels ?? ready
  // Two gates, the same clients, kept apart so each list stays in step with its own pairs. `person`: the person talking (say,
  // react, vote, open a poll, mark seen). `manager`: the person managing the channel (create, join, remove, mute, unmute, close,
  // reopen, close any poll; RR5). Both take the app and the device (`remote`); from afar a managing act's system line says so
  // (`fromAfar`, from the pipe's client, never from the arguments). Every request of either gate is a pair of EXT_WRITES
  // (src/remoted/reach.ts); test/unit/ext.channels-person.test.ts keeps the lists and the gates in step.
  const person = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw refuse('not-moderator', 'só a pessoa (no app ou de longe) fala e age como moderadora')
  }
  // `reader`: what was said, whole. Only the person sees every line; a `cli` or `test` client may be an agent's shell.
  const reader = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw refuse('not-moderator', 'só a pessoa (no app ou de longe) lê o canal inteiro; um agente lê pelo channels read')
  }
  /** What the pipe says of the person's act, for the fan-out: from a device, and the agent that did it by a command of the app. */
  const via = (ctx: ExtRequestContext): ActVia => ({ ...(ctx.client === 'remote' ? { fromAfar: true } : {}), ...(ctx.by ? { by: { id: ctx.by.id, name: ctx.by.name } } : {}) })
  const manager = (ctx: ExtRequestContext): ActVia => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw refuse('not-moderator', 'só a pessoa (no app ou de longe) gere o canal')
    return via(ctx)
  }
  const channelOf = (c: Channels, a: Record<string, unknown>): Channel => {
    const ch = c.store.get(text(a, 'channel'))
    if (!ch) throw refuse('unknown-channel', 'não há canal com esse id')
    return ch
  }
  /** `name`: the one the request asked for, whose refusal may have a reason of its own (digits alone). */
  const done = <T extends object>(r: Outcome<T>, name?: string): { ok: true } & T => {
    if (!r.ok) throw refuse(r.error, r.error === 'bad-name' && name !== undefined && isNumberName(name) ? NUMBER_NAME_TEXT : NOT_HERS[r.error] ?? `recusado: ${r.error}`)
    return r
  }
  const agentOf = (a: Record<string, unknown>): string => text(a, 'agent')
  /** A member's desk and the state of its pane, as the app's box shows it (app/shared/pane-state.ts): one slot read and one map read. */
  const memberFacts = (id: string): MemberFacts => {
    const slot = api.slots.get(id)
    const d = api.desks?.deskOf(id)
    const pane = d?.panes.find((p) => p.id === id)
    const v = paneStateOf({
      attention: slot?.attention, busy: slot?.turn === 'busy', asleep: pane?.asleep === true, deskAsleep: d?.asleep === true,
      suspended: pane?.suspended === true, exited: slot !== undefined && !slotIsLive(slot),
    })
    return { ...(d ? { desk: d.id } : {}), ...(slot || pane ? { state: v.state } : {}), ...(v.mark === 'ended' ? { ended: true } : {}) }
  }

  const handlers: Array<[string, (c: Channels, a: Record<string, unknown>, ctx: ExtRequestContext) => unknown | Promise<unknown>]> = [
    ['list', async (c, a) => {
      await c.store.fillLast()
      // What the app needs to know which channels it must read for its marks, off the memory (renderer/marks.ts).
      const waits = (ch: Channel): Pick<ChannelSummary, 'lastSeq' | 'owed'> => {
        const lastSeq = c.store.knownLast(ch.id), owed = owedOf(ch).length
        return { ...(lastSeq !== undefined ? { lastSeq } : {}), ...(owed > 0 ? { owed } : {}) }
      }
      return { channels: c.store.channels().filter((ch) => a.closed === true || !ch.closed).map((ch) => ({ ...summary(ch), ...waits(ch) })), moderator: { name: c.nameOf(USER) } }
    }],

    // The beings that can be called into a channel, connected or not: what each says it is, and whether it is there now.
    ['beings', () => ({
      beings: (api.users?.list() ?? []).flatMap(({ seat, identity }): BeingChoice[] => {
        const online = api.users!.online(seat)
        return online === undefined ? [] : [{ id: seat, type: identity.type, name: identity.name, online }]
      }),
    })],

    // `agents: true`: without the person, in the list, the pages and their total.
    ['members', (c, a) => {
      const ch = channelOf(c, a)
      const seats = a.agents === true ? agentsOf(ch) : Object.keys(ch.members)
      const info = (id: string): MemberInfo => {
        const m = ch.members[id]!
        if (id === USER) return { id, ...userOf(api, id), name: c.nameOf(id), muted: m.muted !== undefined, since: m.since, by: m.by, alive: true, path: 'screen' }
        const slot = api.slots.get(id)
        const alive = beingIsThere(api, id) || (slot !== undefined && slotIsLive(slot))
        const d = alive ? undefined : api.desks?.deskOf(id)
        const asleep = d !== undefined && (d.asleep === true || d.panes.some((p) => p.id === id && p.asleep === true))
        // Who commands the desk of its pane (one map read and one feed read per member: no scan).
        const home = api.desks?.deskOf(id)
        const fact = home ? deskOwners.get(home.id) : undefined
        const commander = fact && !fact.ended && fact.owner !== id ? { id: fact.owner, name: c.nameOf(fact.owner) } : undefined
        const online = api.users?.online(id)
        const pausedSince = alive ? api.delivery.pausedSince?.(id) : undefined
        return { id, ...userOf(api, id), name: c.nameOf(id), ...(pausedSince ? { pausedSince } : {}), muted: m.muted !== undefined, ...(m.deafened !== undefined ? { deafened: true } : {}), ...(isOutOfReserve(ch, id) ? { outside: true as const } : {}), ...(commander ? { commander } : {}), since: m.since, by: m.by, alive, path: alive ? api.delivery.routeOf(id) : 'away', ...(online !== undefined ? { online } : {}), ...(asleep ? { asleep: true as const } : {}) }
      }
      const paged = pageArgsOf(a)
      // Without page arguments: every member, as before (the remote, the web and the verbs read it this way).
      if (!paged) return { channel: summary(ch), members: seats.map(info), removed: (ch.removed ?? []).filter((id) => id !== USER) }
      // Paged: the order and the filters on the names (and on the facts only while a desk or state chip is on); the slot, desk and
      // commander reads are made for the page's rows alone.
      const page = membersPage(seats.map((id) => ({ id, name: c.nameOf(id) })), paged, (id) => memberFacts(id))
      const items = page.items.map(({ id }): MemberInfo & MemberFacts => ({ ...info(id), ...memberFacts(id) }))
      return { channel: summary(ch), items, ...(page.next !== undefined ? { next: page.next } : {}), total: page.total }
    }],

    ['history', async (c, a, ctx) => {
      reader(ctx)
      const ch = channelOf(c, a)
      const before = int(a, 'before')
      const limit = Math.min(Math.max(int(a, 'limit') ?? PAGE, 1), PAGE)
      const page: Line[] = await c.store.history(ch.id, before, limit)
      // Reaction lines are not conversation: the pane gets the messages and, apart, the sum of the reactions of each of them.
      // A poll is: its opening line stays, with its state apart (`polls`); the votes and the close are no row (the card shows them).
      const lines = page.filter((l) => !apart(l))
      const wants = lines.some((l) => l.kind === 'message' || l.kind === 'poll')
      const after = wants ? await c.store.since(ch.id, page[page.length - 1]!.seq, REACTION_WINDOW) : []
      // Who is in it now and the person's own name (what "para você" matches): from memory, no read of the record.
      return {
        channel: summary(ch), lines, reactions: reactionsOf(page, after, lines), polls: await pollsOf(c, ch, lines, [...page, ...after]), pins: await pinsOf(c, ch),
        more: page.length > 0 && page[0]!.seq > 1, last: await c.store.lastSeq(ch.id),
        members: pageMembersOf(api, c, ch), moderator: { name: c.nameOf(USER) },
        // Who is at something now: for a view that opens in the middle of it.
        doing: c.doing.of(ch.id),
        // Who read up to where: for the app's pane only (a device never draws it); one small entry per member.
        ...(ctx.client === 'app' ? { readers: readersOf(ch) } : {}),
      }
    }],

    // The person opens a poll: the same rules as an agent's `poll`. `to` are agent ids and `user` (herself, who then
    // votes by the card); `timeoutMs` the time from now. Every refusal comes back as the error code; the answer says who does not hear now.
    ['poll', async (c, a, ctx) => {
      person(ctx)
      const ch = channelOf(c, a)
      const question = text(a, 'question')
      const options = names(a, 'options')
      const to = names(a, 'to')
      const timeoutMs = int(a, 'timeoutMs')
      if (a.mode !== undefined && a.mode !== 'closed' && a.mode !== 'open') throw refuse('bad-request', 'o argumento mode é closed ou open')
      // A broadcast's poll names its target (checked by the fan-out, broadcast.ts `parseTarget`).
      const r = done(await c.poll(USER, ch.id, {
        question, ...(options?.length ? { options } : {}), ...(to ? { to } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(a.target !== undefined ? { target: a.target as never } : {}),
        ...(a.mode !== undefined ? { mode: a.mode as 'closed' | 'open' } : {}),
        ...via(ctx),
      }))
      return { seq: r.line.seq, poll: openView(r.poll), closesAt: r.poll.closesAt, deaf: r.deaf.map((d) => ({ id: d.id, name: d.name, why: d.why })) }
    }],

    // The person votes (she must be called): the same rules as an agent's `vote`; a vote or a change takes the poll in the answer.
    ['vote', async (c, a, ctx) => {
      person(ctx)
      const ch = channelOf(c, a)
      const poll = int(a, 'poll')
      if (poll === undefined) throw refuse('bad-request', 'o argumento poll é um inteiro')
      const vote = typeof a.vote === 'number' ? a.vote : text(a, 'vote')
      const reason = typeof a.reason === 'string' && a.reason !== '' ? a.reason : undefined
      if (a.reason !== undefined && typeof a.reason !== 'string') throw refuse('bad-request', 'o argumento reason é um texto')
      const r = done(await c.vote(USER, ch.id, { poll, vote, ...(reason !== undefined ? { reason } : {}) }))
      // A vote that closed the poll (the last one): the result goes with the answer, the card turns at once.
      return { changed: r.changed, option: r.option, poll: openView(r.poll), ...(r.closed ? { result: r.closed.result, closedAt: r.closed.line.at } : {}) }
    }],

    // The person closes a poll before its time (she may close any): the result is the answer.
    ['poll-close', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      const poll = int(a, 'poll')
      if (poll === undefined) throw refuse('bad-request', 'o argumento poll é um inteiro')
      const r = done(await c.pollClose(USER, ch.id, poll, afar))
      return { result: r.result, closedAt: r.line.at }
    }],

    // The person reacts: the same rules as an agent's `react`, every refusal comes back as the request's error code.
    ['react', async (c, a, ctx) => {
      person(ctx)
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      if (a.remove !== undefined && typeof a.remove !== 'boolean') throw refuse('bad-request', 'o argumento remove é verdadeiro ou falso')
      const r = done(await c.react(USER, ch.id, { seq, reaction: text(a, 'reaction'), ...(a.remove === true ? { remove: true } : {}), ...via(ctx) }))
      return { changed: r.changed, emoji: r.reaction.emoji, ...(r.reaction.name ? { name: r.reaction.name } : {}) }
    }],

    ['say', async (c, a, ctx) => {
      person(ctx)
      const ch = channelOf(c, a)
      const to = names(a, 'to')
      const reply = int(a, 'reply')
      // Files (attachments): `[{ path, name? }]`, checked again by the fan-out by name and size, then copied into the channel's folder.
      const files = parseSources(a.files)
      if (files === 'bad-request') throw refuse('bad-request', 'o argumento files é uma lista de { path, name? } com caminhos absolutos')
      if (files === 'too-many') throw refuse('too-many', refusalText('too-many', '', { accepted: 0, tried: (a.files as unknown[]).length }).rest)
      // From afar a path is never free (RR4 B-1): only the portal's whole uploads for this very channel are copied.
      if (ctx.client === 'remote' && files.length > 0 && !(await onlyRemoteUploads(c.store.filesDir(ch.id), files)))
        throw refuse('bad-request', 'de longe, só vão arquivos enviados para este canal')
      const body = text(a, 'text', files.length > 0)
      const audRev = int(a, 'audRev')
      // A broadcast: the target (checked by the fan-out), the quick question and the mode of the round.
      if (a.quick !== undefined && typeof a.quick !== 'boolean') throw refuse('bad-request', 'o argumento quick é verdadeiro ou falso')
      if (a.mode !== undefined && a.mode !== 'closed' && a.mode !== 'open') throw refuse('bad-request', 'o argumento mode é closed ou open')
      const cast = { ...(a.target !== undefined ? { target: a.target as never } : {}), ...(a.quick === true ? { quick: true } : {}), ...(a.mode !== undefined ? { mode: a.mode as 'closed' | 'open' } : {}) }
      const r = await c.say(USER, ch.id, { ...cast, body, ...(audRev !== undefined ? { audRev } : {}), ...(to ? { to } : {}), ...(reply !== undefined ? { replyTo: reply } : {}), ...(files.length ? { files } : {}), ...(ctx.client === 'remote' ? { fromAfar: true } : {}) })
      if (!r.ok && r.file !== undefined) throw refuse(r.error, (({ lead, rest }) => `${lead} ${rest}`)(refusalText(r.error as FileRefusal, r.file)))
      const said = done(r)
      return { line: said.line, receipts: said.receipts }
    }],

    ['create', async (c, a, ctx) => {
      const afar = manager(ctx)
      const title = typeof a.title === 'string' && a.title !== '' ? a.title : undefined
      const name = text(a, 'name')
      if (a.kind !== undefined && a.kind !== 'broadcast') throw refuse('bad-request', 'o argumento kind é broadcast')
      const kind = a.kind === 'broadcast' ? { kind: 'broadcast' as const } : {}
      // From afar (RR5 M-2): the ceilings of channels, the hour and the ones standing (src/daemon/afar-caps.ts), counted and
      // taken with nothing awaited between; the person on the machine is never counted.
      let end: ((id?: string) => void) | undefined
      if (ctx.client === 'remote') {
        if (!afarCaps.take('channels', afarDevice(a.device), afarMade.live((id) => c.store.get(id) !== undefined))) throw refuse('too-many', 'canais criados de longe demais por agora')
        end = afarMade.begin()
      }
      let made: string | undefined
      try {
        const r = done(await c.create(USER, { name, ...(title !== undefined ? { title } : {}), ...kind, ...afar }), name)
        made = r.channel.id
        return { channel: summary(r.channel) }
      } finally { end?.(made) }
    }],

    // A round of a broadcast (its counters and a page of its targets with their state): the person's, who owns every channel's
    // record; `close` closes an open one (managing). `state` filters (`not-replied`: who is missing), `cursor` goes on.
    ['round', async (c, a, ctx) => {
      if (a.close === true) manager(ctx)
      else reader(ctx)
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      const state = a.state
      if (state !== undefined && (typeof state !== 'string' || !(ROUND_FILTERS as readonly string[]).includes(state))) throw refuse('bad-request', 'o argumento state é um estado da rodada (ou waking, back, not-replied)')
      const limit = int(a, 'limit')
      if (limit !== undefined && (limit < 1 || limit > ROUND_PAGE_MAX)) throw refuse('bad-request', `o argumento limit vai de 1 a ${ROUND_PAGE_MAX}`)
      if (a.cursor !== undefined && typeof a.cursor !== 'string') throw refuse('bad-request', 'o argumento cursor é um texto')
      const r = done(await c.round(USER, ch.id, {
        seq, ...(state !== undefined ? { state: state as RoundFilter } : {}), ...(typeof a.cursor === 'string' ? { cursor: a.cursor } : {}),
        ...(limit !== undefined ? { limit } : {}), ...(a.close === true ? { close: true } : {}),
      }))
      return { round: r.round, open: r.open, items: r.page.items, total: r.page.total, ...(r.page.next !== undefined ? { next: r.page.next } : {}) }
    }],

    ['join', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      const r = done(await c.join(USER, ch.id, agentOf(a), afar))
      return { channel: summary(r.channel), already: r.already }
    }],

    ['remove', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      return { channel: summary(done(await c.remove(USER, ch.id, agentOf(a), afar)).channel) }
    }],

    ['mute', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      const r = done(await c.mute(USER, ch.id, agentOf(a), afar))
      return { channel: summary(r.channel), already: !r.changed }
    }],

    // Quiet: the person's gesture, in the app or from afar; the fan-out decides who may (rules.ts `moderateRefusal`).
    ['quiet', async (c, a, ctx) => {
      manager(ctx)
      const ch = channelOf(c, a)
      if (typeof a.on !== 'boolean') throw refuse('bad-request', 'o argumento on é verdadeiro ou falso')
      const r = done(await c.quiet(USER, ch.id, a.on, via(ctx)))
      return { channel: summary(r.channel), already: !r.changed }
    }],

    ['unmute', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      const r = done(await c.unmute(USER, ch.id, agentOf(a), afar))
      return { channel: summary(r.channel), already: !r.changed }
    }],

    // The person's star (a favourite): no line, no delivery, no turn; the fan-out emits the `channel` event only when it changed.
    // The person stops the turns of the members at work (all of them, or the one `agent`): the engine's interrupt, the same act
    // as `agents interrupt` (for-agents' interrupt-act.ts), never over her typing in that pane. One line names who stopped.
    // An own gesture of the app (v1: the device has no button, so no pair in EXT_WRITES); nobody else, no agent.
    ['interrupt', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, interrompe os agentes do canal')
      const ch = channelOf(c, a)
      if (ch.closed) throw refuse('closed', 'o canal está encerrado')
      const agent = a.agent === undefined ? undefined : agentOf(a)
      const who = interruptTargets(ch, (id) => api.slots.get(id)?.turn === 'busy', agent)
      if (who === 'not-member') throw refuse('not-member', 'esse agente não é membro do canal')
      const results = await Promise.all(who.reach.map(async (id) => ({ id, r: await interruptAgent(id) })))
      const answer: InterruptAnswer = { interrupted: [], skipped: who.idle.map((id) => ({ id, name: c.nameOf(id), reason: 'not-busy' })) }
      for (const { id, r } of results) {
        if (r.state === 'stopped' || r.state === 'sent') answer.interrupted.push({ id, name: c.nameOf(id), state: r.state })
        else answer.skipped.push({ id, name: c.nameOf(id), reason: r.state === 'refused' ? r.reason : r.state })
      }
      if (answer.interrupted.length > 0) {
        const r = await c.interrupted(USER, ch.id, answer.interrupted.map((x) => x.id), via(ctx))
        if (r.ok) answer.seq = r.line.seq
      }
      return answer
    }],

    ['star', async (c, a, ctx) => {
      person(ctx)
      const ch = channelOf(c, a)
      if (typeof a.on !== 'boolean') throw refuse('bad-request', 'o argumento on é verdadeiro ou falso')
      const r = done(await c.star(USER, ch.id, a.on))
      return { starred: r.channel.starred === true }
    }],

    ['close', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      return { channel: summary(done(await c.close(USER, ch.id, afar)).channel) }
    }],

    // Deafen and undeafen: the person's own gestures of the app (v1: from afar only the badge, so no pair in EXT_WRITES). No
    // agent verb: an agent never deafens, the owner included, and the deafened one never brings itself back.
    ['deafen', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, tira um agente da conversa')
      const ch = channelOf(c, a)
      const r = done(await c.deafen(USER, ch.id, agentOf(a), via(ctx)))
      return { channel: summary(r.channel), already: !r.changed }
    }],

    ['undeafen', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, chama um agente de volta à conversa')
      const ch = channelOf(c, a)
      const r = done(await c.undeafen(USER, ch.id, agentOf(a), via(ctx)))
      return { channel: summary(r.channel), already: !r.changed, ...(r.gap !== undefined ? { gap: r.gap } : {}) }
    }],

    // The reserved conversation: the person's own gestures of the app (v1: from afar only the badge, so no pair in EXT_WRITES).
    ['reserve', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, começa uma conversa reservada')
      const ch = channelOf(c, a)
      const heard = names(a, 'heard') ?? []
      const r = done(await c.reserve(USER, ch.id, heard))
      return { channel: summary(r.channel), out: r.out }
    }],

    ['unreserve', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, encerra a conversa reservada')
      const ch = channelOf(c, a)
      const r = done(await c.unreserve(USER, ch.id))
      return { channel: summary(r.channel), already: !r.changed }
    }],

    // Share: the person's own gesture of the app (v1: not from afar, so no pair in EXT_WRITES). `from`..`to` are seqs (one speech:
    // the same seq twice).
    ['share', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, compartilha falas com um agente')
      const ch = channelOf(c, a)
      const from = int(a, 'from')
      if (from === undefined) throw refuse('bad-request', 'o argumento from é o seq da primeira fala')
      const to = int(a, 'to') ?? from
      const r = done(await c.share(USER, ch.id, agentOf(a), from, to))
      return { channel: summary(r.channel), seq: r.line.seq, delivered: r.delivered }
    }],

    // Rename: the person's gesture, in the app or from afar (a pair of EXT_WRITES); the fan-out decides who may (rules.ts `renameRefusal`, a
    // closed channel refuses) and answers `name-taken` / `bad-name` as it does to an owner agent.
    ['rename', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      const name = text(a, 'name')
      const r = done(await c.rename(USER, ch.id, name, afar), name)
      return { channel: summary(r.channel), changed: r.changed, was: r.was }
    }],

    // Give: the person gives the channel to an agent (it joins in the same act) or takes it (`to: 'user'`), also one of another or a closed one; the fan-out decides.
    ['give', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      const to = text(a, 'to')
      const r = done(await c.give(USER, ch.id, to === USER ? USER : to, afar))
      return { channel: summary(r.channel), changed: r.changed }
    }],

    // Edit and delete the person's OWN speech: her gesture (to edit, also from afar; to delete, in the app only). The fan-out
    // decides (`not-own`, `answered`, `deleted`, `closed`, `too-old`...); the answer is the speech as it reads now.
    ['edit', async (c, a, ctx) => {
      manager(ctx)
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      if (typeof a.text !== 'string') throw refuse('bad-request', 'o argumento text é um texto')
      const r = done(await c.amend(USER, ch.id, { seq, body: a.text }))
      return { changed: r.changed, ...(r.line ? { seq: r.line.seq } : {}) }
    }],

    ['delete', async (c, a, ctx) => {
      if (ctx.client !== 'app') throw refuse('not-moderator', 'só a pessoa, no app, apaga a própria fala')
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      const r = done(await c.amend(USER, ch.id, { seq, remove: true }))
      return { changed: r.changed, ...(r.line ? { seq: r.line.seq } : {}) }
    }],

    // Pin and unpin: the person's gesture, in the app or from afar. The answer is the pinned strip as the pane draws it.
    ['pin', async (c, a, ctx) => {
      manager(ctx)
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      const r = done(await c.pin(USER, ch.id, seq, true))
      return { seq: r.line.seq, pins: await pinsOf(c, r.channel) }
    }],

    ['unpin', async (c, a, ctx) => {
      manager(ctx)
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      const r = done(await c.pin(USER, ch.id, seq, false))
      return { seq: r.line.seq, pins: await pinsOf(c, r.channel) }
    }],

    // The strip: the pinned speeches now (the channel's pins, oldest pin first), for a pane that opens or hears a pin.
    ['pins', async (c, a, ctx) => { reader(ctx); return { pins: await pinsOf(c, channelOf(c, a)) } }],

    ['reopen', async (c, a, ctx) => {
      const afar = manager(ctx)
      const ch = channelOf(c, a)
      return { channel: summary(done(await c.reopen(USER, ch.id, afar)).channel) }
    }],

    // The person's own small object in a channel (../props.ts), as `channels props` is an agent's: without `set`, reads it; `set`
    // replaces it whole. Always hers, never an argument's. Her own gesture of the app, never an agent's by a command of it
    // (`by`); no pair in EXT_WRITES or EXT_READS.
    ['props', async (c, a, ctx) => {
      if (ctx.client !== 'app' || ctx.by) throw refuse('not-moderator', 'só a pessoa, no app, lê ou grava o próprio props')
      const ch = channelOf(c, a)
      if (a.set === undefined) return { props: done(await c.store.readProps(ch.id, USER)).props }
      const set = propsSchema.safeParse(a.set)
      if (!set.success) throw refuse('bad-request', 'o argumento set é um objeto plano: textos, números, true, false ou null')
      const bytes = propsBytes(set.data)
      if (bytes > PROPS_BYTES_MAX) throw refuse('props-too-large', `set tem ${bytes} bytes e o limite é ${PROPS_BYTES_MAX}: nada foi gravado`)
      return { props: done(await c.store.setProps(ch.id, USER, set.data)).props }
    }],

    // The reactions that ask the person (❓/❌ of an agent on her speeches) and she has not seen: the tail of the channel, one read.
    // The open polls that call her and wait for her vote (the index holds only the open ones): no "seen" mark clears them, only her vote or the close.
    ['asks', async (c, a, ctx) => {
      reader(ctx)
      const { asks, polls } = await pendingOf(c.store, channelOf(c, a))
      return { asks, polls }
    }],

    // The marks of every open channel (what a remote device shows without the app): the app's rule, from the record (daemon/marks.ts),
    // with the person's name (the one the lines' `to` name her by).
    ['marks', async (c, _a, ctx) => {
      reader(ctx)
      const name = c.nameOf(USER)
      return { channels: await allMarks(c.store, name), moderator: { name } }
    }],

    // The person saw up to `seq`: raised in memory now, written once after a delay (one timer for every channel).
    ['seen', async (c, a, ctx) => {
      person(ctx)
      const ch = channelOf(c, a)
      const seq = int(a, 'seq')
      if (seq === undefined) throw refuse('bad-request', 'o argumento seq é um inteiro')
      const was = ch.seenByUser
      c.store.markSeen(ch.id, seq)
      // Only a "seen" that moved the mark changes what a remote device shows; the marks memo keys on it, so the next read is fresh.
      if (ch.seenByUser > was) api.events?.emit('seen', { channelId: ch.id, seenByUser: ch.seenByUser } satisfies SeenEvent, TO_PERSON)
      if (!timer) {
        timer = setTimeout(() => {
          timer = undefined
          void c.store.flush().catch(() => {})
        }, delayMs)
        timer.unref?.()
      }
      return { seenByUser: ch.seenByUser }
    }],
  ]

  const disposables: IDisposable[] = handlers.map(([name, fn]) =>
    api.requests.handle<unknown>(name, async (args, ctx) => fn(await live(), asRecord(args), ctx)))
  disposables.push(toDisposable(() => { if (timer) { clearTimeout(timer); timer = undefined } }))
  return disposables
}
