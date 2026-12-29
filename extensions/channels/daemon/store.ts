// The channels' record, on disk and in memory. It applies what the rules (../rules.ts) already allowed and writes it down; it
// never refuses for a role reason. All disk goes through `api.io` (asynchronous, no node:fs here: the sync ratchet counts it).
//
//   <home>/channels/index.json           { version: 1, channels }   atomic, rewritten only when the structure changes
//   <home>/channels/<channelId>/000001.jsonl   lines 1..500; 000002.jsonl lines 501..1000, and so on
//   <home>/channels/<channelId>/audience.json  { version: 1, members: { <agent>: [[lo, hi], ...] } }   the closed windows
//   <home>/channels/<channelId>/props.json     { version: 1, members: { <agent>: { since, props } } }   each member's own object (../props.ts), never in the index (it goes whole to the app)
//   <home>/channels/<channelId>/rounds/<seq>.json   one round of a broadcast (broadcast.ts `Round`), never in the index
//   <home>/channels/<channelId>/rounds/open.json    { version: 1, open: [seq, ...] }   the rounds still open, read at start
//
// Who sees which lines (rules.ts `visibleTo`): a member's open window starts at `Member.from` (written when it joins: the line
// after the last one; absent on members from before, meaning since the seq 1). When it leaves, is removed or is forgotten, the
// window [from, last] is added to its spans in audience.json (rules.ts `addSpan`, at most SPANS_MAX per member) before the index
// lets it go, so a crash between the two leaves the window counted twice, never lost. audience.json is read only on demand (the
// `audience` read, a window closing), never by `append`, and kept for at most TAIL_CHANNELS channels, like the tails.
//
// Memory is bounded by the number of channels, never by the number of lines: the index (small), the reverse index agent ->
// channels, one `{ seq, needsNewline }` per channel that was touched, and the tail (the last TAIL_LINES lines) of at most
// TAIL_CHANNELS channels, the least recently used one leaving when a 17th arrives. No timer lives here. The index also keeps
// each channel's open polls with their current votes (at most POLLS_OPEN_PER_CHANNEL x members) and where the last
// POLLS_CLOSED_KEPT results are: the lines of a poll are in the record like any other, the index is what is open now.
//
// The record is append-only: the person's edit or deletion of her own speech is a notice appended like any line (rules.ts `amend`),
// and every read folds those notices over the speeches it returns (`foldAmends`), reading as far past the page as a notice of one of
// its speeches can sit (AMEND_WINDOW) and only when the page holds a speech of the person. The files never change.
//
// A line keeps on disk the name its author had when it was said; every read gives it the name the author has now while it is
// a member of the channel (Member.name, which follows the pane's tab: `renameMember`). One who left keeps the name written, and
// so does the person: her name is not a tab's.
//
// The person is an entry of `members` too (rules.ts). An index written before that has no `person` mark: when it is read she
// enters each channel once, since it was created, and the mark is written.
import { randomInt } from 'node:crypto'
import type { Identity } from '../../../src/daemon/door/types.ts'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import { isBeingId } from '../../../src/daemon/beings/id.ts'
import { FILES_DIR } from '../attachments.ts'
import type { Round } from '../broadcast.ts'
import { MODERATOR_NAME } from './notices.ts'
import { propsFileSchema, type MemberProps, type PropsFile } from '../props.ts'
import {
  addSpan, agentsOf, AMEND_WINDOW, ownerOf, endsOwnership, foldAmends, hears, isOutOfReserve, isRoomName, lineVisibleTo, POLLS_CLOSED_KEPT, windowsOf, type AgentId, type Channel, type ChannelId, type ChannelOwner, type Line, type Member, type NameBy, type OpenPoll, type Span, type Viewer, type Who,
  USER, deskChannelId,
} from '../rules.ts'

export const INDEX_VERSION = 1
/** Lines per file: the 501st opens the next one. */
export const LINES_PER_FILE = 500
/** Lines of a channel kept in memory. */
export const TAIL_LINES = 200
/** Channels whose tail is kept in memory. */
export const TAIL_CHANNELS = 16
/** The default page of `history` and `since`. */
export const PAGE = 200

export type StoreError = 'unknown-channel' | 'name-taken' | 'bad-name' | 'exists' | 'not-member' | 'unknown-poll'
export type Failure = { ok: false; error: StoreError }
export type Done<T> = ({ ok: true } & T) | Failure

/**
 * A page of the lines one viewer sees (`ChannelStore.page`). `start`..`end` is the stretch the page covers, gaps and lines it
 * does not see included: `end` is what the next page forward passes as `since`, `start` what the next one back passes as
 * `before`. `more`: the viewer sees lines past the page in its direction. `lines` is empty only when nothing is left there.
 */
export interface Page {
  lines: Line[]; start: number; end: number; more: boolean; last: number
  /** Only a broadcast target's read: how many seqs the call went through (at most SCAN_CAP, one chunk over). `start` and `end` say where it stopped. */
  examined?: number
}

/**
 * A broadcast target's read goes through at most this many seqs per call (the target has no window: each line says whether it is
 * its own, so a gap costs as much as a line). When the cap ends the call, `more` is true and `end` (forward) or `start`
 * (backward, pass it as `before`) is where the next call goes on.
 */
export const SCAN_CAP = 2000

/** A line to append: the store gives it `seq` and, unless given, `at`. */
export type NewLine = Omit<Line, 'seq' | 'at'> & { at?: string }

export interface StoreOptions {
  now?: () => Date
  /** A fresh channel id; tests make it predictable. Default 'c_<base36>'. */
  newId?: () => ChannelId
  log?: (msg: string) => void
  /** Who is in a seat now, for the lines written before they said it themselves. */
  identityOf?: (seat: string) => Identity | undefined
  linesPerFile?: number
  tailLines?: number
  tailChannels?: number
}

export interface CreateInput {
  name: string
  title?: string
  owner: ChannelOwner
  createdBy: Who
  /** The desk's id: the channel is then the desk's, with id `desk_<id>`. */
  desk?: string
  /** Only with `desk`: who chose the name; the tether, from the desk's name, by default. */
  nameBy?: NameBy
  /** A broadcast (`Channel.kind`); never with `desk`. */
  kind?: Channel['kind']
}

export interface ChannelStore {
  /** Every channel, open and closed. The objects are live: read them, never write them. */
  channels(): Channel[]
  get(id: ChannelId): Channel | undefined
  /** The OPEN channel with this name (closed ones free the name). */
  findOpen(name: string): Channel | undefined
  /** The open channel names, for `slugOf(text, store.openNames())`. */
  openNames(): { has(name: string): boolean }
  /** The channels (open or closed) `agent` is a member of: the reverse index. */
  channelsOf(agent: AgentId): Channel[]

  create(input: CreateInput): Promise<Done<{ channel: Channel }>>
  /** `already: true` and nothing written when `agent` is a member. Joining clears a removal. */
  join(id: ChannelId, agent: AgentId, name: string, by: Member['by']): Promise<Done<{ channel: Channel; already: boolean }>>
  /** `endedOwner`: the agent was the agent owner and gave the channel up (why 'left'). */
  leave(id: ChannelId, agent: AgentId): Promise<Done<{ channel: Channel; endedOwner: boolean }>>
  /** Like leave, and the agent goes to `removed` (why 'removed'). `by`: who did it, kept only of the person. */
  remove(id: ChannelId, agent: Who, by?: Who): Promise<Done<{ channel: Channel; endedOwner: boolean }>>
  /** The pane was forgotten: leaves every channel it is in (why 'forgotten'), one index write. */
  forget(agent: AgentId): Promise<Array<{ channel: Channel; endedOwner: boolean }>>
  /**
   * The pane's tab has a new name: `members[agent].name` (and the agent owner's name) in every channel it is in, by the reverse
   * index, one index write. The channels that changed; none (nothing written) when every one already had the name.
   */
  renameMember(agent: AgentId, name: string): Promise<Channel[]>
  /** Takes `agent` out of `removed` (the pane left the desk). */
  clearRemoved(id: ChannelId, agent: AgentId): Promise<Done<{ channel: Channel; changed: boolean }>>
  mute(id: ChannelId, agent: AgentId, by: Who): Promise<Done<{ channel: Channel; changed: boolean }>>
  /**
   * The person puts `agent` out of the conversation: its open window [from, last] joins its spans in audience.json first, then
   * `deafened` is written. `muted` is left as it is. `changed: false` and nothing written when it already was.
   */
  deafen(id: ChannelId, agent: AgentId, by: Who): Promise<Done<{ channel: Channel; changed: boolean }>>
  /**
   * `agent` hears again: a new window opens after the last line (`from`), `deafened` goes. `was`: the deafening that ended (its
   * `since` and the results it held), absent when it was not deafened (`changed: false`, nothing written).
   */
  undeafen(id: ChannelId, agent: AgentId): Promise<Done<{ channel: Channel; changed: boolean; was?: NonNullable<Member['deafened']> }>>
  /** The close line `line` of a poll of `agent`, kept in its `deafened.results` until it hears; nothing when it is not deafened. */
  holdResult(id: ChannelId, agent: AgentId, line: number): Promise<Done<{ channel: Channel }>>
  /** Takes `agent` out of the `asked` of the open polls `seqs` (its request was cancelled in the queue): it is asked again later. */
  unask(id: ChannelId, agent: AgentId, seqs: readonly number[]): Promise<Done<{ channel: Channel }>>
  unmute(id: ChannelId, agent: AgentId): Promise<Done<{ channel: Channel; changed: boolean }>>
  /**
   * The person starts a reserved conversation with `heard` (the members that keep hearing). The open window [from, last] of every
   * member left out (and not deafened: its window is already closed) joins its spans in ONE write of audience.json, then
   * `reserved` and `audRev` go into ONE index write. `out`: the members left out.
   */
  reserve(id: ChannelId, heard: readonly AgentId[], by: Who): Promise<Done<{ channel: Channel; out: AgentId[] }>>
  /**
   * The reserved conversation ends: every member that was out only because of it (not deafened on its own) hears again from the
   * line after the last one (`from`), and owes the gap (`Member.gap`) to its next delivery. ONE index write. `back`: those.
   * `changed: false` (nothing written) when none lasted.
   */
  unreserve(id: ChannelId): Promise<Done<{ channel: Channel; changed: boolean; back: AgentId[] }>>
  /** The gap owed by `agent` rode on a delivery: it goes from memory; `flush` writes it. */
  clearGap(id: ChannelId, agent: AgentId): void
  /**
   * `by` (the person when absent) shares the lines lo..hi with `agent`: the window joins its spans in audience.json (merged, at most SPANS_MAX)
   * first, then the stretch is owed to it (`Member.shared`) in the index, until the fan-out delivers it (`clearShared`).
   */
  share(id: ChannelId, agent: AgentId, lo: number, hi: number, by?: Who): Promise<Done<{ channel: Channel }>>
  /** What was shared with `agent` was delivered: it goes from memory; `flush` writes it. */
  clearShared(id: ChannelId, agent: AgentId): void
  /**
   * `agent` is owed a return it could not get now (its pane stopped, or it is out of a reservation): `gap` (when given) is set
   * as `Member.gap`, `notice` (with who brought it, `by`, when not the person) and `results` join `Member.owed`. One index write.
   */
  owe(id: ChannelId, agent: AgentId, o: { notice?: 'undeafen' | 'unreserve'; results?: readonly number[]; gap?: { since: string; until: string }; by?: Who }): Promise<Done<{ channel: Channel }>>
  /** What `agent` was owed was delivered: it goes from memory; `flush` writes it. */
  clearOwed(id: ChannelId, agent: AgentId): void
  /** Closing ends a reserved conversation that lasts (as `unreserve`, in the same index write); `back` as `unreserve`'s. */
  close(id: ChannelId, by: Who): Promise<Done<{ channel: Channel; changed: boolean; back?: AgentId[] }>>
  /** `name-taken` when another open channel has the name meanwhile. */
  reopen(id: ChannelId): Promise<Done<{ channel: Channel; changed: boolean }>>
  /** The person's star: written (or removed) at once; `changed: false` and nothing written when it is already so. Closed channels too. */
  setStarred(id: ChannelId, on: boolean): Promise<Done<{ channel: Channel; changed: boolean }>>
  /** Quiet (the whole channel muted): written (or removed) at once; `changed: false` and nothing written when it is already so. */
  setQuiet(id: ChannelId, on: boolean, by: Who): Promise<Done<{ channel: Channel; changed: boolean }>>
  /** The person's pinned speeches (the channel's `pins`): written at once; `changed: false` and nothing written when it is already so. */
  setPinned(id: ChannelId, seq: number, on: boolean): Promise<Done<{ channel: Channel; changed: boolean }>>
  /** A desk channel's new owner (from the desk): clears `ownerEnded`. */
  /** Owned by the person, she is in the channel from then on; `by`: who gave it to her. */
  setOwner(id: ChannelId, owner: ChannelOwner, by?: Member['by']): Promise<Done<{ channel: Channel }>>
  setTitle(id: ChannelId, title: string): Promise<Done<{ channel: Channel; changed: boolean }>>
  /**
   * A new room name (a hand renaming, or a desk channel reopening while another open channel took its name). `name-taken` when
   * an open one has it. `by` is written to a desk channel's `nameBy` when the name changed; without it the marker stays.
   */
  rename(id: ChannelId, name: string, by?: NameBy): Promise<Done<{ channel: Channel; changed: boolean }>>
  /** Who chose a desk channel's room (`nameBy`); `changed: false` and nothing written when it is already so; a channel that is not a desk's: `unknown-channel`. */
  setNameBy(id: ChannelId, by: NameBy): Promise<Done<{ channel: Channel; changed: boolean }>>
  /** Raises `seenByUser` in memory; `flush` writes it. */
  markSeen(id: ChannelId, seq: number): void
  /** Raises the member's `reactionsSeen` (the ride's cursor) in memory; `flush` writes it. */
  markReactionsSeen(id: ChannelId, agent: AgentId, seq: number): void
  /** Sets the member's `reactionDue` in memory when it has none or a later one; `flush` writes it. False: nothing changed. */
  armReaction(id: ChannelId, agent: AgentId, at: string): boolean
  /** Drops the member's `reactionDue` in memory; `flush` writes it. */
  clearReactionDue(id: ChannelId, agent: AgentId): void
  /** Raises the member's `readUpTo` (the read cursor) in memory; `flush` writes it. False (nothing changed) when it is not a member or already there. */
  markRead(id: ChannelId, agent: AgentId, seq: number): boolean
  /** Writes the index when `markSeen`, `markReactionsSeen`, `markRead` or a `reactionDue` left it dirty. */
  flush(): Promise<void>
  /** A poll opened (its line already written): it goes into the channel's open polls. */
  openPoll(id: ChannelId, poll: OpenPoll): Promise<Done<{ channel: Channel; poll: OpenPoll }>>
  /** The vote of `who` on the open poll `seq` (its line already written): it replaces the previous one; `change` counts a change. */
  setVote(id: ChannelId, seq: number, who: Who, vote: OpenPoll['votes'][string], change: boolean): Promise<Done<{ channel: Channel; poll: OpenPoll }>>
  /** The request of the open poll `seq` was handed to these agents (receipt ids): merged into its `asked`, one index write. */
  setAsked(id: ChannelId, seq: number, asked: Readonly<Record<Who, string>>): Promise<Done<{ channel: Channel; poll: OpenPoll }>>
  /** The open poll `seq` closed, its result at the line `line`: it leaves the open polls and joins the last closed ones. */
  closePoll(id: ChannelId, seq: number, line: number): Promise<Done<{ channel: Channel; poll: OpenPoll }>>

  /** Appends one line (the next `seq`), after it is on disk it is in the tail. */
  append(id: ChannelId, line: NewLine): Promise<Line>
  /**
   * `lastAt` of the channels that have none yet, off the end of their records: once in the store's life, whoever asks (the first
   * `list`); from then on, and after the next start, the index says it.
   */
  fillLast(): Promise<void>
  /** The last seq of the channel (0: no line yet). */
  lastSeq(id: ChannelId): Promise<number>
  /** Up to `limit` lines with seq < `before` (the latest ones when absent), ascending. Crosses files. */
  history(id: ChannelId, before?: number, limit?: number): Promise<Line[]>
  /** Up to `limit` lines with seq > `since`, ascending (`channels read --since`). */
  since(id: ChannelId, since: number, limit?: number): Promise<Line[]>
  /**
   * The read of one viewer (rules.ts `Viewer`): the person (`'all'`) gets what `history`/`since` give; an agent only the lines
   * it sees (`lineVisibleTo`: its windows, a derived line following its target). `at.since`: up to `limit` lines after it,
   * ascending; else up to `limit` lines before `at.before` (the latest when absent). An agent's read walks its windows
   * (`windowsOf`) and reads only the files under them: a gap costs nothing, and a page is never empty while it has `more`.
   * `history`, `since`, `peek` and `peekTail` are the whole record: the person's reads and the daemon's own, never an agent's.
   */
  page(id: ChannelId, viewer: Viewer, at: { since?: number; before?: number }, limit?: number): Promise<Page>
  /**
   * The last `count` lines of the channel and its last seq, for a reader that is not the app (the marks a remote device
   * reads, daemon/marks.ts): from the tail when it is in memory and covers them, else from the files they live in, each file
   * read once. The tail cache is neither filled nor reordered, so such a reader never pushes out the tails the app uses.
   */
  peekTail(id: ChannelId, count: number): Promise<{ last: number; lines: Line[] }>
  /** Lines lo..hi, ascending, under the same rule as `peekTail` (the tail cache untouched). */
  peek(id: ChannelId, lo: number, hi: number): Promise<Line[]>
  /** The last seq when the store already knows it, without reading anything; undefined when it would have to read. */
  knownLast(id: ChannelId): number | undefined
  /** Channels whose tail is in memory, least recently used first. */
  cachedChannels(): ChannelId[]
  /**
   * The closed windows of the channel's agents, one or not a member any more (audience.json; `{}` when none): with
   * `Member.from`, what rules.ts `visibleTo` needs. Read once and kept like a tail. Never written in place: a window closing replaces the object.
   */
  audience(id: ChannelId): Promise<Readonly<Record<AgentId, readonly Span[]>>>
  /** The member's own object (../props.ts); `{}` when it kept none. Read once and kept like a tail. */
  readProps(id: ChannelId, agent: AgentId): Promise<Done<{ props: MemberProps }>>
  /** Replaces the member's object whole; an empty one takes it away. It goes when the member does, and stays while the channel is closed. */
  setProps(id: ChannelId, agent: AgentId, props: MemberProps): Promise<Done<{ props: MemberProps }>>
  /** The channel's folder of files (attachments): `<home>/channels/<id>/files`, made when the first file comes. */
  filesDir(id: ChannelId): string
  /** One round of a broadcast as its file keeps it; undefined when there is none (or it is unreadable). */
  readRound(id: ChannelId, seq: number): Promise<Round | undefined>
  /** Writes one round's file whole (atomic). */
  writeRound(id: ChannelId, round: Round): Promise<void>
  /** The seqs of the broadcast's open rounds (`rounds/open.json`); [] when none. */
  readOpenRounds(id: ChannelId): Promise<number[]>
  writeOpenRounds(id: ChannelId, seqs: readonly number[]): Promise<void>
}

interface IndexFile {
  version: number
  /** The person has entered the channels that were there before she was written in `members`. */
  person?: true
  channels: Record<ChannelId, Channel>
}

interface Cold {
  seq: number
  /** The newest file does not end with a newline (a torn write): the next append starts one. */
  needsNewline: boolean
}

interface AudienceFile {
  version: number
  members: Record<AgentId, Span[]>
}
const AUDIENCE_VERSION = 1
const AUDIENCE_FILE = 'audience.json'
const PROPS_FILE = 'props.json'
const ROUNDS_DIR = 'rounds'
const ROUNDS_VERSION = 1

const fileName = (n: number): string => `${String(n).padStart(6, '0')}.jsonl`
const FILE_RE = /^(\d{6})\.jsonl$/

type IdentityOf = NonNullable<StoreOptions['identityOf']>

/** A line written before `from` was the user: its `id` was the address. Who is still in that seat says who it is; else what was written. */
function withUser(l: Line, identityOf: IdentityOf | undefined): Line {
  if (!l.from || l.from.seat !== undefined) return l
  const { id: seat, name, role } = l.from
  if (role === 'system') return { ...l, from: { ...l.from, seat } }
  return { ...l, from: { ...(identityOf?.(seat) ?? { type: isBeingId(seat) ? 'soul' as const : 'agent' as const, id: seat, name }), role, seat } }
}

function parseLines(text: string, identityOf: IdentityOf | undefined): Line[] {
  const out: Line[] = []
  for (const raw of text.split('\n')) {
    if (!raw) continue
    try {
      const v = JSON.parse(raw) as Line
      if (v && typeof v.seq === 'number') out.push(withUser(v, identityOf))
    } catch {
      // a torn line: it is skipped, never repaired
    }
  }
  return out
}

/** How many records `fillLast` reads at a time. */
const FILL_AT_ONCE = 4

const missing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'

export async function openStore(io: DaemonIo, home: string, options: StoreOptions = {}): Promise<ChannelStore> {
  const now = options.now ?? (() => new Date())
  const perFile = options.linesPerFile ?? LINES_PER_FILE
  const tailLines = options.tailLines ?? TAIL_LINES
  const tailChannels = options.tailChannels ?? TAIL_CHANNELS
  const log = options.log ?? (() => {})
  const { identityOf } = options
  const root = `${home.replace(/[\\/]+$/, '')}/channels`
  const indexPath = `${root}/index.json`
  const dirOf = (id: ChannelId): string => `${root}/${id}`
  const fileNo = (seq: number): number => Math.floor((seq - 1) / perFile) + 1

  // ---- the index ----
  const channels = new Map<ChannelId, Channel>()
  const byAgent = new Map<AgentId, Set<ChannelId>>()
  let dirty = false

  const indexAdd = (agent: AgentId, id: ChannelId): void => {
    let set = byAgent.get(agent)
    if (!set) byAgent.set(agent, (set = new Set()))
    set.add(id)
  }
  const indexDrop = (agent: AgentId, id: ChannelId): void => {
    const set = byAgent.get(agent)
    if (!set) return
    set.delete(id)
    if (set.size === 0) byAgent.delete(agent)
  }

  /** The person enters `ch` in memory (the caller writes the index); nothing when she is in it. No window: she sees every line. */
  const personEnters = (ch: Channel, by: Member['by'], since: string): void => {
    if (Object.hasOwn(ch.members, USER)) return
    ch.members = { [USER]: { since, by, name: identityOf?.(USER)?.name ?? MODERATOR_NAME }, ...ch.members }
    indexAdd(USER, ch.id)
  }

  const unremove = (ch: Channel, agent: Who): void => {
    if (agent === USER) delete ch.personRemovedBy
    if (!ch.removed?.includes(agent)) return
    ch.removed = ch.removed.filter((a) => a !== agent)
    if (ch.removed.length === 0) delete ch.removed
  }

  /** `ch` is the person's from now on: she is in it, with her voice, whatever its last owner took from her. */
  const personOwns = (ch: Channel, by: Member['by'], since: string): void => {
    unremove(ch, USER)
    if (Object.hasOwn(ch.members, USER)) delete ch.members[USER]!.muted
    personEnters(ch, by, since)
  }

  let personPending = false
  const text = await io.tryReadText(indexPath)
  if (text !== undefined) {
    let parsed: IndexFile | undefined
    try {
      const v = JSON.parse(text) as IndexFile
      if (v && v.version === INDEX_VERSION && v.channels && typeof v.channels === 'object') parsed = v
    } catch {
      // handled below
    }
    if (parsed) {
      for (const [id, ch] of Object.entries(parsed.channels)) {
        channels.set(id, ch)
        for (const seat of Object.keys(ch.members)) indexAdd(seat, id)
      }
      if (parsed.person !== true) {
        personPending = true
        // A broadcast holds only its owner.
        for (const ch of channels.values()) if (!ch.removed?.includes(USER) && (ch.kind !== 'broadcast' || ownerOf(ch).kind === 'user')) personEnters(ch, ch.desk !== undefined ? 'desk' : 'self', ch.createdAt)
      }
    } else {
      // Never silently drop the channels: the unreadable file is kept beside, and the store starts empty.
      const aside = `${indexPath}.unreadable-${now().getTime()}`
      log(`index.json unreadable; kept as ${aside}`)
      await io.rename(indexPath, aside)
    }
  }

  let writing: Promise<void> = Promise.resolve()
  /** Writes the whole index as it is when the write runs, so queued writes coalesce into the latest state. */
  const persist = (): Promise<void> => {
    dirty = false
    const run = writing.then(async () => {
      const file: IndexFile = { version: INDEX_VERSION, person: true, channels: Object.fromEntries(channels) }
      await io.writeTextAtomic(indexPath, JSON.stringify(file))
    })
    writing = run.catch(() => {})
    return run
  }
  if (personPending) await persist()

  const stamp = (): string => now().toISOString()
  const freshId = (): ChannelId => {
    for (;;) {
      const id = options.newId ? options.newId() : `c_${randomInt(36 ** 7).toString(36)}`
      if (!channels.has(id)) return id
    }
  }

  const findOpen = (name: string): Channel | undefined => {
    for (const ch of channels.values()) if (!ch.closed && ch.name === name) return ch
    return undefined
  }

  // ---- the lines ----
  const lanes = new Map<ChannelId, Promise<void>>()
  /** One at a time per channel: an append never races a tail load of the same channel. */
  function lane<T>(id: ChannelId, fn: () => Promise<T>): Promise<T> {
    const run = (lanes.get(id) ?? Promise.resolve()).then(fn)
    const settled = run.then(() => {}, () => {})
    lanes.set(id, settled)
    void settled.then(() => { if (lanes.get(id) === settled) lanes.delete(id) })
    return run
  }

  const colds = new Map<ChannelId, Cold>()
  /** Map order is the use order: first is the least recently used. */
  const tails = new Map<ChannelId, Line[]>()
  const touch = (id: ChannelId, lines: Line[]): void => {
    tails.delete(id)
    tails.set(id, lines)
    while (tails.size > tailChannels) tails.delete(tails.keys().next().value as ChannelId)
  }

  async function fileNumbers(id: ChannelId): Promise<number[]> {
    let entries: Array<{ name: string; isFile: boolean }>
    try {
      entries = await io.readdir(dirOf(id))
    } catch (e) {
      if (missing(e)) return []
      throw e
    }
    const nums: number[] = []
    for (const e of entries) {
      const m = e.isFile ? FILE_RE.exec(e.name) : null
      if (m) nums.push(Number(m[1]))
    }
    return nums.sort((a, b) => a - b)
  }

  /**
   * The channel's `lastAt` goes forward to the last message among these lines; false when none is. It rides on the next write of
   * the index and asks for none: one lost in a fall comes back when the end of the record is read.
   */
  function noteLast(id: ChannelId, lines: readonly Line[]): boolean {
    const ch = channels.get(id)
    const said = lines.findLast((l) => l.kind === 'message' || l.kind === 'poll')
    if (!ch || !said) return false
    if (ch.lastAt === undefined || said.at > ch.lastAt) ch.lastAt = said.at
    return true
  }

  let filling: Promise<void> | undefined
  /** The newest file of each, and the one before it when that one has no message: never the whole record. */
  async function fill(): Promise<void> {
    const left = [...channels.values()].filter((ch) => ch.lastAt === undefined)
    const one = (ch: Channel): Promise<void> => lane(ch.id, async () => {
      if (ch.lastAt !== undefined) return
      for (const n of (await fileNumbers(ch.id)).slice(-2).reverse()) {
        if (noteLast(ch.id, parseLines((await io.tryReadText(`${dirOf(ch.id)}/${fileName(n)}`)) ?? '', identityOf))) { dirty = true; return }
      }
    }).catch((e: unknown) => log(`${ch.id}: last message not read: ${(e as Error).message}`))
    const work = async (): Promise<void> => { for (let ch = left.pop(); ch; ch = left.pop()) await one(ch) }
    await Promise.all(Array.from({ length: FILL_AT_ONCE }, work))
  }

  /** The last lines of the channel from disk (newest files first until enough), and what the newest file needs. */
  async function loadTail(id: ChannelId): Promise<{ lines: Line[]; cold: Cold }> {
    const nums = await fileNumbers(id)
    let lines: Line[] = []
    let needsNewline = false
    for (let i = nums.length - 1; i >= 0 && lines.length < tailLines; i--) {
      const body = (await io.tryReadText(`${dirOf(id)}/${fileName(nums[i]!)}`)) ?? ''
      if (i === nums.length - 1) needsNewline = body.length > 0 && !body.endsWith('\n')
      lines = parseLines(body, identityOf).concat(lines)
    }
    if (lines.length > tailLines) lines = lines.slice(lines.length - tailLines)
    noteLast(id, lines)
    return { lines, cold: { seq: lines.length ? lines[lines.length - 1]!.seq : 0, needsNewline } }
  }

  /** The channel's tail: from memory, or read once and kept. Inside the lane. */
  async function warm(id: ChannelId): Promise<Line[]> {
    const have = tails.get(id)
    if (have) {
      touch(id, have)
      return have
    }
    const { lines, cold } = await loadTail(id)
    colds.set(id, cold)
    touch(id, lines)
    return lines
  }

  /** Lines lo..hi from the files they live in. Inside the lane. */
  async function range(id: ChannelId, lo: number, hi: number): Promise<Line[]> {
    const out: Line[] = []
    for (let n = fileNo(lo); n <= fileNo(hi); n++) {
      const body = await io.tryReadText(`${dirOf(id)}/${fileName(n)}`)
      if (body) for (const l of parseLines(body, identityOf)) if (l.seq >= lo && l.seq <= hi) out.push(l)
    }
    return out.sort((a, b) => a.seq - b.seq)
  }

  async function slice(id: ChannelId, lo: number, hi: number): Promise<Line[]> {
    if (hi < lo || hi < 1) return []
    const tail = await warm(id)
    const first = tail.length ? tail[0]!.seq : 1
    if (lo >= first || first === 1) return tail.filter((l) => l.seq >= lo && l.seq <= hi)
    return range(id, lo, hi)
  }

  /** Lines lo..hi from the tail when it is in memory and covers them (left where it is in the LRU), else from the files. Inside the lane. */
  async function peekRange(id: ChannelId, lo: number, hi: number): Promise<Line[]> {
    if (hi < lo || hi < 1) return []
    const tail = tails.get(id)
    const first = tail?.length ? tail[0]!.seq : 1
    if (tail && (lo >= first || first === 1)) return tail.filter((l) => l.seq >= lo && l.seq <= hi)
    return range(id, lo, hi)
  }

  /** The last seq, without filling the tail: from memory, else from the newest file that has a line. Inside the lane. */
  async function lastOf(id: ChannelId): Promise<number> {
    const have = colds.get(id)
    if (have) return have.seq
    const nums = await fileNumbers(id)
    let seq = 0
    let needsNewline = false
    for (let i = nums.length - 1; i >= 0; i--) {
      const body = (await io.tryReadText(`${dirOf(id)}/${fileName(nums[i]!)}`)) ?? ''
      if (i === nums.length - 1) needsNewline = body.length > 0 && !body.endsWith('\n')
      const lines = parseLines(body, identityOf)
      if (lines.length) { seq = lines[lines.length - 1]!.seq; break }
    }
    colds.set(id, { seq, needsNewline })
    return seq
  }

  // ---- the audience (closed windows) ----
  /** Map order is the use order, as `tails`; at most `tailChannels`. */
  const audiences = new Map<ChannelId, Record<AgentId, Span[]>>()
  const keepAudience = (id: ChannelId, members: Record<AgentId, Span[]>): void => {
    audiences.delete(id)
    audiences.set(id, members)
    while (audiences.size > tailChannels) audiences.delete(audiences.keys().next().value as ChannelId)
  }

  /** The channel's closed windows: from memory, or audience.json read once. Inside the lane. */
  async function readAudience(id: ChannelId): Promise<Record<AgentId, Span[]>> {
    const have = audiences.get(id)
    if (have) {
      keepAudience(id, have)
      return have
    }
    const path = `${dirOf(id)}/${AUDIENCE_FILE}`
    const text = await io.tryReadText(path)
    let members: Record<AgentId, Span[]> = {}
    if (text !== undefined) {
      let parsed: AudienceFile | undefined
      try {
        const v = JSON.parse(text) as AudienceFile
        if (v && v.version === AUDIENCE_VERSION && v.members && typeof v.members === 'object') parsed = v
      } catch {
        // handled below
      }
      if (parsed) members = parsed.members
      else {
        // Kept beside, never overwritten: the windows in it are lost to the reads (they see less, never more) but not to disk.
        const aside = `${path}.unreadable-${now().getTime()}`
        log(`${id}/${AUDIENCE_FILE} unreadable; kept as ${aside}`)
        await io.rename(path, aside)
      }
    }
    keepAudience(id, members)
    return members
  }

  /**
   * Closes `agent`'s open window: [from, last] joins its spans in audience.json, written before the caller lets the member go.
   * Nothing is written when the window is empty (no line since it joined) or when it does not hear (deafened: already closed).
   */
  function closeWindow(id: ChannelId, agent: AgentId, m: Member): Promise<void> {
    // Not hearing (deafened, or out of a reserved conversation): its window is closed already.
    const ch = channels.get(id)
    if (m.deafened !== undefined || (ch && isOutOfReserve(ch, agent))) return Promise.resolve()
    return lane(id, async () => {
      const lo = m.from ?? 1
      const last = await lastOf(id)
      if (last < lo) return
      const members = await readAudience(id)
      const next = { ...members, [agent]: addSpan(members[agent] ?? [], lo, last) }
      const file: AudienceFile = { version: AUDIENCE_VERSION, members: next }
      await io.writeTextAtomic(`${dirOf(id)}/${AUDIENCE_FILE}`, JSON.stringify(file))
      keepAudience(id, next)
    })
  }

  // ---- the members' own objects ----
  /** Map order is the use order, as `tails`; at most `tailChannels`. */
  const propsOf = new Map<ChannelId, PropsFile['members']>()
  const keepProps = (id: ChannelId, members: PropsFile['members']): void => {
    propsOf.delete(id)
    propsOf.set(id, members)
    while (propsOf.size > tailChannels) propsOf.delete(propsOf.keys().next().value as ChannelId)
  }

  /** The channel's props.json: from memory, or read once. Inside the lane. */
  async function loadProps(id: ChannelId): Promise<PropsFile['members']> {
    let members = propsOf.get(id)
    if (!members) {
      const path = `${dirOf(id)}/${PROPS_FILE}`
      const text = await io.tryReadText(path)
      members = {}
      if (text !== undefined) {
        try {
          members = propsFileSchema.parse(JSON.parse(text)).members
        } catch {
          const aside = `${path}.unreadable-${now().getTime()}`
          log(`${id}/${PROPS_FILE} unreadable; kept as ${aside}`)
          await io.rename(path, aside)
        }
      }
    }
    keepProps(id, members)
    return members
  }

  /** Writes the file with `agent`'s object replaced, or without it. Inside the lane. */
  async function writeProps(id: ChannelId, agent: AgentId, entry: PropsFile['members'][string] | undefined): Promise<void> {
    const { [agent]: had, ...rest } = await loadProps(id)
    if (!had && !entry) return
    const next = entry ? { ...rest, [agent]: entry } : rest
    await io.writeTextAtomic(`${dirOf(id)}/${PROPS_FILE}`, JSON.stringify({ version: 1, members: next } satisfies PropsFile))
    keepProps(id, next)
  }

  /** The object of one that is no member any more. A failure only leaves it on disk, where its `since` keeps it unread. */
  const dropProps = (id: ChannelId, agent: AgentId): Promise<void> =>
    lane(id, () => writeProps(id, agent, undefined)).catch((e: unknown) => log(`${id}/${PROPS_FILE}: ${agent} not taken out: ${(e as Error).message}`))

  // ---- structure ----
  const need = (id: ChannelId): Channel | undefined => channels.get(id)
  const failure = (error: StoreError): Failure => ({ ok: false, error })

  /** One more change of who hears the channel (`Channel.audRev`). */
  const bump = (ch: Channel): void => { ch.audRev = (ch.audRev ?? 0) + 1 }

  /**
   * Ends the reserved conversation of `ch` in memory (the caller writes the index): who was out only because of it hears again
   * from `last + 1` and owes the gap. Returns those.
   */
  function endReserve(ch: Channel, last: number): AgentId[] {
    const r = ch.reserved
    if (!r) return []
    const until = stamp()
    const back = agentsOf(ch).filter((a) => isOutOfReserve(ch, a))
    for (const a of back) {
      const m = ch.members[a]!
      m.from = last + 1
      m.gap = { since: m.since > r.since ? m.since : r.since, until }
    }
    delete ch.reserved
    bump(ch)
    return back
  }

  /** Takes `agent` out of the members; returns whether it gave the channel up (the person, its owner from now on, is then in it). */
  function drop(ch: Channel, agent: AgentId, why: 'left' | 'removed' | 'forgotten'): boolean {
    const ended = endsOwnership(ch, agent)
    const name = ch.members[agent]!.name
    if (hears(ch, agent)) bump(ch)
    // One who comes back during the reservation comes as one who joins: it does not hear until the end.
    if (ch.reserved?.heard.includes(agent)) ch.reserved.heard = ch.reserved.heard.filter((a) => a !== agent)
    delete ch.members[agent]
    indexDrop(agent, ch.id)
    if (ended) {
      ch.ownerEnded = { at: stamp(), name, why }
      personOwns(ch, 'self', ch.ownerEnded.at)
    }
    return ended
  }

  /**
   * The page with the edits and deletions folded in: what follows the page (up to AMEND_WINDOW lines, from `more`) is read only
   * when the page holds a speech of who can change one (the person, a being) and the record goes on past it. `last`: the channel's last seq when known.
   */
  async function folded(page: Line[], last: number | undefined, more: (lo: number, hi: number) => Promise<Line[]>): Promise<Line[]> {
    if (!page.some((l) => l.kind === 'message' && (l.from.seat === USER || isBeingId(l.from.seat)))) return page
    const end = page[page.length - 1]!.seq
    const after = last !== undefined && end >= last ? [] : await more(end + 1, last === undefined ? end + AMEND_WINDOW : Math.min(last, end + AMEND_WINDOW))
    return foldAmends(page, after)
  }

  /** The lines with the name each author has now while it is a member (see the header); a line already right is the same object. */
  function named(id: ChannelId, lines: Line[]): Line[] {
    const ch = channels.get(id)
    if (!ch) return lines
    return lines.map((l) => {
      const m = l.from.seat !== USER && Object.hasOwn(ch.members, l.from.seat) ? ch.members[l.from.seat] : undefined
      return m && m.name !== l.from.name ? { ...l, from: { ...l.from, name: m.name } } : l
    })
  }

  const store: ChannelStore = {
    channels: () => [...channels.values()],
    get: (id) => channels.get(id),
    findOpen,
    openNames: () => ({ has: (name: string) => findOpen(name) !== undefined }),
    channelsOf: (agent) => [...(byAgent.get(agent) ?? [])].map((id) => channels.get(id)!),

    async create(input) {
      if (!isRoomName(input.name)) return failure('bad-name')
      if (findOpen(input.name)) return failure('name-taken')
      const id = input.desk !== undefined ? deskChannelId(input.desk) : freshId()
      if (channels.has(id)) return failure('exists')
      const at = stamp()
      const ch: Channel = {
        id, name: input.name, title: input.title ?? input.name, owner: input.owner, createdAt: at, createdBy: input.createdBy, members: {}, seenByUser: 0,
      }
      if (input.desk !== undefined) {
        ch.desk = input.desk
        ch.nameBy = input.nameBy ?? 'desk'
      }
      if (input.kind === 'broadcast' && input.desk === undefined) ch.kind = 'broadcast'
      if (input.owner.kind === 'agent') {
        ch.members[input.owner.id] = { since: at, by: input.createdBy === input.owner.id ? 'self' : input.createdBy === USER ? 'user' : input.createdBy, name: input.owner.name }
        indexAdd(input.owner.id, id)
      }
      if (input.owner.kind === 'user' || (input.createdBy === USER && ch.kind !== 'broadcast')) {
        personEnters(ch, ch.desk !== undefined ? 'desk' : input.createdBy === USER ? 'self' : input.createdBy, at)
      }
      channels.set(id, ch)
      await persist()
      return { ok: true, channel: ch }
    },

    async join(id, agent, name, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (Object.hasOwn(ch.members, agent)) return { ok: true, channel: ch, already: true }
      // Its window opens after the last line: what was said before it came is not its to see (rules.ts `visibleTo`).
      const from = (await lane(id, () => lastOf(id))) + 1
      if (Object.hasOwn(ch.members, agent)) return { ok: true, channel: ch, already: true }
      ch.members[agent] = { since: stamp(), by, name, from }
      indexAdd(agent, id)
      // During a reserved conversation one who joins is not of its `heard`: it hears nothing until it ends, and who hears is the same.
      if (hears(ch, agent)) bump(ch)
      unremove(ch, agent)
      await persist()
      return { ok: true, channel: ch, already: false }
    },

    async leave(id, agent) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
      await closeWindow(id, agent, ch.members[agent]!)
      if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
      const endedOwner = drop(ch, agent, 'left')
      await persist()
      await dropProps(id, agent)
      return { ok: true, channel: ch, endedOwner }
    },

    async remove(id, agent, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
      await closeWindow(id, agent, ch.members[agent]!)
      if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
      const endedOwner = drop(ch, agent, 'removed')
      ch.removed = [...(ch.removed ?? []).filter((a) => a !== agent), agent]
      if (agent === USER && by !== undefined) ch.personRemovedBy = by
      await persist()
      await dropProps(id, agent)
      return { ok: true, channel: ch, endedOwner }
    },

    async forget(agent) {
      const out: Array<{ channel: Channel; endedOwner: boolean }> = []
      for (const id of [...(byAgent.get(agent) ?? [])]) {
        const ch = channels.get(id)
        if (!ch || !Object.hasOwn(ch.members, agent)) continue
        await closeWindow(id, agent, ch.members[agent]!)
        if (Object.hasOwn(ch.members, agent)) out.push({ channel: ch, endedOwner: drop(ch, agent, 'forgotten') })
      }
      if (out.length) await persist()
      for (const { channel: { id } } of out) await dropProps(id, agent)
      return out
    },

    async renameMember(agent, name) {
      const changed: Channel[] = []
      for (const id of byAgent.get(agent) ?? []) {
        const ch = channels.get(id)
        const m = ch && Object.hasOwn(ch.members, agent) ? ch.members[agent] : undefined
        if (!ch || !m) continue
        const owner = ch.owner.kind === 'agent' && ch.owner.id === agent && ch.owner.name !== name
        if (m.name === name && !owner) continue
        m.name = name
        if (owner) ch.owner = { ...ch.owner, name } as ChannelOwner
        changed.push(ch)
      }
      if (changed.length) await persist()
      return changed
    },

    async clearRemoved(id, agent) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!ch.removed?.includes(agent)) return { ok: true, channel: ch, changed: false }
      unremove(ch, agent)
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async mute(id, agent, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const m = ch.members[agent]
      if (!m || !Object.hasOwn(ch.members, agent)) return failure('not-member')
      if (m.muted) return { ok: true, channel: ch, changed: false }
      m.muted = { since: stamp(), by }
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async deafen(id, agent, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const m = Object.hasOwn(ch.members, agent) ? ch.members[agent] : undefined
      if (!m) return failure('not-member')
      if (m.deafened) return { ok: true, channel: ch, changed: false }
      // The window closes before the mark: closeWindow writes nothing for a deafened member (its window is already closed).
      await closeWindow(id, agent, m)
      if (!Object.hasOwn(ch.members, agent) || ch.members[agent] !== m) return failure('not-member')
      if (m.deafened) return { ok: true, channel: ch, changed: false }
      if (hears(ch, agent)) bump(ch)
      m.deafened = { since: stamp(), by }
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async undeafen(id, agent) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
      if (!ch.members[agent]!.deafened) return { ok: true, channel: ch, changed: false }
      // What was said while it was out stays out: its new window opens after the last line.
      const from = (await lane(id, () => lastOf(id))) + 1
      const m = Object.hasOwn(ch.members, agent) ? ch.members[agent] : undefined
      if (!m) return failure('not-member')
      const was = m.deafened
      if (!was) return { ok: true, channel: ch, changed: false }
      delete m.deafened
      m.from = from
      if (hears(ch, agent)) bump(ch)
      await persist()
      return { ok: true, channel: ch, changed: true, was }
    },

    async holdResult(id, agent, line) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const m = Object.hasOwn(ch.members, agent) ? ch.members[agent] : undefined
      if (!m) return { ok: true, channel: ch }
      // Deafened: kept there until it is called back; out of a reservation: kept in what it is owed on return.
      if (m.deafened) m.deafened.results = [...(m.deafened.results ?? []).filter((s) => s !== line), line]
      else m.owed = { ...m.owed, results: [...(m.owed?.results ?? []).filter((s) => s !== line), line] }
      await persist()
      return { ok: true, channel: ch }
    },

    async owe(id, agent, o) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const m = Object.hasOwn(ch.members, agent) ? ch.members[agent] : undefined
      if (!m) return { ok: true, channel: ch }
      if (o.gap) m.gap = { ...o.gap }
      const results = [...new Set([...(m.owed?.results ?? []), ...(o.results ?? [])])]
      const notice = o.notice ?? m.owed?.notice
      const by = o.notice ? (o.by === USER ? undefined : o.by) : m.owed?.by
      m.owed = { ...(notice ? { notice } : {}), ...(results.length ? { results } : {}), ...(by ? { by } : {}) }
      await persist()
      return { ok: true, channel: ch }
    },

    clearOwed(id, agent) {
      const members = channels.get(id)?.members
      if (members && Object.hasOwn(members, agent) && members[agent]!.owed) {
        delete members[agent]!.owed
        dirty = true
      }
    },

    async unask(id, agent, seqs) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      let changed = false
      for (const seq of seqs) {
        const poll = ch.polls?.[String(seq)]
        if (!poll?.asked || !Object.hasOwn(poll.asked, agent)) continue
        const { [agent]: _gone, ...rest } = poll.asked
        if (Object.keys(rest).length) poll.asked = rest
        else delete poll.asked
        changed = true
      }
      if (changed) await persist()
      return { ok: true, channel: ch }
    },

    async unmute(id, agent) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const m = ch.members[agent]
      if (!m || !Object.hasOwn(ch.members, agent)) return failure('not-member')
      if (!m.muted) return { ok: true, channel: ch, changed: false }
      delete m.muted
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async close(id, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (ch.closed) return { ok: true, channel: ch, changed: false }
      const last = ch.reserved ? await lane(id, () => lastOf(id)) : 0
      if (ch.closed) return { ok: true, channel: ch, changed: false }
      const back = endReserve(ch, last)
      ch.closed = { at: stamp(), by }
      await persist()
      return { ok: true, channel: ch, changed: true, ...(back.length ? { back } : {}) }
    },

    async reserve(id, heard, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      // Every window of who is left out closes at the last line, in one write of audience.json, before the index lets them go.
      const out = await lane(id, async () => {
        const left = agentsOf(ch).filter((a) => !heard.includes(a) && hears(ch, a))
        const last = await lastOf(id)
        const members = await readAudience(id)
        let next: Record<AgentId, Span[]> | undefined
        for (const a of left) {
          const lo = ch.members[a]!.from ?? 1
          if (last < lo) continue
          next ??= { ...members }
          next[a] = addSpan(members[a] ?? [], lo, last)
        }
        if (next) {
          const file: AudienceFile = { version: AUDIENCE_VERSION, members: next }
          await io.writeTextAtomic(`${dirOf(id)}/${AUDIENCE_FILE}`, JSON.stringify(file))
          keepAudience(id, next)
        }
        return left
      })
      ch.reserved = { since: stamp(), by, heard: heard.filter((a) => Object.hasOwn(ch.members, a)) }
      bump(ch)
      await persist()
      return { ok: true, channel: ch, out }
    },

    async unreserve(id) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!ch.reserved) return { ok: true, channel: ch, changed: false, back: [] }
      const last = await lane(id, () => lastOf(id))
      if (!ch.reserved) return { ok: true, channel: ch, changed: false, back: [] }
      const back = endReserve(ch, last)
      await persist()
      return { ok: true, channel: ch, changed: true, back }
    },

    clearGap(id, agent) {
      const members = channels.get(id)?.members
      if (members && Object.hasOwn(members, agent) && members[agent]!.gap) {
        delete members[agent]!.gap
        dirty = true
      }
    },

    async share(id, agent, lo, hi, by = USER) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
      await lane(id, async () => {
        const members = await readAudience(id)
        const next = { ...members, [agent]: addSpan(members[agent] ?? [], lo, hi) }
        const file: AudienceFile = { version: AUDIENCE_VERSION, members: next }
        await io.writeTextAtomic(`${dirOf(id)}/${AUDIENCE_FILE}`, JSON.stringify(file))
        keepAudience(id, next)
      })
      const m = Object.hasOwn(ch.members, agent) ? ch.members[agent] : undefined
      if (!m) return failure('not-member')
      const sharers = [...new Set([...(m.sharedBy ?? (m.shared?.length ? [USER] : [])), by])]
      m.shared = addSpan(m.shared ?? [], lo, hi)
      if (sharers.length > 1 || sharers[0] !== USER) m.sharedBy = sharers
      await persist()
      return { ok: true, channel: ch }
    },

    clearShared(id, agent) {
      const members = channels.get(id)?.members
      if (members && Object.hasOwn(members, agent) && members[agent]!.shared) {
        delete members[agent]!.shared
        delete members[agent]!.sharedBy
        dirty = true
      }
    },

    async reopen(id) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (!ch.closed) return { ok: true, channel: ch, changed: false }
      if (findOpen(ch.name)) return failure('name-taken')
      delete ch.closed
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async setQuiet(id, on, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if ((ch.quiet !== undefined) === on) return { ok: true, channel: ch, changed: false }
      if (on) ch.quiet = { since: stamp(), by }
      else delete ch.quiet
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async setStarred(id, on) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if ((ch.starred === true) === on) return { ok: true, channel: ch, changed: false }
      if (on) ch.starred = true
      else delete ch.starred
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async setPinned(id, seq, on) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const had = ch.pins ?? []
      if (had.includes(seq) === on) return { ok: true, channel: ch, changed: false }
      const pins = on ? [...had, seq] : had.filter((s) => s !== seq)
      if (pins.length > 0) ch.pins = pins
      else delete ch.pins
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async setOwner(id, owner, by = 'self') {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      ch.owner = owner
      delete ch.ownerEnded
      if (owner.kind === 'user') personOwns(ch, by, stamp())
      await persist()
      return { ok: true, channel: ch }
    },

    async setTitle(id, title) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (ch.title === title) return { ok: true, channel: ch, changed: false }
      ch.title = title
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async rename(id, name, by) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      if (ch.name === name) return { ok: true, channel: ch, changed: false }
      if (!isRoomName(name)) return failure('bad-name')
      if (findOpen(name)) return failure('name-taken')
      ch.name = name
      if (by !== undefined && ch.desk !== undefined) ch.nameBy = by
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    async setNameBy(id, by) {
      const ch = need(id)
      if (!ch || ch.desk === undefined) return failure('unknown-channel')
      if (ch.nameBy === by) return { ok: true, channel: ch, changed: false }
      ch.nameBy = by
      await persist()
      return { ok: true, channel: ch, changed: true }
    },

    markSeen(id, seq) {
      const ch = channels.get(id)
      if (ch && seq > ch.seenByUser) {
        ch.seenByUser = seq
        dirty = true
      }
    },

    markReactionsSeen(id, agent, seq) {
      const m = channels.get(id)?.members[agent]
      if (m && Object.hasOwn(channels.get(id)!.members, agent) && seq > (m.reactionsSeen ?? 0)) {
        m.reactionsSeen = seq
        dirty = true
      }
    },

    armReaction(id, agent, at) {
      const members = channels.get(id)?.members
      const m = members && Object.hasOwn(members, agent) ? members[agent] : undefined
      if (!m || (m.reactionDue !== undefined && m.reactionDue <= at)) return false
      m.reactionDue = at
      dirty = true
      return true
    },

    clearReactionDue(id, agent) {
      const members = channels.get(id)?.members
      if (members && Object.hasOwn(members, agent) && members[agent]!.reactionDue !== undefined) {
        delete members[agent]!.reactionDue
        dirty = true
      }
    },

    markRead(id, agent, seq) {
      const members = channels.get(id)?.members
      const m = members && Object.hasOwn(members, agent) ? members[agent] : undefined
      if (!m || !(seq > (m.readUpTo ?? 0))) return false
      m.readUpTo = seq
      dirty = true
      return true
    },

    async flush() {
      if (dirty) await persist()
    },

    async openPoll(id, poll) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      ch.polls = { ...(ch.polls ?? {}), [String(poll.seq)]: poll }
      await persist()
      return { ok: true, channel: ch, poll }
    },

    async setVote(id, seq, who, vote, change) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const poll = ch.polls?.[String(seq)]
      if (!poll) return failure('unknown-poll')
      poll.votes[who] = vote
      if (change) poll.changes = { ...(poll.changes ?? {}), [who]: (poll.changes?.[who] ?? 0) + 1 }
      await persist()
      return { ok: true, channel: ch, poll }
    },

    async setAsked(id, seq, asked) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const poll = ch.polls?.[String(seq)]
      if (!poll) return failure('unknown-poll')
      poll.asked = { ...(poll.asked ?? {}), ...asked }
      await persist()
      return { ok: true, channel: ch, poll }
    },

    async closePoll(id, seq, line) {
      const ch = need(id)
      if (!ch) return failure('unknown-channel')
      const poll = ch.polls?.[String(seq)]
      if (!poll) return failure('unknown-poll')
      delete ch.polls![String(seq)]
      if (Object.keys(ch.polls!).length === 0) delete ch.polls
      ch.pollsClosed = [...(ch.pollsClosed ?? []), { poll: seq, line }].slice(-POLLS_CLOSED_KEPT)
      await persist()
      return { ok: true, channel: ch, poll }
    },

    append(id, input) {
      return lane(id, async () => {
        let cold = colds.get(id)
        if (!cold) {
          await io.mkdirp(dirOf(id))
          await warm(id)
          cold = colds.get(id)!
        } else if (cold.seq === 0) {
          // A read before the first line warmed it without the folder.
          await io.mkdirp(dirOf(id))
        }
        const line: Line = { ...input, seq: cold.seq + 1, at: input.at ?? stamp() }
        const prefix = cold.needsNewline ? '\n' : ''
        await io.appendText(`${dirOf(id)}/${fileName(fileNo(line.seq))}`, `${prefix}${JSON.stringify(line)}\n`)
        cold.seq = line.seq
        cold.needsNewline = false
        noteLast(id, [line])
        const tail = tails.get(id)
        if (tail) {
          tail.push(line)
          if (tail.length > tailLines) tail.splice(0, tail.length - tailLines)
          touch(id, tail)
        }
        return line
      })
    },

    fillLast: () => (filling ??= fill()),

    lastSeq(id) {
      return lane(id, async () => {
        if (!colds.has(id)) await warm(id)
        return colds.get(id)!.seq
      })
    },

    history(id, before, limit = PAGE) {
      return lane(id, async () => {
        await warm(id)
        const last = colds.get(id)!.seq
        const hi = before === undefined ? last : Math.min(before - 1, last)
        return named(id, await folded(await slice(id, Math.max(1, hi - limit + 1), hi), last, (a, b) => slice(id, a, b)))
      })
    },

    since(id, since, limit = PAGE) {
      return lane(id, async () => {
        await warm(id)
        const last = colds.get(id)!.seq
        const lo = Math.max(1, since + 1)
        return named(id, await folded(await slice(id, lo, Math.min(last, lo + limit - 1)), last, (a, b) => slice(id, a, b)))
      })
    },

    page(id, viewer, at, limit = PAGE) {
      return lane(id, async () => {
        // An agent's read fills no tail before it knows it sees something (`list --all` over channels it was never in).
        if (viewer === 'all') await warm(id)
        const last = viewer === 'all' ? colds.get(id)!.seq : await lastOf(id)
        // An agent's ranges come from the tail when it is in memory, else from the files under them only (`peekRange`): its read
        // never fills the tail with lines of a gap.
        const get = viewer === 'all' ? slice : peekRange
        const fold = async (lo: number, hi: number): Promise<Line[]> => folded(await get(id, lo, hi), last, (a, b) => get(id, a, b))
        if (viewer === 'all') {
          if (at.since !== undefined) {
            const lo = Math.max(1, at.since + 1)
            const hi = Math.min(last, lo + limit - 1)
            const lines = named(id, await fold(lo, hi))
            return { lines, start: lo, end: Math.max(at.since, hi), more: hi < last, last }
          }
          const hi = at.before === undefined ? last : Math.min(at.before - 1, last)
          const lo = Math.max(1, hi - limit + 1)
          const lines = named(id, await fold(lo, hi))
          return { lines, start: lo, end: hi, more: lo > 1, last }
        }
        const ch = channels.get(id)
        const closed = (await readAudience(id))[viewer] ?? []
        const wins = ch ? windowsOf(viewer, ch, closed, last) : closed.filter((s) => s[0] <= last)
        const sees = (l: Line): boolean => (ch ? lineVisibleTo(viewer, l, ch, closed) : lineVisibleTo(viewer, l, { members: {} }, closed))
        // Ranges of the windows, CHUNK seqs at a time, until the page has a line or the windows end in that direction. A chunk
        // never reads a seq of a gap; the lines of a window it does not see (a derived line on a line outside) are dropped.
        // A broadcast's target fills its page (its lines are few among the others') within SCAN_CAP seqs; any other agent stops at the first chunk with a line.
        const capped = ch !== undefined && ch.kind === 'broadcast' && !hears(ch, viewer)
        const chunk = capped ? PAGE : Math.max(limit, 64)
        const out: Line[] = []
        let examined = 0
        const done = (): boolean => (capped ? out.length >= limit || examined >= SCAN_CAP : out.length > 0)
        const withExamined = (p: Page): Page => (capped ? { ...p, examined } : p)
        if (at.since !== undefined) {
          let from = Math.max(1, at.since + 1)
          let end = at.since
          let wi = 0
          while (!done()) {
            let want = chunk
            const ranges: Array<[number, number]> = []
            for (; wi < wins.length && want > 0; ) {
              const w = wins[wi]!
              if (w[1] < from) { wi++; continue }
              const a = Math.max(w[0], from)
              const b = Math.min(w[1], a + want - 1)
              ranges.push([a, b])
              want -= b - a + 1
              from = b + 1
              if (b === w[1]) wi++
            }
            if (ranges.length === 0) break
            for (const [a, b] of ranges) { examined += b - a + 1; for (const l of await fold(a, b)) if (sees(l)) out.push(l) }
            end = ranges[ranges.length - 1]![1]
          }
          if (out.length > limit) { out.length = limit; end = out[limit - 1]!.seq }
          return withExamined({ lines: named(id, out), start: Math.max(1, at.since + 1), end, more: wins.some((w) => w[1] > end), last })
        }
        let top = at.before === undefined ? last : Math.min(at.before - 1, last)
        let start = top + 1
        let wi = wins.length - 1
        while (!done()) {
          let want = chunk
          const ranges: Array<[number, number]> = []
          for (; wi >= 0 && want > 0; ) {
            const w = wins[wi]!
            if (w[0] > top) { wi--; continue }
            const b = Math.min(w[1], top)
            const a = Math.max(w[0], b - want + 1)
            ranges.unshift([a, b])
            want -= b - a + 1
            top = a - 1
            if (a === w[0]) wi--
          }
          if (ranges.length === 0) break
          const got: Line[] = []
          for (const [a, b] of ranges) { examined += b - a + 1; for (const l of await fold(a, b)) if (sees(l)) got.push(l) }
          out.unshift(...got)
          start = ranges[0]![0]
        }
        if (out.length > limit) { out.splice(0, out.length - limit); start = out[0]!.seq }
        const end = at.before === undefined ? last : Math.min(at.before - 1, last)
        return withExamined({ lines: named(id, out), start, end, more: wins.some((w) => w[0] < start), last })
      })
    },

    peekTail(id, count) {
      return lane(id, async () => {
        const cold = colds.get(id)
        if (cold) return { last: cold.seq, lines: named(id, await folded(await peekRange(id, Math.max(1, cold.seq - count + 1), cold.seq), cold.seq, (a, b) => peekRange(id, a, b))) }
        // Never read before: the newest files first until the window is covered. The newest one also says the last seq and
        // whether it ends torn, which the store keeps (`colds`, one entry per channel) so the next read knows without disk.
        const nums = await fileNumbers(id)
        let lines: Line[] = []
        let needsNewline = false
        let last: number | undefined
        for (let i = nums.length - 1; i >= 0; i--) {
          const body = (await io.tryReadText(`${dirOf(id)}/${fileName(nums[i]!)}`)) ?? ''
          if (i === nums.length - 1) needsNewline = body.length > 0 && !body.endsWith('\n')
          lines = parseLines(body, identityOf).concat(lines)
          if (last === undefined && lines.length) last = lines[lines.length - 1]!.seq
          if (last !== undefined && lines[0]!.seq <= last - count + 1) break
        }
        const seq = last ?? 0
        colds.set(id, { seq, needsNewline })
        return { last: seq, lines: named(id, await folded(lines.filter((l) => l.seq > seq - count), seq, (a, b) => peekRange(id, a, b))) }
      })
    },

    peek(id, lo, hi) {
      return lane(id, async () => named(id, await folded(await peekRange(id, lo, hi), colds.get(id)?.seq, (a, b) => peekRange(id, a, b))))
    },

    knownLast: (id) => colds.get(id)?.seq,

    audience: (id) => lane(id, () => readAudience(id)),

    cachedChannels: () => [...tails.keys()],
    readProps(id, agent) {
      return lane(id, async () => {
        const ch = need(id)
        if (!ch) return failure('unknown-channel')
        if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
        const all = await loadProps(id)
        const mine = Object.hasOwn(all, agent) ? all[agent] : undefined
        return { ok: true as const, props: mine && mine.since === ch.members[agent]?.since ? mine.props : {} }
      })
    },

    setProps(id, agent, props) {
      return lane(id, async () => {
        const ch = need(id)
        if (!ch) return failure('unknown-channel')
        if (!Object.hasOwn(ch.members, agent)) return failure('not-member')
        await writeProps(id, agent, Object.keys(props).length ? { since: ch.members[agent]!.since, props } : undefined)
        return { ok: true as const, props }
      })
    },

    filesDir: (id) => `${dirOf(id)}/${FILES_DIR}`,

    async readRound(id, seq) {
      const text = await io.tryReadText(`${dirOf(id)}/${ROUNDS_DIR}/${seq}.json`)
      if (text === undefined) return undefined
      try {
        const v = JSON.parse(text) as { version?: number; round?: Round }
        return v?.version === ROUNDS_VERSION && v.round && v.round.seq === seq ? v.round : undefined
      } catch { log(`round ${id}#${seq} unreadable`); return undefined }
    },
    writeRound: (id, round) => io.writeTextAtomic(`${dirOf(id)}/${ROUNDS_DIR}/${round.seq}.json`, JSON.stringify({ version: ROUNDS_VERSION, round })),
    async readOpenRounds(id) {
      const text = await io.tryReadText(`${dirOf(id)}/${ROUNDS_DIR}/open.json`)
      if (text === undefined) return []
      try {
        const v = JSON.parse(text) as { version?: number; open?: unknown }
        return v?.version === ROUNDS_VERSION && Array.isArray(v.open) ? v.open.filter((n): n is number => Number.isInteger(n)) : []
      } catch { log(`rounds/open.json of ${id} unreadable`); return [] }
    },
    writeOpenRounds: (id, seqs) => io.writeTextAtomic(`${dirOf(id)}/${ROUNDS_DIR}/open.json`, JSON.stringify({ version: ROUNDS_VERSION, open: [...seqs] })),
  }
  return store
}
