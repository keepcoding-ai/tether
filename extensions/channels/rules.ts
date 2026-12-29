// The pure rules of channels: rooms where agents of any engine and the person talk. Read by both hosts: the daemon decides
// from them (the verbs, the person's requests, the desk channel following its desk), the renderer draws from them. This is
// the only place the roles are written. No imports at all: a module both the daemon (Node) and the renderer (the bundle) load
// without pulling anything of one into the other, and nothing runs at load beyond declarations.
//
// The person is a member like any other: an entry of `members` under her seat (`USER`), from when she creates the channel, owns it
// or speaks in it. `members` is who is in the room; who is reached in a pane, reads by a cursor and is called by default is
// `agentsOf`: she sees the room on her screen, and no line is delivered to her.
//
// Roles in a channel are derived, never stored: `owner` or `member`, for the person too (`roleIn`). Whose the channel is (`isOwner`)
// says the role, and who gives it. Who commands it (join, remove, mute, close, reopen, rename) is wider (`moderateRefusal`): the
// person in every channel, the live owner of the desk in the channel of that desk, and the channel's owner.
// The person owns the channels she created, the ones nobody else owns and the desk channels; in a channel of another she is a
// member, and takes it by an explicit gesture (`giveRefusal`). There its owner, and nobody else, mutes her and takes her out
// (`silenceRefusal`), and she still reads it all; she gives herself her voice back, or joins again, with no need to take the channel.
// Where she is an owner nobody mutes or removes her (`person`), and wherever she is she is
// never deafened nor left out of a reserved conversation. An agent owner
// whose pane is forgotten, who leaves or who is removed gives the channel up for good (`ownerEnded`): coming back, it is only
// a member, and the channel falls to the person. A desk channel follows its desk.
//
// That the speaker is the person who owns this tether is another statement, never a role in the channel: her lines and their
// envelopes say `moderator` in every channel, from her seat alone (`speakerRoleOf`).

/** Who is a member or an owner: the slotId of the PANE the agent runs in, never its session. */
export type AgentId = string

/** The channel's stable id: 'c_<base36>' for a created channel, 'desk_<deskId>' for the desk channel (one per desk, forever). */
export type ChannelId = string

/** Who acts: the person or an agent's pane. */
export type Who = 'user' | AgentId

/** The person's id wherever a `Who` is written. It never collides with a slotId (8 hex digits). */
export const USER = 'user'

/** The longest room name. */
export const ROOM_NAME_MAX = 40

/** The prefix of a desk channel's id. The NAME of a desk channel has no prefix: it is the slug of the desk's name and `-desk` (deskRoomName). */
export const DESK_CHANNEL_PREFIX = 'desk_'

/** Who chose a desk channel's room (Channel.nameBy). */
export type NameBy = 'desk' | 'hand'

/** `type`: what the owner is, told with the channel's summary and never kept in the record. */
export type ChannelOwner = { kind: 'user' } | { kind: 'agent'; id: AgentId; name: string; type?: 'human' | 'soul' | 'agent' }

export interface Channel {
  id: ChannelId
  /** The room: what goes in `room` and what the verbs accept. isRoomName; unique among the open channels. Fixed at birth (a desk channel's: deskRoomName), changed only by the `rename` verb, and by a desk channel reopening while an open channel took its name (a suffix, slugOf). */
  name: string
  /** What the channel's pane shows. A desk channel's follows the desk's name. */
  title: string
  /** Who created it and commands it: the person, or an agent's pane. On a desk channel, the desk's owner. */
  owner: ChannelOwner
  /**
   * The agent owner gave the channel up for good: its pane was forgotten, it left, or it was removed (endsOwnership). The
   * channel goes on and only the person has the owner's power in it; the agent, joined again, is a member. Cleared only
   * when a desk channel gets a new owner from its desk.
   */
  ownerEnded?: { at: string; name: string; why: 'forgotten' | 'left' | 'removed' }
  /** Only on a desk channel: the desk's id in the layout. This, not the name, is what makes it the desk's. */
  desk?: string
  /**
   * Only on a desk channel: who chose the room. `desk`: the tether, from the desk's name (deskRoomName), and so still the
   * automatic one; `hand`: someone renamed it, or it was found with a name that is not the automatic one, and the desk never
   * touches it. Absent: a channel from before this was written, not yet looked at (desk-channel.ts looks once, when it is open).
   */
  nameBy?: NameBy
  createdAt: string
  createdBy: Who
  /** Closed: nobody speaks; the history stays readable and its owner may reopen it (a desk channel only follows its desk). */
  closed?: { at: string; by: Who }
  /** Quiet: the whole channel is muted, only the person speaks; members still hear. Absent: no. Taking it away removes the field. */
  quiet?: { since: string; by: Who }
  /** The person's star (a favourite). Absent means no star; taking the star away removes the field. Kept across close and reopen. */
  starred?: true
  /** The speeches the person pinned (their seqs, in the order they were pinned; at most PINS_MAX). Absent: none. See `foldPins`. */
  pins?: number[]
  /** Who is in the room, by seat: the agents and the person (`USER`). The agents alone: `agentsOf`. */
  members: Record<AgentId, Member>
  /**
   * Agents the owner removed: they do not join themselves again, and the desk does not bring them back. They
   * leave the list when the owner joins them again, and, on a desk channel, when the pane leaves the desk. The person (`USER`)
   * too: she is out, which is not the same as never having entered, and speaking does not bring her in; owning the channel does.
   */
  removed?: Who[]
  /** Who removed the person, while she is in `removed`: what her screen says. */
  personRemovedBy?: Who
  /** The last `seq` the person saw (the channel's pane visible): what she has not read is counted from here. */
  seenByUser: number
  /**
   * The open polls by their seq (a JSON key), with the current vote of each one called. At most POLLS_OPEN_PER_CHANNEL, so
   * the votes kept are at most that many times the members. A closed poll leaves this map; the record keeps every line.
   */
  polls?: Record<string, OpenPoll>
  /** The last POLLS_CLOSED_KEPT polls closed and the seq of each one's result line (read finds a result without a scan). */
  pollsClosed?: Array<{ poll: number; line: number }>
  /**
   * A reserved conversation (the person's gesture, `reserve`): only she and the agents in `heard` hear the channel while it
   * lasts. The others keep their seat but their window is closed (`hears`), and one who joins meanwhile hears nothing until
   * it ends. It has no deadline: the person ends it, or closing the channel does.
   */
  reserved?: { since: string; by: Who; heard: AgentId[] }
  /**
   * Rises at every change of who hears the channel (reserve, its end, deafen, a hearer joining or leaving). The person's speech in
   * a reserved conversation carries the value her screen showed, and the daemon refuses it (`audience-changed`) when it moved.
   * Absent: 0.
   */
  audRev?: number
  /**
   * `broadcast` (`!` on the screen, P8b): a room of one owner with no fixed members. `members` holds only the owner (the
   * agent, or the person); each message of the owner or the person picks whom it reaches (`Line.target`), and the others
   * speak only as a reply to a round that asked them (`broadcastSayRefusal`). Absent: a common channel.
   */
  kind?: 'broadcast'
}

export interface Member {
  since: string
  /** Who joined it: the person, the agent itself, the desk (desk channel), or an agent (the owner). */
  by: 'user' | 'self' | 'desk' | AgentId
  /** The name when it joined (a pane's is its tab's) (the label the history keeps if the pane is forgotten). */
  name: string
  /** Muted: still hears, no longer speaks. */
  muted?: { since: string; by: Who }
  /** The seq of the newest line whose reactions already rode to it (reactionRide); absent: none yet. */
  reactionsSeen?: number
  /**
   * When (ISO) the reactions waiting for this member go to it on their own, the channel staying quiet (`reactionNoticeDelay`):
   * armed by the first of them that asks for it, brought forward by a more urgent one, gone with the delivery that carries them.
   */
  reactionDue?: string
  /**
   * The seq of the newest line the member has READ: one delivered to its pane with its text (inside, or typed and submitted),
   * or read with `channels read`. A merged notice carries no text, so it moves nothing. Only grows; absent: none yet. It is what
   * the pane draws as a small avatar on that speech (see `readersOf`).
   */
  readUpTo?: number
  /**
   * The first seq of the member's open window (see `visibleTo`): the line after the last one when it joined. Absent: since the
   * seq 1, which is what every member written before this field had, so nobody loses anything. The windows it closed (it left,
   * it was removed) are not here but in `<home>/channels/<id>/audience.json` (the store's `audience`).
   */
  from?: number
  /**
   * Deafened by the person: still a member, hears nothing now (`hears`). Its open window is closed while this lasts; it does
   * not speak, react, vote, open or close a poll, nor command the channel (`deafened`). `results`: the close lines (seq) of
   * its own polls that closed meanwhile, delivered when it hears again.
   */
  deafened?: { since: string; by: Who; results?: number[] }
  /**
   * The gap a reserved conversation left in what it heard (it was out of it): `since` and `until` (ISO). It rides on the next
   * delivery it gets from the channel (`gap`), then goes. Absent: none owed.
   */
  gap?: { since: string; until: string }
  /**
   * Stretches of lines (seq spans) the person shared with it that were not delivered yet: it did not hear (deafened, out of a
   * reserved conversation) or did not run when she shared. Delivered (`shared_by`) when it hears and runs again, then gone. The
   * windows themselves are already in audience.json: this only says what it is still owed to be told. Absent: none.
   */
  shared?: Span[]
  /** Who shared what is in `shared`, when it was not the person alone. */
  sharedBy?: Who[]
  /**
   * What it is owed on return and could not get when it was due because its pane did not run (undeafened, the reserved
   * conversation ended) or it was out (the result of a poll of its own that closed while it was out of a reserved conversation).
   * `notice`: the return notice, riding the gap in `gap`; `results`: the close lines (seq) of its polls. Delivered when it hears
   * and runs (`spawned`, or the end of the reservation), then gone. Absent: none.
   */
  owed?: { notice?: 'undeafen' | 'unreserve'; results?: number[]; /** Who ended the reserved conversation, when not the person. */ by?: Who }
}

/** Where a member's read cursor stands (the page's `readers` and the `read` event's `reads` are lists of these). */
export interface ReaderCursor { id: AgentId; seq: number }

/**
 * The agents of the channel, in the order they joined: who gets its lines in a pane, reads by a cursor and is called by default.
 * The person is in `members` too and is left out here: she sees the channel on her screen.
 */
export const agentsOf = (ch: Pick<Channel, 'members'>): AgentId[] => Object.keys(ch.members).filter((id) => id !== USER)

/** The agents that read something, in the order they joined: one entry per agent, never per line. */
export const readersOf = (ch: Pick<Channel, 'members'>): ReaderCursor[] =>
  agentsOf(ch).flatMap((id) => { const seq = ch.members[id]!.readUpTo; return seq !== undefined && seq > 0 ? [{ id, seq }] : [] })

/** A role in a channel, the person's too (`roleIn`). */
export type ChannelRole = 'owner' | 'member'

/** What a line says of its speaker: `moderator` is the person who owns this tether, in every channel; anyone else, its role in the channel. */
export type SpeakerRole = ChannelRole | 'moderator' | 'system'

export type LineEventType = 'create' | 'join' | 'leave' | 'remove' | 'mute' | 'unmute' | 'close' | 'reopen' | 'rename' | 'owner-ended' | 'owner-changed' | 'poll-close' | 'edit' | 'delete' | 'pin' | 'unpin' | 'reserve' | 'unreserve' | 'share' | 'quiet' | 'unquiet' | 'round-close' | 'interrupt'
  /** A line of what an agent does in a conversation of two (pair-host.ts): the channel's record never writes it. */
  | 'activity'

/**
 * Who spoke: the user (src/daemon/users/identity.ts) as it was when it spoke, so the line still says who it was after it is gone,
 * with its role (`speakerRoleOf`). The tether's own line has no `type`.
 */
export interface LineFrom {
  type?: 'human' | 'soul' | 'agent'
  id: string
  name: string
  role: SpeakerRole
  /** The internal address of who spoke: the only one compared with a member, an author or the person. Never shown to an agent. */
  seat: AgentId | 'user' | 'tether'
}

/** One line of a channel's record (<home>/channels/<channelId>/NNNNNN.jsonl, 500 lines per file). */
export interface Line {
  /** 1, 2, 3… per channel; the envelope's `ref` is `<name>#<seq>`. */
  seq: number
  at: string
  /**
   * A `reaction` is a light signal on a message (`react`): it takes a seq and is never delivered itself (the author of the speech gets it by the ride or `reactionNoticeDelay`). A
   * `poll` opens a poll (`poll` says what), a `vote` is one called's vote on it (the latest one counts); the poll's close is a
   * `notice` with `event.type: 'poll-close'` and `result`. None of the three is a line of the conversation (isPollLine).
   */
  kind: 'message' | 'notice' | 'reaction' | 'poll' | 'vote'
  /** Who spoke. */
  from: LineFrom
  body: string
  /** Whom the line addresses: names of members and/or the moderator's name. */
  to?: string[]
  replyTo?: number
  /** Only on a notice: the gesture, so the pane draws it without reading the text. */
  event?: { type: LineEventType; who?: AgentId; by?: Who }
  /** Only on an `activity` notice of a conversation of two: the longer text (the row's title). The channel's record never writes it. */
  detail?: string
  /** Only on a reaction: the message it is on and the gesture (put or take away). `body` is ''. */
  react?: { seq: number; emoji: string; op: 'add' | 'remove' }
  /** Only on a poll: written by the tether from the verb's arguments, never from a body. `body` is ''. */
  poll?: PollSpec
  /** Only on a vote: the poll's seq and the option's number (1-based). `body` is ''. */
  vote?: PollVote
  /** Only on a poll's close notice (`event.type: 'poll-close'`): the result. */
  result?: PollResult
  /**
   * Only on the notice of an edit or a deletion of one's own speech (`event.type: 'edit' | 'delete'`): the speech it is
   * about and, for an edit, the whole new text. The record is never rewritten: a read folds these notices over the speeches
   * (`foldAmends`), so the speech comes back with the new body (`editedAt`) or with no body (`deletedAt`).
   */
  amend?: { seq: number; body?: string }
  /** Only on the notice of the pinning or unpinning of a speech (`event.type: 'pin' | 'unpin'`): the speech it is about. */
  pin?: { seq: number }
  /** Only on a speech read after its author edited it: when it was last edited (the fold of its `edit` notices). */
  editedAt?: string
  /** Only on a speech read after its author deleted it: when it was deleted. Its `body` is '' and its files are gone from the read. */
  deletedAt?: string
  /** Only on a message: its files, copied into the channel's folder (attachments.ts); `body` may then be ''. */
  files?: LineFile[]
  /**
   * Only on the person's message or poll said from a device (the pipe's client is `remote`), or on the system line of her
   * managing the channel from one (create, join, remove, mute, unmute, close, reopen, a poll's close): written by the
   * tether, never from a body.
   */
  afar?: true
  /** Said while a reserved conversation lasted: only the person and its `heard` hear it. Written by the tether, never from a body. */
  reserved?: true
  /**
   * Only in a broadcast: whom the owner's message or poll reached (the agent ids resolved once, when it was said, and the filter
   * it was said with), or, on the summary of an open round (`event.type: 'round-close'`), who got it. Written by the tether.
   */
  target?: LineTarget
  /** Only on an owner's message in a broadcast: a quick question (answer in one line). */
  quick?: true
  /** Only on an owner's message in a broadcast: the open mode (each target gets the others' replies in one summary when the round closes). Absent: closed. */
  mode?: 'open'
  /** Only on the summary of an open round (`event.type: 'round-close'`): the round's seq. */
  round?: { seq: number }
}

/** One file of a speech, as the line keeps it: the name shown, its absolute path in the channel's folder, its size and type. */
export interface LineFile { name: string; path: string; size: number; type: string }

// ---- polls --------------------------------------------------------------------------------------

/** `ok` (the default: 1 ok, 2 não ok) or a single choice among 2 to 6 options the author writes. */
export type PollType = 'ok' | 'choice'
/** The options of an `ok` poll, in order. */
export const OK_OPTIONS: readonly string[] = ['ok', 'não ok']
export const POLL_QUESTION_MAX = 2000
export const POLL_OPTIONS_MIN = 2
export const POLL_OPTIONS_MAX = 6
export const POLL_OPTION_MAX = 300
/** A vote's reason: optional, one line. */
export const POLL_REASON_MAX = 1000
export const POLL_TIMEOUT_MIN_MS = 60_000
export const POLL_TIMEOUT_MAX_MS = 24 * 3_600_000
export const POLL_TIMEOUT_DEFAULT_MS = 10 * 60_000
/** Open polls one channel may have at once (`limit`). */
export const POLLS_OPEN_PER_CHANNEL = 3
/** Open polls one author may have in one channel at once (`limit`). */
export const POLLS_OPEN_PER_AUTHOR = 1
/** Polls one member may open per hour in one channel (`slow-down`). */
export const POLL_OPENS_PER_HOUR = 5
/** Times one called may change its vote on one poll (`slow-down`); the first vote is not a change. */
export const POLL_VOTE_CHANGES = 5
/** Closed polls whose result line the index points at. */
export const POLLS_CLOSED_KEPT = 50

export interface PollPerson { id: Who; name: string }

/** What a poll line carries. */
export interface PollSpec {
  type: PollType
  question: string
  options: string[]
  /** Who is called to vote: the agent members but the author by default; the person only when named. */
  to: PollPerson[]
  /** The deadline, an absolute time (ISO): a restart never resets it. */
  closesAt: string
}

export interface PollVote { poll: number; option: number; reason?: string }

/** Why a poll closed: every one still called voted, the deadline passed, its author (or the person) closed it, the channel closed. */
export type PollClosedBy = 'all-voted' | 'timeout' | 'author' | 'channel-closed'
/**
 * Why one called has no vote: it did not answer, its process does not run, its desk sleeps, the person has its pane (the
 * request waited in the queue), it is no longer in the channel, or the person put it out of the conversation (deafened).
 */
export type PollMissingWhy = 'no-answer' | 'stopped' | 'asleep' | 'with-user' | 'left' | 'deafened' | 'reserved'

export interface PollTally { option: number; text: string; voters: Array<PollPerson & { reason?: string }> }

export interface PollResult {
  poll: number
  by: PollClosedBy
  /** Who closed it, when `by` is 'author' (the author or the person). */
  closer?: PollPerson
  /** The deadline passed while the tether was down: it closed as soon as the tether came back. */
  away?: true
  tally: PollTally[]
  missing: Array<PollPerson & { why: PollMissingWhy }>
}

/** An open poll as the index keeps it. */
export interface OpenPoll extends PollSpec {
  seq: number
  author: PollPerson
  /** The current vote of each one who voted (the latest counts). */
  votes: Record<Who, { option: number; reason?: string; at: string; name: string }>
  /** How many times each one changed its vote. */
  changes?: Record<Who, number>
  /**
   * Each agent called that was handed the request, and the core's receipt of it: asked once, ever (a restart or its process
   * coming back never asks again), and what still waits in the queue is cancelled when the poll closes.
   */
  asked?: Record<Who, string>
  /** The poll was opened from a device: its request to each agent carries the mark. */
  afar?: true
}

/** Options as the request carries them: `1 ok | 2 não ok`. */
export function numberedOptions(options: readonly string[], sep = ' | '): string {
  return options.map((o, i) => `${i + 1} ${o}`).join(sep)
}

/** Whether `who` is still owed the request of `p`: called, an agent, no vote, never handed it. */
export function owesRequest(ch: Channel, p: OpenPoll, who: Who): boolean {
  return who !== USER && isCalled(ch, p, who) && !Object.hasOwn(p.votes, who) && !Object.hasOwn(p.asked ?? {}, who)
}

/** A line of a poll (open, vote, close): never a line of the conversation; only the request and the result are delivered. */
export function isPollLine(l: Line): boolean {
  return l.kind === 'poll' || l.kind === 'vote' || (l.kind === 'notice' && l.event?.type === 'poll-close')
}

/** The open polls of a channel, oldest first. */
export function openPolls(ch: Channel): OpenPoll[] {
  return Object.values(ch.polls ?? {}).sort((a, b) => a.seq - b.seq)
}

/** One line of text: every run of whitespace (a line break included) one space, trimmed. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * A deadline as written: minutes as a number, or a text with a unit (`90s`, `10m`, `10min`, `1h`, `2h30m`; a bare number is
 * minutes). The time in ms, or undefined when unreadable or out of 1 min..24 h.
 */
export function parsePollTimeout(value: unknown): number | undefined {
  let ms: number | undefined
  if (typeof value === 'number') ms = value * 60_000
  else if (typeof value === 'string') {
    const t = value.trim().toLowerCase().replace(/\s+/g, '')
    if (/^\d+(?:\.\d+)?$/.test(t)) ms = Number(t) * 60_000
    else {
      const m = /^(?:(\d+)h)?(?:(\d+)(?:m|min))?(?:(\d+)s)?$/.exec(t)
      if (m && t !== '') ms = (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000
    }
  }
  if (ms === undefined || !Number.isFinite(ms) || ms < POLL_TIMEOUT_MIN_MS || ms > POLL_TIMEOUT_MAX_MS) return undefined
  return Math.round(ms)
}

/** Lower case, no accents, one line: how an option is compared with what a voter wrote. */
const foldText = (s: string): string => oneLine(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/**
 * The options of a new poll: none given is the `ok` poll; given, 2 to 6 distinct ones of up to 300 characters (one line each).
 * The refusal otherwise: `bad-request` (count, empty, repeated) or `too-long`.
 */
export function pollOptions(options?: readonly string[]): { type: PollType; options: string[] } | 'bad-request' | 'too-long' {
  if (options === undefined || options.length === 0) return { type: 'ok', options: [...OK_OPTIONS] }
  const clean = options.map((o) => (typeof o === 'string' ? oneLine(o) : ''))
  if (clean.length < POLL_OPTIONS_MIN || clean.length > POLL_OPTIONS_MAX || clean.some((o) => o === '')) return 'bad-request'
  if (clean.some((o) => o.length > POLL_OPTION_MAX)) return 'too-long'
  if (new Set(clean.map(foldText)).size !== clean.length) return 'bad-request'
  return { type: 'choice', options: clean }
}

/** The option a voter means (1-based): its number, or its text (any case, accents or not). Undefined: `bad-option`. */
export function parseVoteOption(options: readonly string[], vote: unknown): number | undefined {
  if (typeof vote === 'number') return Number.isInteger(vote) && vote >= 1 && vote <= options.length ? vote : undefined
  if (typeof vote !== 'string') return undefined
  const t = vote.trim()
  if (/^\d+$/.test(t)) return parseVoteOption(options, Number(t))
  const i = options.findIndex((o) => foldText(o) === foldText(t))
  return i >= 0 ? i + 1 : undefined
}

/**
 * Whether `p` calls `who`: named in `to`, and still in the channel hearing it (the person, unless removed). The author is never
 * called; a deafened member is not called while it lasts (it does not hold `allVoted`), and is called again when it hears.
 */
export function isCalled(ch: Channel, p: OpenPoll, who: Who): boolean {
  // An agent author is never called; the person who opens a poll may include herself ("incluir você") and then votes by the card.
  if ((who === p.author.id && who !== USER) || !p.to.some((t) => t.id === who)) return false
  // A broadcast has no members to hear it: the poll's own `to` (its target, resolved when it opened) is who is called.
  return who === USER ? !isRemoved(ch, USER) : isBroadcast(ch) || hears(ch, who)
}

/** Those `p` still calls: who left the channel, or is deafened, does not count. */
export function stillCalled(ch: Channel, p: OpenPoll): PollPerson[] {
  return p.to.filter((t) => isCalled(ch, p, t.id))
}

/** Every one still called voted (a poll whose called all left counts as voted too). */
export function allVoted(ch: Channel, p: OpenPoll): boolean {
  return stillCalled(ch, p).every((t) => Object.hasOwn(p.votes, t.id))
}

/** The open polls of the channel that call `who` and do not have its vote yet. */
export function owedPolls(ch: Channel, who: Who): OpenPoll[] {
  return openPolls(ch).filter((p) => isCalled(ch, p, who) && !Object.hasOwn(p.votes, who))
}

/**
 * Why `who` may not open a poll in the channel now, or undefined when it may. Who opens one may speak (`sayRefusal`). Who owes a vote in the channel votes first. `opensLastHour`: how many `who` opened there in the
 * last hour.
 */
export function pollOpenRefusal(who: Who, ch: Channel, opensLastHour: number): 'closed' | 'not-member' | 'removed' | 'deafened' | 'reserved' | 'muted' | 'quiet' | 'vote-first' | 'limit' | 'slow-down' | undefined {
  const say = sayRefusal(who, ch)
  if (say) return say
  if (owedPolls(ch, who).length) return 'vote-first'
  const open = openPolls(ch)
  if (open.length >= POLLS_OPEN_PER_CHANNEL || open.filter((p) => p.author.id === who).length >= POLLS_OPEN_PER_AUTHOR) return 'limit'
  if (opensLastHour >= POLL_OPENS_PER_HOUR) return 'slow-down'
  return undefined
}

/** Whether `who` may close a poll before its time: its `author` (whoever `who` it acts with the power of), or the person in a channel of hers. */
export function mayClosePoll(who: Who, ch: Channel, p: OpenPoll, author: Who = who): boolean {
  return p.author.id === author || (who === USER && isOwner(who, ch))
}

/** The votes of `p` per option, in the options' order; each voter with its reason. */
export function pollTally(p: Pick<OpenPoll, 'options' | 'votes'>): PollTally[] {
  const out: PollTally[] = p.options.map((text, i) => ({ option: i + 1, text, voters: [] }))
  for (const [id, v] of Object.entries(p.votes)) {
    const cell = out[v.option - 1]
    if (cell) cell.voters.push({ id, name: v.name, ...(v.reason ? { reason: v.reason } : {}) })
  }
  return out
}

/** `ok 3 · não ok 1`: every option and its count, zeros too. */
export function tallyText(tally: readonly PollTally[]): string {
  return tally.map((t) => `${t.text} ${t.voters.length}`).join(' · ')
}

/** `ok 3: nic, Guga · não ok 1: bancada ("a ata…")`: the options with votes, each with its voters and their reasons. */
export function votersText(tally: readonly PollTally[]): string {
  return tally.filter((t) => t.voters.length).map((t) => `${t.text} ${t.voters.length}: ${t.voters.map((v) => `${v.name}${v.reason ? ` (${JSON.stringify(v.reason)})` : ''}`).join(', ')}`).join(' · ')
}

export const MISSING_TEXT: Record<PollMissingWhy, string> = {
  'no-answer': 'não respondeu', stopped: 'parado', asleep: 'mesa hibernando', 'with-user': 'com a pessoa', left: 'saiu do canal', deafened: 'fora da conversa', reserved: 'fora da conversa reservada',
}

/** `sem resposta 2: bancada (parado), nic (não respondeu)`, '' when nobody is missing. */
export function missingText(missing: PollResult['missing']): string {
  return missing.length ? `sem resposta ${missing.length}: ${missing.map((m) => `${m.name} (${MISSING_TEXT[m.why]})`).join(', ')}` : ''
}

/** Why it closed, in the words of the record: `todos votaram`, `o prazo venceu`, `encerrada por Guga`, `o canal foi encerrado`. */
export function closedByText(r: Pick<PollResult, 'by' | 'closer' | 'away'>): string {
  switch (r.by) {
    case 'all-voted': return 'todos votaram'
    case 'timeout': return r.away ? 'o prazo venceu enquanto o tether estava fora' : 'o prazo venceu'
    case 'author': return `encerrada por ${r.closer?.name ?? 'o autor'}`
    case 'channel-closed': return 'o canal foi encerrado'
  }
}

/**
 * The result of `p` closing now. `whyOf` says why one called has no vote (the caller knows who runs); who left the channel is
 * `left`, and who is deafened `deafened`, without asking.
 */
export function pollResult(ch: Channel, p: OpenPoll, how: Pick<PollResult, 'by' | 'closer' | 'away'>, whyOf: (id: Who) => PollMissingWhy): PollResult {
  const missing = p.to.filter((t) => t.id !== p.author.id && !Object.hasOwn(p.votes, t.id))
    .map((t) => ({ id: t.id, name: t.name, why: isCalled(ch, p, t.id) ? whyOf(t.id) : outOf(ch, t.id) ?? 'left' as const }))
  return { poll: p.seq, by: how.by, ...(how.closer ? { closer: how.closer } : {}), ...(how.away ? { away: true as const } : {}), tally: pollTally(p), missing }
}

/** The close notice's body: `Enquete obra#57 fechou: todos votaram.` and the voters line, and who has no vote. */
export function pollResultText(room: string, r: PollResult): string {
  const rest = [votersText(r.tally) || 'nenhum voto', missingText(r.missing)].filter(Boolean).join(' · ')
  return `Enquete ${room}#${r.poll} fechou: ${closedByText(r)}.\n${rest}`
}

/** The nearest deadline among the open polls of every channel (ms since the epoch), undefined when none is open. */
export function nextPollDeadline(channels: Iterable<Channel>): number | undefined {
  let at: number | undefined
  for (const ch of channels) for (const p of Object.values(ch.polls ?? {})) {
    const t = Date.parse(p.closesAt)
    if (Number.isFinite(t) && (at === undefined || t < at)) at = t
  }
  return at
}

// ---- editing and deleting one's own speech ------------------------------------------------------

/**
 * An edit or a deletion is a notice appended to the record (never a rewrite), and it can only target a speech among the last
 * AMEND_WINDOW lines of the channel (`too-old` otherwise): so, like a reaction, it always sits within that many lines after the
 * speech, and a read that holds the speech finds it by reading that much past its end.
 */
export const AMEND_WINDOW = 500

/** What an edit or a deletion notice says about a speech, or undefined when the line is not one. */
export function amendOf(l: Line): { seq: number; type: 'edit' | 'delete'; body?: string } | undefined {
  if (l.kind !== 'notice' || !l.amend || (l.event?.type !== 'edit' && l.event?.type !== 'delete')) return undefined
  return { seq: l.amend.seq, type: l.event.type, ...(l.amend.body !== undefined ? { body: l.amend.body } : {}) }
}

/** Whether anyone but `author` spoke after `seq` (a message or a poll that is not the tether's own line). */
export function spokeAfter(lines: readonly Line[], seq: number, author: Who = USER): boolean {
  return lines.some((l) => l.seq > seq && (l.kind === 'message' || l.kind === 'poll') && l.from.seat !== author && l.from.role !== 'system')
}

/**
 * Why `author` may not edit (`edit`) or delete the speech `target`, or undefined when it may: only its own speech, whoever `who` it
 * acts with the power of. A member also has to hear the channel and, to edit, to be able to speak in it. `after`: the lines that follow.
 */
export function amendRefusal(op: 'edit' | 'delete', who: Who, ch: Channel, target: Line, after: readonly Line[], author: Who = who): 'closed' | 'not-own' | 'deleted' | 'answered' | ReturnType<typeof sayRefusal> {
  if (ch.closed) return 'closed'
  if (target.from.seat !== author || target.kind !== 'message') return 'not-own'
  if (who === USER) {
    // An act of her own; a being with her power is not bound by what was taken from her.
    const barred = author === USER ? personBarred(ch) : undefined
    if (barred === 'removed' || (barred === 'muted' && op === 'edit')) return barred
  } else {
    const refusal = op === 'edit' ? sayRefusal(who, ch) : isMember(ch, who) ? outOf(ch, who) : 'not-member'
    if (refusal) return refusal
  }
  if (target.deletedAt !== undefined) return 'deleted'
  if (op === 'edit' && spokeAfter(after, target.seq, author)) return 'answered'
  return undefined
}

/**
 * The speeches among `lines` with the edits and deletions of `lines` and `after` (the lines that follow, ascending) folded in: an
 * edit gives the speech its new `body` and `editedAt`; a deletion takes the body and the files and puts `deletedAt`; whatever comes
 * after a deletion is ignored. A notice touches only a message of who made it. A line nothing touched is the same object.
 */
export function foldAmends(lines: readonly Line[], after: readonly Line[] = []): Line[] {
  const mine = new Map<number, number>()
  lines.forEach((l, i) => { if (l.kind === 'message') mine.set(l.seq, i) })
  if (mine.size === 0) return lines as Line[]
  let out: Line[] | undefined
  for (const group of [lines, after]) {
    for (const n of group) {
      const m = amendOf(n)
      const i = m ? mine.get(m.seq) : undefined
      if (!m || i === undefined) continue
      const cur = (out ?? lines)[i]!
      if (cur.deletedAt !== undefined || n.seq <= cur.seq || cur.from.seat !== (n.event?.by ?? USER)) continue
      // A line already folded (a pane folds what it holds again at every notice): what it has is as new as this notice, or newer.
      if (m.type === 'edit' && cur.editedAt !== undefined && (cur.editedAt > n.at || (cur.editedAt === n.at && cur.body === m.body))) continue
      out ??= lines.slice()
      if (m.type === 'delete') {
        const { files: _files, ...rest } = cur
        out[i] = { ...rest, body: '', deletedAt: n.at }
      } else if (m.body !== undefined) out[i] = { ...cur, body: m.body, editedAt: n.at }
    }
  }
  return out ?? (lines as Line[])
}

// ---- pinning speeches ---------------------------------------------------------------------------

/** Speeches the person may keep pinned at once in one channel (`too-many-pins` beyond). */
export const PINS_MAX = 10

/** What a pin or unpin notice says, or undefined when the line is not one. */
export function pinOf(l: Line): { seq: number; type: 'pin' | 'unpin' } | undefined {
  if (l.kind !== 'notice' || !l.pin || (l.event?.type !== 'pin' && l.event?.type !== 'unpin')) return undefined
  return { seq: l.pin.seq, type: l.event.type }
}

/** A pinned speech as the strip draws it: its seq, who said it and its first line (the speech as the reads fold it). */
export interface PinView { seq: number; author: string; /** Who spoke (an agent's slot id, or the person's): the avatar's colour comes from it. */ authorId: string; text: string; /** When the speech was said (ISO), for the box's day sections. */ at: string }

const PIN_TEXT_MAX = 120

/** The strip's row of a speech: its first line (or its first file's name), cut short. */
export function pinViewOf(l: Line): PinView {
  const first = (l.body.split(/\r?\n/).find((s) => s.trim() !== '') ?? (l.files?.length ? l.files[0]!.name : '')).trim()
  return { seq: l.seq, author: l.from.name, authorId: l.from.seat, text: first.length > PIN_TEXT_MAX ? `${first.slice(0, PIN_TEXT_MAX - 1)}…` : first, at: l.at }
}

/**
 * The pinned set with the pin and unpin notices of `lines` (ascending) folded over it, in the order they were pinned. The record is
 * never rewritten: the channel keeps the set (`Channel.pins`, bounded by PINS_MAX) so a read does not scan back to a notice; this is
 * the one rule that builds it, from nothing (the whole record) or from a set and the lines that came after it.
 */
export function foldPins(pins: readonly number[], lines: readonly Line[]): number[] {
  let out = pins as number[]
  for (const l of lines) {
    const p = pinOf(l)
    if (!p) continue
    const has = out.includes(p.seq)
    if (p.type === 'pin' && !has) out = [...out, p.seq]
    else if (p.type === 'unpin' && has) out = out.filter((s) => s !== p.seq)
  }
  return out
}

/**
 * Why `author` may not pin (`pin`) or unpin the speech `target` (as the reads fold it), or undefined when it may. In a channel of
 * hers the person pins and unpins any speech, the agents' too; anyone else that hears the channel, she in a channel of another too,
 * only pins its own, whoever `who` it acts with the power of. Not a notice, a poll, a reaction, nor one deleted.
 */
export function pinRefusal(op: 'pin' | 'unpin', who: Who, ch: Channel, target: Line, author: Who = who): 'closed' | 'not-owner' | 'removed' | 'not-a-message' | 'deleted' | 'already-pinned' | 'not-pinned' | 'too-many-pins' | 'deafened' | 'reserved' | undefined {
  if (author === USER && isRemoved(ch, USER)) return 'removed'
  if (who !== USER || !isOwner(who, ch)) {
    if (op === 'unpin' || target.from.seat !== author || (who !== USER && !isMember(ch, who))) return 'not-owner'
    const out = outOf(ch, who)
    if (out) return out
  }
  if (ch.closed) return 'closed'
  const pins = ch.pins ?? []
  if (op === 'unpin') return pins.includes(target.seq) ? undefined : 'not-pinned'
  if (target.kind !== 'message') return 'not-a-message'
  if (target.deletedAt !== undefined) return 'deleted'
  if (pins.includes(target.seq)) return 'already-pinned'
  return pins.length >= PINS_MAX ? 'too-many-pins' : undefined
}

// ---- reactions ----------------------------------------------------------------------------------

/** A reaction reaches only a message among the last this-many lines of the channel; older ones answer `too-old`. */
export const REACTION_WINDOW = 500
/** Different emojis one member may have on one message. */
export const REACTIONS_PER_MEMBER = 3
/** Different emojis one message may carry (the 13th answers `limit`). */
export const REACTIONS_PER_LINE = 12
/** Reactions (puts and takes) one member may give per minute in one channel (`slow-down`). */
export const REACTIONS_PER_MINUTE = 10

/** The five agreed meanings: the name the agent writes, the emoji it stands for. */
export const REACTION_SENSES: ReadonlyArray<{ name: string; emoji: string }> = [
  { name: 'seen', emoji: '👀' },
  { name: 'agree', emoji: '👍' },
  { name: 'done', emoji: '✅' },
  { name: 'disagree', emoji: '❌' },
  { name: 'question', emoji: '❓' },
]

export interface Reaction {
  emoji: string
  /** The agreed meaning's name, when the emoji is one of the five. */
  name?: string
}

/** How long a quiet channel waits before the reactions go to the author of the speech: what asks for an answer goes sooner. */
export const REACTION_URGENT_MS = 2 * 60_000
export const REACTION_CALM_MS = 10 * 60_000

/** The wait a reaction of this meaning asks for; undefined for `seen` and free emojis, which never go on their own. */
export function reactionNoticeDelay(name: string | undefined): number | undefined {
  if (name === 'disagree' || name === 'question') return REACTION_URGENT_MS
  return name === 'agree' || name === 'done' ? REACTION_CALM_MS : undefined
}

/** The nearest `Member.reactionDue` of every channel (ms since the epoch), the `parked` members left out; undefined when nothing waits. */
export function nextReactionDue(channels: readonly Channel[], parked: (ch: Channel, agent: AgentId) => boolean): number | undefined {
  let next: number | undefined
  for (const ch of channels) {
    for (const agent of agentsOf(ch)) {
      const m = ch.members[agent]!
      if (m.reactionDue === undefined || parked(ch, agent)) continue
      const at = Date.parse(m.reactionDue)
      if (next === undefined || at < next) next = at
    }
  }
  return next
}

/** Two spellings of one emoji (with or without the emoji-presentation selector) are the same reaction. */
export function reactionKey(emoji: string): string {
  return emoji.replace(/️/g, '')
}

const MOD = '(?:\\uFE0F|[\\u{1F3FB}-\\u{1F3FF}]|[\\u{E0020}-\\u{E007F}])*'
const EMOJI_RE = new RegExp(`^(?:[#*0-9]\\uFE0F?\\u20E3|\\p{Regional_Indicator}{2}|\\p{Extended_Pictographic}${MOD}(?:\\u200D\\p{Extended_Pictographic}${MOD})*)$`, 'u')

/**
 * What an agent wrote as a reaction: the name of one of the five (any case) or ONE emoji (a grapheme: skin tone, flag, family
 * and keycap count as one). Anything else, text included, is undefined (`bad-reaction`).
 */
export function parseReaction(text: unknown): Reaction | undefined {
  if (typeof text !== 'string') return undefined
  const t = text.trim()
  if (t === '' || t.length > 40) return undefined
  const named = REACTION_SENSES.find((s) => s.name === t.toLowerCase())
  if (named) return { emoji: named.emoji, name: named.name }
  const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)]
  if (parts.length !== 1 || !EMOJI_RE.test(t)) return undefined
  const sense = REACTION_SENSES.find((s) => reactionKey(s.emoji) === reactionKey(t))
  return sense ? { emoji: sense.emoji, name: sense.name } : { emoji: t }
}

/** Why `who` may not react in the channel, or undefined when it may. The person reacts in every open channel; a deafened member never; a muted member only with the five. */
export function reactRefusal(who: Who, ch: Channel, reaction?: Reaction): 'closed' | 'not-member' | 'removed' | 'deafened' | 'reserved' | 'muted' | undefined {
  if (ch.closed) return 'closed'
  if (who === USER) {
    if (isRemoved(ch, USER)) return 'removed'
  } else {
    if (!isMember(ch, who)) return 'not-member'
    const out = outOf(ch, who)
    if (out) return out
  }
  if (reaction && reaction.name === undefined && isMuted(ch, who)) return 'muted'
  return undefined
}

/** One emoji on one message and who gave it, in the order they came. */
export interface ReactionTally {
  emoji: string
  name?: string
  by: Array<{ id: Who; name: string }>
}

/**
 * The reactions per message: the reaction lines of `lines` (ascending) summed in order. A repeated `add` and a `remove`
 * without `add` change nothing; one reaction per member per emoji. Lines of other kinds are ignored.
 */
export function sumReactions(lines: readonly Line[]): Map<number, ReactionTally[]> {
  const work = new Map<number, Map<string, { emoji: string; by: Map<Who, string> }>>()
  for (const l of lines) {
    if (l.kind !== 'reaction' || !l.react) continue
    const key = reactionKey(l.react.emoji)
    let per = work.get(l.react.seq)
    if (!per) work.set(l.react.seq, (per = new Map()))
    let cell = per.get(key)
    if (l.react.op === 'add') {
      if (!cell) per.set(key, (cell = { emoji: l.react.emoji, by: new Map() }))
      if (!cell.by.has(l.from.seat as Who)) cell.by.set(l.from.seat as Who, l.from.name)
    } else if (cell) {
      cell.by.delete(l.from.seat as Who)
      if (cell.by.size === 0) per.delete(key)
    }
    if (per.size === 0) work.delete(l.react.seq)
  }
  const out = new Map<number, ReactionTally[]>()
  for (const [seq, per] of work) {
    out.set(seq, [...per.values()].map((c) => {
      const sense = REACTION_SENSES.find((s) => reactionKey(s.emoji) === reactionKey(c.emoji))
      return { emoji: c.emoji, ...(sense ? { name: sense.name } : {}), by: [...c.by].map(([id, name]) => ({ id, name })) }
    }))
  }
  return out
}

/** Entries (one emoji on one message) a ride carries at most; the rest is counted (`+N, veja channels_read`). */
export const RIDE_ENTRIES = 5
/** Characters a ride carries at most (~60 tokens): an entry that would pass it is counted with the rest. */
export const RIDE_CHARS = 200

export interface ReactionRide {
  /** `38 ❓ soul · bancada, 👍 Guga; 36 ✅ Guga` (newest message first; several names joined by ` + `), undefined when nothing new. */
  text?: string
  /** The newest seq looked at: the member's cursor once the ride is delivered. */
  last: number
}

/** The reaction lines after `after`, by anyone but `agent`, on a message of `agent` that is among `lines`. */
function freshReactions(lines: readonly Line[], agent: AgentId, after: number): Line[] {
  const mine = new Set<number>()
  for (const l of lines) if (l.kind === 'message' && l.from.seat === agent) mine.add(l.seq)
  return lines.filter((l) => l.seq > after && l.kind === 'reaction' && l.react && l.from.seat !== agent && mine.has(l.react.seq))
}

/** Whether what would ride to `agent` still holds a reaction that goes on its own (`reactionNoticeDelay`). */
export function reactionWaits(lines: readonly Line[], agent: AgentId, after: number): boolean {
  return [...sumReactions(freshReactions(lines, agent, after)).values()].some((t) => t.some((r) => reactionNoticeDelay(r.name) !== undefined))
}

/**
 * The reactions that ride on the next delivery to `agent`: those given after the cursor `after`, by anyone but `agent`, on a
 * message of `agent` that is among `lines` (ascending, the channel's tail up to the line delivered). A reaction put and taken
 * after the cursor is not there; a take away of one already ridden says nothing. Pure.
 */
export function reactionRide(lines: readonly Line[], agent: AgentId, after: number): ReactionRide {
  const last = lines.length ? Math.max(after, lines[lines.length - 1]!.seq) : after
  const fresh = freshReactions(lines, agent, after)
  if (fresh.length === 0) return { last }
  const sums = [...sumReactions(fresh)].sort((a, b) => b[0] - a[0])
  const total = sums.reduce((n, [, t]) => n + t.length, 0)
  if (total === 0) return { last }
  const groups: string[] = []
  let used = 0
  let size = 0
  for (const [seq, tallies] of sums) {
    const parts: string[] = []
    for (const t of tallies) {
      if (used >= RIDE_ENTRIES) break
      const part = `${t.emoji} ${t.by.map((b) => b.name).join(' + ')}`
      const extra = parts.length ? part.length + 2 : `${seq} `.length + part.length + (groups.length ? 2 : 0)
      if (size + extra > RIDE_CHARS) break
      parts.push(part)
      size += extra
      used++
    }
    if (parts.length) groups.push(`${seq} ${parts.join(', ')}`)
    if (used >= RIDE_ENTRIES || parts.length < tallies.length) break
  }
  const rest = total - used
  const text = groups.join('; ') + (rest > 0 ? `${groups.length ? '; ' : ''}+${rest}, veja channels_read` : '')
  return { text, last }
}

/** `limit` when `who` putting `reaction` on a message that carries `tallies` would pass a cap, else undefined. */
export function reactionLimit(tallies: readonly ReactionTally[], who: Who, reaction: Reaction): 'limit' | undefined {
  const key = reactionKey(reaction.emoji)
  const mine = tallies.filter((t) => t.by.some((b) => b.id === who)).length
  if (mine >= REACTIONS_PER_MEMBER) return 'limit'
  if (tallies.length >= REACTIONS_PER_LINE && !tallies.some((t) => reactionKey(t.emoji) === key)) return 'limit'
  return undefined
}

/** The two reactions that ask something of the person when an agent puts them on her speech: ❓ (doubt) and ❌ (disagree). */
export const ASK_EMOJIS: readonly string[] = ['❓', '❌']

/** One reaction that asks the person: `seq` is the reaction's own number (what "seen" is compared with), `on` the speech of hers it is on. */
export interface Ask { seq: number; on: number; emoji: string; by: string }

/**
 * The reactions that ask the person, from `lines` (ascending, the channel's tail): a ❓ or ❌ an AGENT put on a speech of the
 * PERSON and nobody took back. Every other reaction, on any speech, asks nothing. Pure.
 */
export function personAsks(lines: readonly Line[]): Ask[] {
  const hers = new Set<number>()
  const live = new Map<string, Ask>()
  for (const l of lines) {
    if (l.kind === 'message' && l.from.seat === USER) hers.add(l.seq)
    if (l.kind !== 'reaction' || !l.react || l.from.seat === USER || !hers.has(l.react.seq)) continue
    const key = reactionKey(l.react.emoji)
    if (!ASK_EMOJIS.includes(key)) continue
    const id = `${l.react.seq}|${key}|${l.from.seat}`
    if (l.react.op === 'add') { if (!live.has(id)) live.set(id, { seq: l.seq, on: l.react.seq, emoji: key, by: l.from.name }) }
    else live.delete(id)
  }
  return [...live.values()].sort((a, b) => a.seq - b.seq)
}

/** Whether `id` is an agent of the channel (`agentsOf`): the person is in `members` too, and what binds a member binds her only where a rule says so. */
export function isMember(ch: Channel, id: Who): boolean {
  return id !== USER && Object.hasOwn(ch.members, id)
}

export function isMuted(ch: Pick<Channel, 'members'>, id: Who): boolean {
  return Object.hasOwn(ch.members, id) && ch.members[id]!.muted !== undefined
}

/** What the owner of the channel took from the person: her voice, or her place in it. Undefined: neither (she may never have entered). */
export function personBarred(ch: Pick<Channel, 'members' | 'removed'>): 'removed' | 'muted' | undefined {
  if (isRemoved(ch, USER)) return 'removed'
  return isMuted(ch, USER) ? 'muted' : undefined
}

/** A member the person put out of the conversation (`Member.deafened`): it hears nothing, says nothing, commands nothing. */
export function isDeafened(ch: Pick<Channel, 'members'>, id: Who): boolean {
  return id !== USER && Object.hasOwn(ch.members, id) && ch.members[id]!.deafened !== undefined
}

/** A member left out of the reserved conversation that lasts (`Channel.reserved`), and not deafened on its own. */
export function isOutOfReserve(ch: Pick<Channel, 'members' | 'reserved'>, id: Who): boolean {
  return ch.reserved !== undefined && id !== USER && Object.hasOwn(ch.members, id) && ch.members[id]!.deafened === undefined && !ch.reserved.heard.includes(id)
}

/**
 * Why a member does not hear now, as a refusal: deafened by the person, or left out of the reserved conversation. Either way it
 * speaks, reacts, votes and commands nothing. Undefined: it hears (or it is not a member).
 */
export function outOf(ch: Pick<Channel, 'members' | 'reserved'>, id: Who): 'deafened' | 'reserved' | undefined {
  if (isDeafened(ch, id)) return 'deafened'
  return isOutOfReserve(ch, id) ? 'reserved' : undefined
}

export function isDeskChannel(ch: Channel): boolean {
  return ch.desk !== undefined
}

/** A broadcast (`!`, P8b): one owner, no fixed members, a target per message. */
export function isBroadcast(ch: Pick<Channel, 'kind'>): boolean {
  return ch.kind === 'broadcast'
}

export function deskChannelId(deskId: string): ChannelId {
  return DESK_CHANNEL_PREFIX + deskId
}

export function isRemoved(ch: Pick<Channel, 'removed'>, id: Who): boolean {
  return (ch.removed ?? []).includes(id)
}

/**
 * Who commands the channel now. The agent owner until it gives the channel up (`ownerEnded`), and only while a member;
 * otherwise, and when the person created it, the person.
 */
export function ownerOf(ch: Channel): ChannelOwner {
  const o = ch.owner
  if (o.kind === 'agent' && !ch.ownerEnded && isMember(ch, o.id)) return o
  return { kind: 'user' }
}

/** The agent that owns the channel now, or undefined when the person does. */
export function agentOwnerOf(ch: Channel): AgentId | undefined {
  const o = ownerOf(ch)
  return o.kind === 'agent' ? o.id : undefined
}

/**
 * Whether the channel is `who`'s now (the role, and who gives it; who commands it is `moderateRefusal`): its agent owner (`ownerOf`), or the person where no agent owns it. A desk channel is hers
 * too, beside the owner of its desk: it is never given by hand, so she would have no way to take it.
 */
export function isOwner(who: Who, ch: Channel): boolean {
  const agent = agentOwnerOf(ch)
  return who === USER ? agent === undefined || isDeskChannel(ch) : agent === who
}

/** Whether `id` leaving, being removed or being forgotten gives the channel up: it is the agent owner now. The caller then writes `ownerEnded`. */
export function endsOwnership(ch: Channel, id: AgentId): boolean {
  return agentOwnerOf(ch) === id
}

/** Who may join another agent, remove, mute, unmute, quiet, rename, close and reopen (`moderateRefusal`). Says nothing about open or closed. */
export function mayModerate(who: Who, ch: Channel, deskOwner?: AgentId): boolean {
  return moderateRefusal(who, ch, deskOwner) === undefined
}

/** Why `agent` is not muted, unmuted or removed, by whoever asks: it is the person, in a channel she owns (a desk channel too). */
export const personRefusal = (agent: Who, ch: Channel): 'person' | undefined => (agent === USER && isOwner(USER, ch) ? 'person' : undefined)

/** Why `who`, that commands the channel, may not mute or remove `agent`: it is the person, and only the agent that owns the channel does that to her. */
export const silenceRefusal = (who: Who, agent: Who, ch: Channel): 'person' | undefined =>
  personRefusal(agent, ch) ?? (agent === USER && agentOwnerOf(ch) !== who ? 'person' : undefined)

/**
 * Why `who` may not command the channel, or undefined when it may: the person, in every channel; the channel's owner; and
 * `deskOwner`, the live owner of the channel's desk (`Channel.desk`), a member or not. It counts only on a desk channel; absent:
 * the desk has none, or who asks does not know. An agent that does not hear now commands again when it hears.
 */
export function moderateRefusal(who: Who, ch: Channel, deskOwner?: AgentId): 'not-owner' | 'deafened' | 'reserved' | undefined {
  if (who === USER) return undefined
  return isOwner(who, ch) || (isDeskChannel(ch) && deskOwner === who) ? outOf(ch, who) : 'not-owner'
}

/** Why `who` may not decide who hears a channel (reserve, deafen, share): only the person does (v1), in every channel. */
export function audienceRefusal(who: Who): 'not-moderator' | undefined {
  return who === USER ? undefined : 'not-moderator'
}

/**
 * Why `who` may not start a reserved conversation with `heard`, or undefined when it may: only the person, on an open channel
 * not already reserved, with agents of the channel only (none is fine: she alone). She is always in it and is never named.
 */
export function reserveRefusal(who: Who, ch: Channel, heard: readonly AgentId[]): ReturnType<typeof audienceRefusal> | 'closed' | 'already-reserved' | 'person' | 'not-member' {
  const may = audienceRefusal(who)
  if (may) return may
  if (ch.closed) return 'closed'
  if (ch.reserved) return 'already-reserved'
  if (heard.includes(USER)) return 'person'
  return heard.every((a) => isMember(ch, a)) ? undefined : 'not-member'
}

/**
 * Why `who` may not deafen or bring back `agent`, or undefined when it may: only the person (v1), on a member of an open
 * channel. Never an agent, the owner and the deafened one included; and never herself (`person`).
 */
export function deafenRefusal(who: Who, ch: Channel, agent: AgentId): ReturnType<typeof audienceRefusal> | 'closed' | 'person' | 'not-member' {
  const may = audienceRefusal(who)
  if (may) return may
  if (ch.closed) return 'closed'
  if (agent === USER) return 'person'
  return isMember(ch, agent) ? undefined : 'not-member'
}

/**
 * Why `who` may not share the lines `lo..hi` with `agent`, or undefined when it may: only the person (v1), with a member of an
 * open channel, a stretch of lines that exist (`last`: the channel's newest seq).
 */
export function shareRefusal(who: Who, ch: Channel, agent: AgentId, lo: number, hi: number, last: number): ReturnType<typeof deafenRefusal> | 'unknown-line' {
  const refusal = deafenRefusal(who, ch, agent)
  if (refusal) return refusal
  return Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && lo <= hi && hi <= last ? undefined : 'unknown-line'
}

/** At most this many shared speeches are delivered by one share; the rest the agent reads (`channels read`), its window is open. */
export const SHARE_DELIVER_MAX = 50

/** Every channel, open or closed, is readable by every agent, member or not, and by the person. */
export function mayRead(_who: Who, _ch: Channel): boolean {
  return true
}

// ---- audience: who sees which lines ------------------------------------------------------------

/**
 * Who reads: the person (`'all'`, she sees every line of every channel) or an agent's pane. Every read and every delivery says
 * whom it is for, and an agent sees only the lines of its windows.
 */
export type Viewer = 'all' | AgentId

/**
 * A closed window of a member: the seqs lo..hi (both included) it heard. Kept as a pair, `[lo, hi]`, in audience.json. The spans
 * of one member are always ascending, disjoint and never touching (`addSpan` merges `[1,4]` and `[5,9]` into `[1,9]`).
 */
export type Span = readonly [lo: number, hi: number]

/** Closed windows kept per member: past this, the oldest ones are dropped (the member then sees less, never more). */
export const SPANS_MAX = 128

/**
 * Whether `agent` hears the channel now: a member that is not deafened and, while a reserved conversation lasts, one of its
 * `heard`. Its open window runs from `Member.from` while it hears.
 */
export function hears(ch: Pick<Channel, 'members' | 'reserved'>, agent: AgentId): boolean {
  return agent !== USER && Object.hasOwn(ch.members, agent) && ch.members[agent]!.deafened === undefined && (ch.reserved === undefined || ch.reserved.heard.includes(agent))
}

/**
 * `spans` (as `addSpan` keeps them) with the window lo..hi added: merged with every span it overlaps or touches, at most `max`
 * spans, the oldest dropped first. An empty window (hi < lo) changes nothing. Pure: `spans` is never written.
 */
export function addSpan(spans: readonly Span[], lo: number, hi: number, max = SPANS_MAX): Span[] {
  if (hi < lo) return spans.length > max ? spans.slice(spans.length - max) : spans.slice()
  const out: Span[] = []
  let a = lo
  let b = hi
  let placed = false
  for (const s of spans) {
    if (s[1] < a - 1) out.push(s)
    else if (s[0] > b + 1) {
      if (!placed) { out.push([a, b]); placed = true }
      out.push(s)
    } else {
      a = Math.min(a, s[0])
      b = Math.max(b, s[1])
    }
  }
  if (!placed) out.push([a, b])
  return out.length > max ? out.slice(out.length - max) : out
}

/** Whether `seq` falls in one of `spans` (ascending, disjoint): a binary search, so a page of lines costs lines x log(spans). */
export function inSpans(spans: readonly Span[], seq: number): boolean {
  let lo = 0
  let hi = spans.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const s = spans[mid]!
    if (seq < s[0]) hi = mid - 1
    else if (seq > s[1]) lo = mid + 1
    else return true
  }
  return false
}

/**
 * Whether `viewer` sees the line `seq` of the channel. The person sees all. An agent sees the seqs of its closed windows
 * (`closed`, its spans from the store's `audience`) and, while it hears (`hears`), every seq from its `Member.from` on (absent:
 * from 1). One who is not a member sees only its closed windows; one who never was, nothing.
 */
export function visibleTo(viewer: Viewer, seq: number, ch: Pick<Channel, 'members' | 'reserved'>, closed: readonly Span[] = []): boolean {
  if (viewer === 'all') return true
  if (hears(ch, viewer) && seq >= (ch.members[viewer]!.from ?? 1)) return true
  return inSpans(closed, seq)
}

/**
 * The line a derived line is about, or undefined when the line stands on its own: a reaction (the speech it is on), a vote and
 * a poll's close (the poll), an edit or a deletion (the speech), a pin or an unpin (the speech).
 */
export function targetOf(l: Line): number | undefined {
  if (l.kind === 'reaction') return l.react?.seq
  if (l.kind === 'vote') return l.vote?.poll
  if (l.kind !== 'notice') return undefined
  const type = l.event?.type
  if (type === 'poll-close') return l.result?.poll
  if (type === 'edit' || type === 'delete') return l.amend?.seq
  if (type === 'pin' || type === 'unpin') return l.pin?.seq
  return undefined
}

/**
 * Whether `viewer` sees the line `l`: a derived line (`targetOf`) follows its target, so a reaction, a vote, an edit or a pin on
 * a line the viewer does not see is never shown to it (and one on a line it sees is, whenever it was made); any other line, its
 * own seq.
 */
export function lineVisibleTo(viewer: Viewer, l: Line, ch: Pick<Channel, 'members' | 'reserved'> & Partial<Pick<Channel, 'kind'>>, closed: readonly Span[] = []): boolean {
  // In a broadcast an agent that does not hear it (any but its owner) sees by the line itself (broadcastSees), not by a window.
  if (viewer !== 'all' && ch.kind === 'broadcast' && !hears(ch, viewer)) return broadcastSees(viewer, l)
  return visibleTo(viewer, targetOf(l) ?? l.seq, ch, closed)
}

/**
 * The seqs an agent sees among 1..last, as spans (ascending, disjoint): its closed windows and, while it hears, [from, last]
 * merged in. What a read walks to skip the gaps without reading them. Empty: it sees nothing.
 */
export function windowsOf(agent: AgentId, ch: Pick<Channel, 'members' | 'reserved'> & Partial<Pick<Channel, 'kind'>>, closed: readonly Span[], last: number): Span[] {
  // A broadcast's target has no window: every seq is walked and each line says whether it is its own (broadcastSees).
  if (ch.kind === 'broadcast' && !hears(ch, agent)) return last >= 1 ? [[1, last]] : []
  const spans = closed.filter((s) => s[0] <= last).map((s): Span => [s[0], Math.min(s[1], last)])
  return hears(ch, agent) ? addSpan(spans, ch.members[agent]!.from ?? 1, last, Infinity) : spans
}

/** Why `who` may not speak in the channel, or undefined when it may. A muted member hears only. The person speaks in every
 * open channel, a quiet one and one she never entered too, unless its owner muted or removed her. */
export function sayRefusal(who: Who, ch: Channel): 'closed' | 'not-member' | 'removed' | 'deafened' | 'reserved' | 'muted' | 'quiet' | undefined {
  if (ch.closed) return 'closed'
  if (who === USER) return personBarred(ch)
  if (ch.quiet) return 'quiet'
  if (!isMember(ch, who)) return 'not-member'
  const out = outOf(ch, who)
  if (out) return out
  if (isMuted(ch, who)) return 'muted'
  return undefined
}

export function maySay(who: Who, ch: Channel): boolean {
  return sayRefusal(who, ch) === undefined
}

/**
 * Why `who` may not join `agent` (itself when absent) to the channel, or undefined when it may. An agent joins itself to any
 * open channel it was not removed from, and the person comes back also where she was removed; joining another, a removed one
 * included, takes who commands the channel.
 */
export function joinRefusal(who: Who, ch: Channel, agent?: AgentId, deskOwner?: AgentId): 'closed' | 'not-owner' | 'deafened' | 'reserved' | 'removed' | undefined {
  if (ch.closed) return 'closed'
  const self = agent === undefined || agent === who
  if (self) return who !== USER && isRemoved(ch, who) ? 'removed' : undefined
  return moderateRefusal(who, ch, deskOwner)
}

/** The desk brings this pane of its desk into the desk channel: not already a member and not removed from it. */
export function joinsByDesk(ch: Channel, id: AgentId): boolean {
  return isDeskChannel(ch) && !isMember(ch, id) && !isRemoved(ch, id)
}

/** Why `who` may not close the channel, or undefined when it may. A desk channel is never closed by hand ('desk'): it follows its desk. */
export function closeRefusal(who: Who, ch: Channel): 'desk' | 'closed' | 'not-owner' | 'deafened' | 'reserved' | undefined {
  if (isDeskChannel(ch)) return 'desk'
  if (ch.closed) return 'closed'
  return moderateRefusal(who, ch)
}

/**
 * Why `who` may not reopen the channel, or undefined when it may. A common channel: who commands it (the owner as `ownerOf` reads it
 * while closed). A desk channel is never reopened by hand ('desk', the person included): it reopens with its
 * desk getting an owner again.
 */
export function reopenRefusal(who: Who, ch: Channel): 'desk' | 'not-closed' | 'not-owner' | 'deafened' | 'reserved' | undefined {
  if (isDeskChannel(ch)) return 'desk'
  if (!ch.closed) return 'not-closed'
  return moderateRefusal(who, ch)
}

/**
 * Why `who` may not rename the channel, or undefined when it may: who commands it, on an open channel. A desk
 * channel is renamed too (its name is not its desk's; the title follows the desk).
 */
export function renameRefusal(who: Who, ch: Channel, deskOwner?: AgentId): 'closed' | 'not-owner' | 'deafened' | 'reserved' | undefined {
  if (ch.closed) return 'closed'
  return moderateRefusal(who, ch, deskOwner)
}

/**
 * Why `who` may not give the channel to `to` (an agent, or `USER`), or undefined when it may: the owner, on an open channel. The
 * person takes any channel for herself, one of another or a closed one too (it stays closed, and she reopens it as its owner), so
 * she is never locked out; to give one of another to someone else she takes it first. A desk channel is never given by hand
 * ('desk'): it follows its desk's owner. Whether `to` exists the fan-out judges; a gift to the one who owns it already changes nothing there.
 */
export function giveRefusal(who: Who, ch: Channel, to: Who): 'desk' | 'closed' | 'not-owner' | undefined {
  if (isDeskChannel(ch)) return 'desk'
  if (who === USER && to === USER) return undefined
  if (ch.closed) return 'closed'
  return isOwner(who, ch) && outOf(ch, who) === undefined ? undefined : 'not-owner'
}

/** The role of `who` in the channel, the person like anyone: the owner, a member, or none. */
export function roleIn(who: Who, ch: Channel): ChannelRole | undefined {
  if (isOwner(who, ch)) return 'owner'
  return Object.hasOwn(ch.members, who) ? 'member' : undefined
}

/** What a line of `who` says of its speaker: the person by her seat, whoever owns the channel; anyone else by its role there. */
export function speakerRoleOf(who: Who, ch: Channel): Exclude<SpeakerRole, 'system'> {
  return who === USER ? 'moderator' : roleIn(who, ch) ?? 'member'
}

/** The role the envelope carries for a line's speaker: an owner of a channel speaks as a member; the person and the tether keep theirs. */
export function deliveryRoleOf(role: SpeakerRole): 'member' | 'moderator' | 'system' {
  return role === 'owner' ? 'member' : role
}

/** A name of digits alone: `#16` is the issue 16, so no channel takes one (a channel that already has one keeps it and works as ever). */
export const isNumberName = (name: string): boolean => /^[0-9]+$/.test(name)
export const NUMBER_NAME_TEXT = 'Um canal não pode ter só números no nome: #16 é a issue 16.'

/** A name a channel may TAKE (created or renamed): lowercase letters, digits and hyphens, 1 to 40, starting and ending with a letter or a digit, not digits alone. Never asked of a name a channel already has. */
export function isRoomName(name: string): boolean {
  return !isNumberName(name) && name.length <= ROOM_NAME_MAX && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(name)
}

const trimHyphens = (s: string): string => s.replace(/^-+|-+$/g, '')

/** The room name a free text slugs to, before any suffix for a taken name: accents dropped, lowercase, every run of other characters one hyphen, at most 40; empty after that: 'canal'. */
export function slugBase(text: string): string {
  return trimHyphens(trimHyphens(text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, ROOM_NAME_MAX)) || 'canal'
}

/** `base` when `taken` does not have it, else the first free of `-2`, `-3`… (the base cut to fit). */
function freeName(base: string, taken?: { has(name: string): boolean }): string {
  if (!taken?.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const name = trimHyphens(base.slice(0, ROOM_NAME_MAX - suffix.length)) + suffix
    if (!taken.has(name)) return name
  }
}

/**
 * The room name for a free text (a desk's name, a title): accents dropped, lowercase, every run of other characters one
 * hyphen, at most 40. Empty after that: 'canal'; digits alone: `canal-<digits>`. When `taken` has it, the first free of `-2`, `-3`… (the base cut to fit).
 */
export function slugOf(text: string, taken?: { has(name: string): boolean }): string {
  const base = slugBase(text)
  return freeName(isNumberName(base) ? `canal-${base}`.slice(0, ROOM_NAME_MAX) : base, taken)
}

/** What a desk channel's room ends with, so it rarely collides with an agent, a common channel or a subject of the same name. */
export const DESK_ROOM_SUFFIX = '-desk'

/**
 * The room name of a desk channel born from the desk's name: the slug and `-desk` (`atrium-desk`). A slug that already ends in
 * the word `desk` (`desk`, `mesa-desk`) is kept as it is; one too long to take the suffix is cut to leave room for it. When
 * `taken` has it, the first free of `-2`, `-3`… (slugOf's rule), which is what is left of the collisions.
 */
export function deskRoomName(deskName: string, taken?: { has(name: string): boolean }): string {
  const base = slugBase(deskName)
  const room = /(^|-)desk$/.test(base) ? base : trimHyphens(base.slice(0, ROOM_NAME_MAX - DESK_ROOM_SUFFIX.length)) + DESK_ROOM_SUFFIX
  return freeName(room, taken)
}

/** Whether `name` is what `slugOf(deskName, openNames)` gave a desk channel before desk rooms took the `-desk` suffix: the slug, or the slug with `-2`, `-3`… */
export function isPlainDeskRoomName(name: string, deskName: string): boolean {
  const base = slugBase(deskName)
  if (name === base) return true
  const m = /^(.*)-(\d+)$/.exec(name)
  return m !== null && Number(m[2]) >= 2 && (m[1] === base || m[1] === trimHyphens(base.slice(0, ROOM_NAME_MAX - m[2]!.length - 1)))
}

/** The room a desk channel's first line says it was born with (`#<room> nasceu com a mesa…`), or undefined when the line is not that. */
export function bornRoomOf(firstLine: string): string | undefined {
  return /^#([a-z0-9-]+) nasceu com a mesa/.exec(firstLine)?.[1]
}

// ---- broadcast (`!`, P8b) ----------------------------------------------------------------------

/** The state of an agent as a target filter reads it: running or about to, suspended by the app, or hibernated (it or its desk). */
export type TargetState = 'live' | 'suspended' | 'asleep'
export const TARGET_STATES: readonly TargetState[] = ['live', 'suspended', 'asleep']

/**
 * The agents of one earlier round of the same channel. The parts add up: a poll's voters of `options`, who replied (`replied`),
 * who did not (`notReplied`), who the message reached (`received`: any state but `queued`). None of them is the round's whole target.
 */
export interface TargetFrom { seq: number; options?: number[]; replied?: boolean; notReplied?: boolean; received?: boolean }

/**
 * Whom one owner's message (or poll) of a broadcast reaches: ((desks AND states AND names AND from) OR plus) minus except. The
 * entries of one kind add up. With `states` absent the default never wakes a hibernated agent nobody named: `names` reads no
 * state, `from` without `names` is live and suspended, anything else is live. A target with `plus` and no filter is exactly
 * those. The line stores the default written in; an old line whose spec is `{}` went to every agent.
 */
export interface BroadcastTarget {
  /** Desk ids or names. */
  desks?: string[]
  states?: TargetState[]
  /** Agent ids or pane names. */
  names?: string[]
  /** Earlier rounds; several add up. */
  from?: TargetFrom | TargetFrom[]
  /** Agent ids or pane names left out, whatever brought them in (wins over `plus`). */
  except?: string[]
  /** Agent ids or pane names added to what the filters reach. */
  plus?: string[]
}

/** `Line.target`: the agent ids resolved once, at send time, and the filter they came from (absent on a round's summary). */
export interface LineTarget { ids: AgentId[]; spec?: BroadcastTarget }

/** Who starts messages and polls in a broadcast: the person, or its agent owner. */
export function isBroadcastAuthor(who: Who, ch: Channel): boolean {
  return who === USER || agentOwnerOf(ch) === who
}

/**
 * Why `who` may not speak in the broadcast, or undefined when it may. Its author (the person, the owner) as in any channel;
 * anyone else only as a reply to an open round that targets it (`asked`, which the daemon knows: the rounds are not in the index).
 */
export function broadcastSayRefusal(who: Who, ch: Channel, asked: boolean): 'closed' | 'not-member' | 'removed' | 'deafened' | 'reserved' | 'quiet' | 'muted' | 'broadcast-not-asked' | undefined {
  if (ch.closed) return 'closed'
  if (isBroadcastAuthor(who, ch)) return sayRefusal(who, ch)
  return asked ? undefined : 'broadcast-not-asked'
}

/**
 * Whether a target of a broadcast (an agent that does not hear it) sees the line: what the owner said to it (a message or a poll
 * whose `target` has it, the summary it got), and its own lines (its replies, votes, reactions). Nothing of another member.
 */
export function broadcastSees(agent: AgentId, l: Line): boolean {
  if (l.from.seat === agent) return true
  return l.target?.ids.includes(agent) === true
}
