// The channels in tetherd: every gesture (create, say, join, leave, remove, mute, unmute, close, reopen, a pane forgotten, a
// process back) goes through here. Each one asks the rules (../rules.ts) first, writes through the store, appends the line the
// channel keeps (P9: a structure gesture is a `notice` line too), tells the channel's pane (`api.events`: `line`, `channel`)
// and hands one delivery per member to the core (contract 2). The core picks the path (inside, terminal, queue) with its own
// interlocks: nothing here types or picks a path. The verbs (H3) and the moderator's requests (H4) are thin shells over this.
//
// What lives in memory, all bounded by members x channels and never by lines:
//   - `pending`: at most ONE waiting delivery of a line per (member, channel) (2.4). A second line while the first waits
//     cancels it and goes as one merged notice (counts and names, no body); a cancel that fails (it left meanwhile) lets the
//     new line go as it came.
//   - `missed`: what a member whose process does not run did not get, per channel (2.5): nothing is delivered to it, and ONE
//     notice per channel goes when it runs again.
//   - `turns`: one record per member a delivery of ours reached (2.6), dropped when its pane is forgotten. Who opened a turn
//     is decided at its START edge (`busySince` changes): a line went in (inside or typed) since the previous start edge and
//     the person typed nothing after the latest such line nor since the member went idle, so the line opened it, even a line
//     taken while the agent was busy, which Claude answers in a turn of its own right after its current one ends. The `done`
//     that ends such a turn is cleared (`attention.seen`) unless the person typed in it; a turn she opened by typing is never
//     cleared, lines in the middle or not; `waiting` is never cleared. A commanded pane follows the same rule: its `done`
//     comes as `attentionFor` (routed to the owner) and clearing it is what keeps for-agents' "terminou" from going to the
//     owner (the notice drops an edge whose `attentionFor` is gone, whichever listener runs first). A turn the owner opened
//     with `agents send` brings no line of ours, so its `done` stays and is told.
// All of it is lost on a tetherd restart (the record and the core's queue stay on disk): at worst one return notice is missed.
// The ride (reactions to a member's own lines, carried by a message it gets anyway) keeps its cursor on disk, in the member's
// `reactionsSeen` in the index: it is read from the channel's tail and never repeated after a restart. When the channel stays
// quiet they go alone: a reaction that asks for it arms the member's `reactionDue` in the index (rules.ts
// `reactionNoticeDelay`), a deadline of the same one clock as the polls'; a delivery that carries the ride drops it, else ONE
// notice goes to an author that hears and runs (nothing is woken, nothing is appended to the record). For an author that does
// not run the deadline stays, out of the clock, and `spawned` sends what passed meanwhile.
// The read cursor (who read up to which speech, drawn as a small avatar on it): `readUpTo` of each member in the index, ONE number per
// member per channel, raised from what the core already tells us: a delivery of the line's own text that reached the pane (inside,
// or typed and submitted, at once or when the queue let it go: `onDidDeliver`), or a `channels read` (the verb). A merged notice has
// no text and moves nothing. A raise is announced to the app panes by the event `read` ({ channelId, reads: [{ member, seq }] }),
// batched in ONE timer for the whole tether, and the index is written by ANOTHER single, slower timer: never a write or an event
// per message, never a timer per member. (The event `seen` is the person's own, and the remote relay wakes on it: not reused.)
// Polls: the open ones and their current votes live in the index (store.ts), the deadline is an absolute time, and ONE timer
// for the whole tether points at the nearest deadline of every channel (`arm`), re-pointed when a poll opens or closes; on
// start it rings at once for what passed while the tether was down. Two deliveries only, never a vote:
//   - the REQUEST (`kind: 'request'`), one per agent called, ever: its receipt goes into the poll's `asked` in the index, so a
//     restart or a process coming back never asks twice. It is never in `pending`: a line that finds it waiting does not merge
//     it (the question would be lost), and it does not merge lines. A called whose process does not run gets nothing and is
//     asked when it runs again (`spawned`) if the poll is still open; one the person holds waits in the core's queue. The
//     queued request carries `until` = the deadline (the core drops it then, a restart included) and is cancelled when the
//     poll closes before its time: a closed poll is never asked.
//   - the RESULT, to the author alone (an agent), once, after the poll left the index. The result line is delivered to no one.
// Broadcasts (P8b, rules.ts `isBroadcast`): `members` holds only the owner. Each message or poll of the owner (or the person) names
// its target, resolved to agent ids ONCE when it is said (one enumeration of the panes) and kept on the line; it is delivered to
// those ids alone, never through `pending` (no merge: each one is a question of its own) nor `missed` (no return notice, no gap).
// It opens a round (broadcast.ts, daemon/rounds.ts): one mechanical state per target moved by the events we already get (the
// receipt or `onDidDeliver` -> delivered, its text in the pane or a `channels read` past it -> read, a turn starting after it ->
// thinking, its reply or vote -> replied), with counters moved one step at a time. Only open rounds are in memory; they live in
// files of their own, written by ONE timer for the whole tether, and close by their deadline (the polls' one clock) or by the
// owner. A target replies only to an open round that asked it, and its reply goes to the owner alone; in the open mode each target
// gets the others' replies in ONE summary when the round closes. A target whose process does not run stays `queued`.
// The waves (`reachLater`): a suspended or hibernated target is woken to get its line, the live ones first (at once), then
// each round's suspended (wave 2), then its hibernated (wave 3). Event-driven, no timer per agent: at most WAKE_CAP targets of
// the whole tether are woken and not back at once, the next one starts when one goes back. Waking is the core's `slots.start`;
// when the slot runs (`spawned`) the ORIGINAL lines of its open rounds go (never a notice); on its busy -> idle edge after them
// it goes back as it was (`slots.sleep`, the core's stop with the intent, no app), and the round records `prev`, `woke` and
// `wake` (`waking`, `back`). A round that closes puts back an idle woken target and drops one still waiting. The person's pane
// (`with-user`) is not woken: it waits with that reason. `waking` is on disk, so a restart puts those back.
import { slotIsLive, slotTitle } from '../../../app/shared/agent-info.ts'
import { DisposableStore, toDisposable, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { DeliveryMessage, DeliveryReceipt, TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { DeskMapDesk, DeskMapPane, SlotState } from '../../../src/daemon/protocol.ts'
import { newRound, parseTarget, receivedOf, repliedOf, resolveTarget, roundPage, withDefaultStates, ROUND_TIMEOUT_DEFAULT_MS, type AgentFacts, type Round, type RoundClosedBy, type RoundMember, type RoundCounts, type RoundFilter, type RoundPage } from '../broadcast.ts'
import { createRoundBook, type WavePatch } from './rounds.ts'
import {
  agentOwnerOf, agentsOf, isRemoved, personBarred, personRefusal, silenceRefusal, allVoted, AMEND_WINDOW, amendRefusal, hears, targetOf, visibleTo, pinRefusal, closeRefusal, deliveryRoleOf, deskChannelId, isCalled, isDeafened, isDeskChannel, outOf, audienceRefusal, reserveRefusal, shareRefusal, SHARE_DELIVER_MAX, foldAmends, isMember, joinRefusal, joinsByDesk, mayClosePoll, moderateRefusal, deafenRefusal,
  nextPollDeadline, nextReactionDue, reactionNoticeDelay, reactionWaits, numberedOptions, oneLine, openPolls, owesRequest, parseReaction, parseVoteOption, POLL_QUESTION_MAX, POLL_REASON_MAX,
  POLL_TIMEOUT_DEFAULT_MS, POLL_TIMEOUT_MAX_MS, POLL_TIMEOUT_MIN_MS, POLL_VOTE_CHANGES, pollOpenRefusal, pollOptions, pollResult, pollResultText, reactionKey,
  giveRefusal, reactionLimit, reactionRide, reactRefusal, REACTION_WINDOW, REACTIONS_PER_MINUTE, renameRefusal, reopenRefusal, sayRefusal, speakerRoleOf, slugOf, sumReactions, tallyText, USER,
  type AgentId, type Channel, type ChannelId, type Line, type LineEventType, type LineFrom, type Member, type OpenPoll, type PollClosedBy, type PollMissingWhy, type PollPerson,
  type PollResult, type Reaction, type ReactionRide, type Who,
  broadcastSayRefusal, isBroadcast, isBroadcastAuthor, lineVisibleTo, type BroadcastTarget, type TargetFrom, type TargetState,
} from '../rules.ts'
import { withFiles, type FileRefusal } from '../attachments.ts'
import { propsLine } from '../props.ts'
import { storeFiles, type FileSource } from './files.ts'
import { createDoingBoard, type DoingBoard, type DoingEvent } from './doing.ts'
import { TAIL_LINES, type ChannelStore, type NewLine, type StoreError } from './store.ts'
import {
  clockText, closedLine, createdLine, createdNotice, deletedLine, DESK_JOINER, pinnedLine, unpinnedLine, deskClosedLine, deskCreatedLine, deskRenamedLine, deskReopenedLine, editedLine, forgottenLine,
  AFAR_MARK, addCites, joinedLine, joinedNotice, leftLine, mergedNotice, MODERATOR_NAME, mutedLine, mutedNotice, ownerChangedLine, ownerEndedLine,
  interruptedLine, quietLine, unquietLine, removedLine, removedNotice, renamedLine, reopenedLine, returnNotice, SYSTEM_FROM, SYSTEM_LINE_FROM, unmutedLine, unmutedNotice, withReplyHint, withVoteHint, type DeskClosedWhy, type Tally,
  deafenedNotice, gapText, reactionNotice, undeafenedNotice, reservedLine, unreservedLine, sharedLine, sharedMoreNotice,
  roundSummaryText, withBroadcastHint,
} from './notices.ts'
import { deskOwnerFeed, type DeskOwnerFeed } from '../../for-agents/desk-owners.ts'
import { beingIsThere, hasPersonsPower, identityOf, isBeingId, knownBeingName, markBeing, readableBeingId } from './beings.ts'

/** What the fan-out uses of the daemon API (`desks` tells a sleeping desk from a stopped process; without it, "parado"). */
/** The channels' events go only to the person's clients (app, remote): what was said is hers, never every pipe's (a cli, a test). */
export const TO_PERSON = { to: 'person' } as const

export type ChannelsApi = Pick<TetherDaemon, 'slots' | 'delivery' | 'attention' | 'events' | 'settings' | 'log'> & Partial<Pick<TetherDaemon, 'desks' | 'objects' | 'reach' | 'users'>>

/** At most this many broadcast targets of the whole tether woken by the waves and not put back to sleep yet. */
export const WAKE_CAP = 8

/** The moderator's name setting. */
export const MODERATOR_NAME_KEY = 'extensions.channels.moderatorName'

/** Per member, what became of a line: the core's path, or `away` (its process does not run: nothing was delivered). */
export type LineReceipt = 'inside' | 'typed' | 'queued' | 'away'

export type Refusal =
  | StoreError
  | 'closed' | 'not-member' | 'person' | 'muted' | 'quiet' | 'not-owner' | 'removed' | 'desk' | 'not-closed' | 'deafened' | 'not-moderator' | 'reserved' | 'already-reserved' | 'audience-changed'
  | 'unknown-agent' | 'bad-request'
  | 'unknown-line' | 'not-a-message' | 'too-old' | 'not-own' | 'answered' | 'deleted' | 'already-pinned' | 'not-pinned' | 'too-many-pins' | 'bad-reaction' | 'limit' | 'slow-down'
  | 'too-long' | 'vote-first' | 'nobody-called' | 'poll-closed' | 'not-called' | 'bad-option' | 'not-author'
  | 'broadcast-not-asked' | 'no-target' | 'nobody-targeted' | 'unknown-round' | 'broadcast'
  | FileRefusal

export type Outcome<T> = ({ ok: true } & T) | { ok: false; error: Refusal }

export interface AmendInput extends ActVia {
  seq: number
  /** The whole new text of an edit. */
  body?: string
  /** Delete the speech (a tombstone) instead of editing it. */
  remove?: boolean
}

export interface PollInput {
  question: string
  /** None: the `ok` poll (1 ok, 2 não ok). Given: a single choice among them (2 to 6). */
  options?: readonly string[]
  /** Who is called (agent ids, `user` for the person). Absent: every agent member but the author. The author is never called. */
  to?: readonly Who[]
  /** The deadline from now, in ms (1 min to 24 h); absent: 10 min. */
  timeoutMs?: number
  /** The poll was opened from a device (the pipe's client is `remote`). */
  fromAfar?: boolean
  /** As in `ActVia`. */
  by?: ActVia['by']
  /** Only in a broadcast, and required there: whom it calls (rules.ts `BroadcastTarget`), in place of `to`. */
  target?: BroadcastTarget
  /** Only in a broadcast: `open` sends each target the others' votes in one summary when the poll closes. Default closed. */
  mode?: 'closed' | 'open'
}

export interface VoteInput {
  /** The poll's seq. */
  poll: number
  /** The option's number (1-based) or its text. */
  vote: string | number
  reason?: string
}

/** Why a called does not hear now: its process does not run, its desk sleeps, or the person has its pane. */
export type Deaf = Extract<PollMissingWhy, 'stopped' | 'asleep' | 'with-user'>

/** A closed poll: its result and the notice line that carries it. */
export interface PollClosed { line: Line; result: PollResult }

/**
 * The one clock of the polls (and of the rounds and the waiting reactions), for the whole tether: one timer pointed at the nearest deadline of every channel. Tests give a
 * fake one; the default is the process clock with an unref'd setTimeout.
 */
export interface PollClock {
  now(): number
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const PROCESS_CLOCK: PollClock = {
  now: () => Date.now(),
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t },
  clear: (t) => clearTimeout(t as NodeJS.Timeout),
}

/** setTimeout's largest delay; a farther deadline re-arms when it fires. */
const MAX_DELAY_MS = 2 ** 31 - 1

export interface SayInput {
  body: string
  /** Names the line addresses (an address, not a secret: every member hears it). */
  to?: readonly string[]
  /** The seq of the line it answers, in the same channel. */
  replyTo?: number
  /** Files the speech carries (at most ATTACH_MAX_PER_SAY): copied into the channel's folder; with files the body may be ''. */
  files?: readonly FileSource[]
  /** The speech came from a device (the pipe's client is `remote`): the line is marked, the agents' delivery too, and the copies of its files. */
  fromAfar?: boolean
  /**
   * The person's speech in a reserved conversation: the `Channel.audRev` her screen showed. Refused (`audience-changed`) when who
   * hears changed since, so she never says to more (or other) agents than the screen showed. Absent: not checked.
   */
  audRev?: number
  /** Only in a broadcast, and required of its owner (or the person) there: whom the message reaches (rules.ts `BroadcastTarget`). */
  target?: BroadcastTarget
  /** Only an owner's message in a broadcast: a quick question (the delivered text asks for ONE line). */
  quick?: boolean
  /** Only an owner's message in a broadcast: `open` sends each target the others' replies in one summary when the round closes. Default closed. */
  mode?: 'closed' | 'open'
}

/** `channels round`: a page of the targets of the round `seq` with their state, and its counters; `close` closes it first. */
export interface RoundInput { seq: number; state?: RoundFilter; cursor?: string; limit?: number; close?: boolean; by?: ActVia['by'] }
/** A round as its owner sees it: everything but the targets, which come in `page`. */
export interface RoundView { round: Omit<Round, 'members'>; open: boolean; page: RoundPage }
/** Event `round`: a round opened, moved (batched: one timer for the whole tether) or closed. Counters only, never who. */
export interface RoundEvent { channelId: ChannelId; seq: number; counts: RoundCounts; closed?: Round['closed'] }

export interface ReactInput {
  /** The seq of the message reacted to. */
  seq: number
  /** One of the five names (`seen`, `agree`, `done`, `disagree`, `question`) or one emoji. */
  reaction: string
  remove?: boolean
  /** As in `ActVia`. */
  by?: ActVia['by']
}

/**
 * The person managed the channel from a device (the pipe's client is `remote`, RR5): the system line that says who did it
 * carries the mark (`afar`, and "(de longe)" in its text). Written by the tether from the pipe's client, never from a body.
 */
export interface FromAfar { fromAfar?: boolean }
/**
 * How an act of the person reached the tether. `by`: the agent that did it, by a command it ran in the person's app. The act is
 * allowed as `who` (the person); the record, the lines and the notices carry the agent. Set by requests.ts from the pipe.
 */
export interface ActVia extends FromAfar { by?: PollPerson | undefined }
/** What a system line of the person's management from a device says after who did it (one source with the agents' notices). */
export { AFAR_MARK }

/** A speech on its way to one agent: what it is about to get. `tools`: its client is known to have the tether's MCP tools. */
export interface SpeechOut { agent: AgentId; from: string; body: string; tools: boolean }

/** What another extension adds to an aggregate notice ("N falas novas"): `find` marks, per speech, what to keep (links, sync); `note` the line for one agent from what was kept. */
export interface DigestHook {
  find(body: string): string[]
  note(d: { agent: AgentId; cites: readonly string[]; tools: boolean }): Promise<string | undefined>
}

export interface Channels {
  readonly store: ChannelStore
  /** What each member says it is doing now (./doing.ts). */
  readonly doing: DoingBoard
  /**
   * The sister of `onSpeechOut` for the notices that join speeches (merged while waiting, on return): the marks of each speech are kept
   * in the aggregate's tally (bounded, released with it) and `note` answers the line under it. One that fails leaves the notice as it was.
   */
  onDigest(hook: DigestHook): () => void
  /**
   * Another daemon extension adds to what ONE agent gets of a speech (a note beside what it cites): it answers the body to deliver.
   * The record never has it. One that fails leaves the body as it was: a speech always goes. Returns the way out.
   */
  onSpeechOut(edit: (s: SpeechOut) => Promise<string>): () => void
  /**
   * `agent` read the channel up to `seq` (a `channels read` ended there): its cursor rises when it is a member and it was behind.
   * Memory now; the event `read` after READ_EVENT_MS and the index after READ_FLUSH_MS, both batched for every channel.
   */
  noteRead(id: ChannelId, agent: AgentId, seq: number): void
  /** A common channel. An agent creator joins as its member and owner; the person creates a channel she owns. */
  create(who: Who, input: { name: string; title?: string; kind?: Channel['kind'] } & ActVia): Promise<Outcome<{ channel: Channel; line: Line }>>
  /** A line from a member (role `member`, the owner too) or the person (`who: 'user'`, role `moderator`). Delivered to every member but the speaker. */
  say(who: Who, id: ChannelId, input: SayInput): Promise<Outcome<{ line: Line; receipts: Record<AgentId, LineReceipt> }> & { file?: string }>
  /**
   * A reaction (or its removal) on the message `seq`: a line of its own (`kind: 'reaction'`) in the record, the event `reaction`,
   * and no delivery now, no change to "seen". One put on an agent member's speech may arm its `reactionDue` (the notice of a
   * quiet channel). `changed: false` (no line) when it was there already (put) or was not there (take away).
   */
  react(who: Who, id: ChannelId, input: ReactInput): Promise<Outcome<{ changed: boolean; reaction: Reaction; line?: Line }>>
  /**
   * The person, or a being, edits (`body`) or deletes (`remove`) one of its own speeches: a notice appended to the record (`amend`,
   * the record is never rewritten; reads fold it, store.ts) that every other member gets as a notice, and the `line` event so a pane changes
   * just that speech. An edit is refused with `answered` once another member spoke after the speech; either one with `not-own`
   * (another's message), `deleted`, `closed`, `too-old` (out of AMEND_WINDOW), `unknown-line`, `not-a-message`.
   * `changed: false` (no line) when the new text is the one it has.
   */
  amend(who: Who, id: ChannelId, input: AmendInput): Promise<Outcome<{ changed: boolean; line?: Line; target: Line }>>
  /**
   * The person pins (`on`) or unpins one speech (any member's, not a notice or a deleted one); a member only pins its own. The
   * channel's `pins` (at most PINS_MAX) and a notice appended to the record (`pin`/`unpin`, never a rewrite) that every other member gets, and the `line` event so the
   * pane changes only its strip and that speech. `unknown-line`, `not-a-message`, `deleted`, `closed`, `too-many-pins`, `already-pinned`,
   * `not-pinned`, `not-owner`, and for a member `deafened` and `reserved`, are the refusals.
   */
  pin(who: Who, id: ChannelId, seq: number, on: boolean, opts?: ActVia): Promise<Outcome<{ line: Line; channel: Channel }>>
  /**
   * Opens a poll: a line of its own (`kind: 'poll'`) and the poll in the channel's index, the event `poll`, and ONE request to
   * each agent called (no line event, no notice). `deaf`: the called that do not hear now and why (asked when they run again,
   * or waiting in the queue while the person has their pane).
   */
  poll(who: Who, id: ChannelId, input: PollInput): Promise<Outcome<{ line: Line; poll: OpenPoll; deaf: Array<PollPerson & { why: Deaf }> }>>
  /**
   * A vote (or a change of it) on an open poll: a line of its own (`kind: 'vote'`), the event `poll`, nothing delivered.
   * `changed: false` (no line) when it is the same option and reason. The last one still called voting closes it (`closed`).
   */
  vote(who: Who, id: ChannelId, input: VoteInput): Promise<Outcome<{ changed: boolean; option: number; poll: OpenPoll; line?: Line; closed?: PollClosed }>>
  /** Its author or the person closes an open poll before its time. */
  pollClose(who: Who, id: ChannelId, poll: number, opts?: ActVia): Promise<Outcome<PollClosed>>
  /** The one clock of the polls: armed or not, and for when (ms since the epoch). For tests and diagnosis. */
  pollClock(): { armed: boolean; at?: number }
  /** A round of a broadcast, for its owner or the person: its counters and a page of its targets; `close` closes an open one. */
  round(who: Who, id: ChannelId, input: RoundInput): Promise<Outcome<RoundView>>
  /** `agent` absent: `who` joins itself. `already: true` (and no line) when it was a member. */
  join(who: Who, id: ChannelId, agent?: AgentId, opts?: ActVia): Promise<Outcome<{ channel: Channel; already: boolean; line?: Line }>>
  leave(agent: AgentId, id: ChannelId): Promise<Outcome<{ channel: Channel; line: Line }>>
  remove(who: Who, id: ChannelId, agent: AgentId, opts?: ActVia): Promise<Outcome<{ channel: Channel; line: Line }>>
  /** `changed: false` (and no line) when it was muted already. */
  mute(who: Who, id: ChannelId, agent: AgentId, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  unmute(who: Who, id: ChannelId, agent: AgentId, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /** Quiet (or not) the whole channel: only the person speaks while it is. Of who commands the channel; one system line per change, `changed: false` (no line) when it already was. */
  quiet(who: Who, id: ChannelId, on: boolean, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /**
   * The person interrupted these members' turns (requests.ts `interrupt`; the act is for-agents' interrupt-act.ts): one system
   * line that names them, in the record for every member to read and delivered to none (they stopped and wait for her).
   */
  interrupted(who: Who, id: ChannelId, agents: readonly AgentId[], opts?: ActVia): Promise<Outcome<{ line: Line }>>
  /**
   * The person puts a member out of the conversation (only `USER`, v1): its window closes, what waited in the queue for it in the
   * channel is taken out, a poll it held may close without it, and it gets one notice. No line in the record: the `channel`
   * event carries the mark. `muted` is left as it is. `changed: false` when it already was.
   */
  deafen(who: Who, id: ChannelId, agent: AgentId, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean }>>
  /**
   * The person calls it back: a new window from the next line, one notice with the gap (`gap`, never what was said in it), then
   * the results of its polls that closed meanwhile and the requests of the open polls that call it. `changed: false` when it was not out.
   */
  undeafen(who: Who, id: ChannelId, agent: AgentId, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; gap?: string }>>
  /**
   * The person starts a reserved conversation (only `USER`, v1): only she and `heard` hear the channel until it ends. The windows of
   * who is left out close, one line in the record that only who hears sees, and NOTHING delivered (the others learn it when they
   * try to speak, by the refusal `reserved`). Requests of open polls waiting for who is out are taken out of the queue.
   */
  reserve(who: Who, id: ChannelId, heard: readonly AgentId[], opts?: ActVia): Promise<Outcome<{ channel: Channel; line: Line; out: AgentId[] }>>
  /**
   * The person ends it: who was out only because of it hears again from the next line, which says it ended; nothing delivered
   * now, the gap rides on the next delivery each one gets. `changed: false` (no line) when none lasted.
   */
  unreserve(who: Who, id: ChannelId, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /**
   * The person shares the lines `lo..hi` with `agent` (only `USER`, v1): they join its windows (it reads them, and the reactions,
   * votes and amends on them), ONE line in the channel says so, and the speeches among them are delivered to it marked
   * `sharedBy`. One that does not hear now (deafened, out of a reserved conversation) or does not run gets them when it hears and
   * runs again, the gap riding on the first. `delivered`: how many went now.
   */
  share(who: Who, id: ChannelId, agent: AgentId, lo: number, hi: number, opts?: ActVia): Promise<Outcome<{ channel: Channel; line: Line; delivered: number }>>
  close(who: Who, id: ChannelId, opts?: ActVia): Promise<Outcome<{ channel: Channel; line: Line }>>
  reopen(who: Who, id: ChannelId, opts?: ActVia): Promise<Outcome<{ channel: Channel; line: Line }>>
  /**
   * The person's star on a channel (open or closed). Only the person (`USER`); no line, no delivery, no turn: the `channel` event
   * (so every window refreshes its list) and only when it changed.
   */
  star(who: Who, id: ChannelId, on: boolean): Promise<Outcome<{ channel: Channel; changed: boolean }>>
  /**
   * Who commands an open channel (a desk channel too) gives it another name; the title stays. One `rename` line to
   * every member but the one who did it, and the `channel` event. `changed: false` (no line, no event) when it is the same
   * name. `was` is the name it had.
   */
  rename(who: Who, id: ChannelId, name: string, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; was: string; line?: Line }>>
  /**
   * The owner gives an open channel (not a desk's), or the person takes any for herself, a closed one too (`giveRefusal`), to `to`: an agent (it joins in the same act when not a member,
   * out of `removed`; the old owner stays a member) or `USER` (the person takes it). One `owner-changed` line to every
   * member but the one who did it. `changed: false` (no line) when `to` owns it already.
   */
  give(who: Who, id: ChannelId, to: Who, opts?: ActVia): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /** The pane was forgotten: it leaves every channel (the reverse index). Wired to `onSlot('removed')`. */
  forgotten(agent: AgentId, name?: string): Promise<void>
  /** The process runs again: one notice per channel with what it missed. Wired to `onSlot('spawned')`. */
  spawned(agent: AgentId): Promise<void>
  /**
   * The pane's tab has another name (`name`, slotTitle: the same rule `join` names a member by): the member takes it in every
   * channel it is in, one index write, and each channel that changed gets the `channel` event. No line: it is no gesture of
   * the channel. Wired to `onSlot('changed')`.
   */
  renamed(agent: AgentId, name: string): Promise<void>
  /** The display name of `who`: the moderator's setting, or the pane's tab. */
  nameOf(who: Who): string
  /** The desk channel's own gestures (desk-channel.ts calls them). */
  readonly desk: DeskGestures
  /** The gestures of a channel tied to a record of another extension (an effort's channel). */
  readonly linked: LinkedGestures
  /** What the tether itself says in any open channel, a desk channel included. */
  readonly system: SystemGestures
  dispose(): void
}

/**
 * What another extension does to a common channel it keeps tied to a record of its own (an effort's channel, one to one).
 * Channels does not know what the record is: nothing in the channel says so, the record keeps the channel's id. Each gesture
 * runs in the channel's lane, like every gesture; none asks the rules who may (the record locks nothing); each line credits
 * `by`, whoever did the act in the record (the person or an agent's slot). On a desk channel: 'bad-request'.
 */
export interface LinkedGestures {
  /**
   * A common channel `owner` owns and is a member of, created by `by`; a name an open channel has takes the first free `-2`,
   * `-3`… (slugOf). One `create` line; the owner gets its notice.
   */
  open(owner: AgentId, input: { name: string; title: string; by: Who }): Promise<Outcome<{ channel: Channel; line: Line }>>
  /**
   * `owner` owns the channel and joins when not a member (out of `removed`); the old owner stays a member. Line
   * `owner-changed` to every member. `changed: false` (no line) when it owns it already.
   */
  setOwner(id: ChannelId, owner: AgentId, by: Who): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /**
   * The title and the name follow the record: the title with no line (the `channel` event), a new name (slugOf of `name`, a
   * taken one with the first free suffix) with one `rename` line to every member but `by`. `changed: false` when both were so.
   */
  retitle(id: ChannelId, title: string, name: string, by: Who): Promise<Outcome<{ channel: Channel; changed: boolean; was: string; line?: Line }>>
  /**
   * One line spoken by the tether itself (from `tether`, role `system`, a `message`), addressed to `to` and delivered to it alone
   * (the line is in the channel's record for everyone who reads it). `to` must be a member ('not-member'); a closed channel:
   * 'closed'. `by` is who did the act in the record (not shown; the body names them).
   */
  say(id: ChannelId, input: { body: string; to: AgentId; by: Who }): Promise<Outcome<{ line: Line; receipt: LineReceipt }>>
}

/**
 * What the tether says by itself in a channel, for another extension. Unlike `linked`, it works in any open channel (common or
 * desk): the line is the tether's, and no rule of the channel is asked who may.
 */
export interface SystemGestures {
  /**
   * One line spoken by the tether itself (from `tether`, role `system`, a `message`). With `to` (a member: 'not-member') it is
   * addressed to it and delivered to it alone; without, it is only in the channel's record. A closed channel: 'closed'.
   * `by` is who did the act (not shown; the body names them). `forAgent` is text for the delivery to `to` alone (never in the
   * record or the tallies; a merged notice or an agent away loses it); without `to` it is ignored.
   */
  say(id: ChannelId, input: { body: string; to?: AgentId; by: Who; forAgent?: string }): Promise<Outcome<{ line: Line; receipt?: LineReceipt }>>
}

/**
 * What only the desk does to its channel: it skips the rules' 'desk' refusals (a desk channel is never closed or reopened by
 * hand) and joins with by 'desk'. Each runs in the channel's lane, like every gesture. Who calls decides WHEN (desk-channel.ts);
 * these only do. On a channel that is not a desk's: 'bad-request'.
 */
export interface DeskGestures {
  /**
   * Born as `desk_<deskId>` (name and title given, the person its creator) or, when it exists closed, reopened with the same
   * history: renamed by slugOf with a suffix when an open channel took its name meanwhile. `owner` becomes the owner and joins
   * (out of `removed`, it is the person's new act); every pane of `panes` that is an agent and joinsByDesk joins, by 'desk'. One
   * line (`create` or `reopen`); each joiner gets its join notice. An open channel: 'exists'.
   */
  open(deskId: string, input: { name: string; title: string; owner: AgentId; panes: readonly AgentId[] }):
    Promise<Outcome<{ channel: Channel; created: boolean; reopened: boolean; line: Line }>>
  /**
   * The desk has `owner` (another one, or the same given again after it gave the channel up): it owns the channel, joins by
   * 'desk' when not a member (out of `removed`), the old owner stays a member. Line `owner-changed`. `changed: false` (no line)
   * when it owns it already.
   */
  setOwner(id: ChannelId, owner: AgentId): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /** A pane came into the desk: joins by 'desk' when it is an agent and joinsByDesk; `joined: false` (no line) otherwise. */
  enter(id: ChannelId, agent: AgentId): Promise<Outcome<{ channel: Channel; joined: boolean; line?: Line }>>
  /**
   * A pane left the desk: out of `removed` always; out of the channel when it joined by 'desk' and is not the desk's owner (the
   * owner leaves only by its own leave, a removal or the forgotten pane). It gets the line apart.
   */
  exit(id: ChannelId, agent: AgentId): Promise<Outcome<{ channel: Channel; left: boolean; line?: Line }>>
  /** The desk lost its owner or is gone: closed by the person, what waited is cancelled, one `close` line. `changed: false` when closed already. */
  close(id: ChannelId, why: DeskClosedWhy): Promise<Outcome<{ channel: Channel; changed: boolean; line?: Line }>>
  /** The desk was renamed: the title follows (no line, the `channel` event); the name stays. */
  retitle(id: ChannelId, title: string): Promise<Outcome<{ channel: Channel; changed: boolean }>>
  /**
   * An open desk channel from before `nameBy` still had the plain name its desk gave it: it takes `name` (the desk room) with
   * `nameBy: 'desk'`, one `rename` line to the members. The same name only marks it. A closed channel: 'closed', untouched.
   */
  autoName(id: ChannelId, name: string): Promise<Outcome<{ channel: Channel; changed: boolean; was: string; line?: Line }>>
  /** An open desk channel from before `nameBy` has a name that is not the plain one its desk gave it: it is marked `hand` (no line, no event) and the desk never renames it. */
  keepName(id: ChannelId): Promise<Outcome<{ channel: Channel; changed: boolean }>>
}

/** Event `channel`: the channel after a structure change (create, join, leave, remove, mute, unmute, close, reopen, rename, forget). */
export interface ChannelEvent { channel: Channel }
/** Event `line`: a line appended to a channel (never a reaction). */
export interface LineEvent { channelId: ChannelId; room: string; line: Line }
/** Event `reaction`: a reaction line appended (kind 'reaction'); a pane that draws `line` events never sees it as a line. */
export interface ReactionEvent { channelId: ChannelId; room: string; line: Line }
/** Event `read`: read cursors that rose in a channel, batched (only the cursors that moved, each at its newest value). */
export interface ReadEvent { channelId: ChannelId; reads: Array<{ member: AgentId; seq: number }> }
/** How long a raised cursor waits before the event goes (one timer for every channel), and before the index is written. */
export const READ_EVENT_MS = 400
export const READ_FLUSH_MS = 5000
/**
 * Event `poll`: a line of a poll appended (open, vote, close), never a `line` event (isPollLine). `poll` is the open poll after
 * it (absent once closed).
 */
export interface PollEvent { channelId: ChannelId; room: string; line: Line; poll?: OpenPoll }

interface Waiting extends Tally {
  receipt: string
  channel: ChannelId
  /** The seq whose own text this waiting delivery carries: the cursor goes there when the core lets it go. Absent: a merged notice (no text). */
  reads?: number
  /** Reactions rode on the waiting delivery: the member's cursor before them, so a merge carries them again. */
  rideFrom?: number
}

/** The turn edges of one member and the lines between them (2.6). */
interface TurnWatch {
  /** `busySince` of the turn in progress when last seen; absent while idle. */
  busy?: string
  /** When the member last went idle (ms): the end of its previous turn. */
  idle?: number
  /** The latest line that went in (inside or typed) since the last start edge (ms). */
  line?: number
  /** The turn in progress was opened by a line: its start (ms). */
  opened?: number
}

const keyOf = (agent: AgentId, id: ChannelId): string => `${agent} ${id}`

export function createChannels(api: ChannelsApi, store: ChannelStore, clock: PollClock = PROCESS_CLOCK, readClock: PollClock = PROCESS_CLOCK, deskOwners: Pick<DeskOwnerFeed, 'get'> = deskOwnerFeed): Channels {
  const own = new DisposableStore()
  /** The live owner of the channel's desk: one map read, asked only when somebody commands the channel. */
  const deskOwnerOf = (ch: Channel): AgentId | undefined => {
    const fact = ch.desk === undefined ? undefined : deskOwners.get(ch.desk)
    return fact && !fact.ended ? fact.owner : undefined
  }
  /** When this tetherd opened the record: a deadline before it passed while the tether was down. */
  const bootAt = clock.now()
  const moderatorName = (): string => {
    const known = identityOf(api, USER)?.name
    if (known) return known
    const v = api.settings.get<string>(MODERATOR_NAME_KEY)
    return typeof v === 'string' && v.trim() ? v.trim() : MODERATOR_NAME
  }
  const slotOf = (id: AgentId): SlotState | undefined => api.slots.get(id)
  const doing = createDoingBoard((event) => api.events.emit('doing', event satisfies DoingEvent, TO_PERSON))
  const nameOf = (who: Who): string => {
    if (who === USER) return moderatorName()
    const s = slotOf(who)
    if (s) return slotTitle(s)
    const known = isBeingId(who) ? identityOf(api, who)?.name ?? knownBeingName(api, who) : undefined
    if (known) return known
    for (const ch of store.channelsOf(who)) { const m = ch.members[who]; if (m) return m.name }
    return isBeingId(who) ? readableBeingId(who) : who
  }

  // ---- memory (see the header) ----
  const pending = new Map<string, Waiting>()
  const byReceipt = new Map<string, string>()
  const missed = new Map<AgentId, Map<ChannelId, Tally>>()
  const turns = new Map<AgentId, TurnWatch>()
  /** When each (member, channel) last reacted, the last minute only: the rate limit of `react`. */
  const rates = new Map<string, number[]>()

  const lanes = new Map<ChannelId, Promise<unknown>>()
  /** One gesture at a time per channel: the pending check and its delivery never race another line of the same channel. */
  function lane<T>(id: ChannelId, fn: () => Promise<T>): Promise<T> {
    const run = (lanes.get(id) ?? Promise.resolve()).then(fn)
    const settled = run.then(() => {}, () => {})
    lanes.set(id, settled)
    void settled.then(() => { if (lanes.get(id) === settled) lanes.delete(id) })
    return run
  }

  const tallyOf = (line: Line): Tally => {
    const t: Tally = { since: line.seq, at: line.at, messages: 0, notices: 0, speakers: [], fromUser: 0 }
    count(t, line)
    return t
  }
  const digests = new Set<DigestHook>()
  function count(t: Tally, line: Line): void {
    if (line.kind === 'notice') { t.notices++; return }
    t.messages++
    for (const d of digests) {
      try { addCites(t, d.find(line.body)) } catch (e) { api.log(`#${line.seq}: a marca do aviso não foi feita: ${(e as Error).message}`) }
    }
    if (line.from.role === 'moderator') t.fromUser++
    else if (!t.speakers.includes(line.from.name)) t.speakers.push(line.from.name)
  }
  function merge(into: Tally, t: Tally): void {
    if (t.since < into.since) { into.since = t.since; into.at = t.at }
    into.messages += t.messages
    into.notices += t.notices
    into.fromUser += t.fromUser
    for (const s of t.speakers) if (!into.speakers.includes(s)) into.speakers.push(s)
    if (t.cites) addCites(into, t.cites)
  }
  /** `body` of an aggregate notice with the line each hook adds for `agent`; one that fails adds nothing. */
  async function withDigest(agent: AgentId, body: string, t: Tally): Promise<string> {
    if (!t.cites?.length) return body
    const tools = api.delivery.hasTools(agent)
    for (const d of digests) {
      try { const line = await d.note({ agent, cites: t.cites, tools }); if (line) body = `${body}\n${line}` } catch (e) { api.log(`o aviso para ${agent} ficou sem a nota: ${(e as Error).message}`) }
    }
    return body
  }

  /** The room of a message and what it is about: the channel, by its id (a name may change or be of a closed one). */
  const roomOf = (ch: Channel): Pick<DeliveryMessage, 'room' | 'about'> =>
    ({ room: ch.name, about: { kind: 'channel', id: ch.id, open: { ns: 'channels', verb: 'read', args: { canal: ch.id } } } })
  const envelopeOf = (ch: Channel, line: Line, path: 'inside' | 'terminal' | 'wait', tools: boolean): DeliveryMessage => {
    const ref = `${ch.name}#${line.seq}`
    if (line.kind === 'notice') return { kind: 'notice', ...roomOf(ch), from: { ...SYSTEM_FROM }, body: line.body, ref }
    const msg: DeliveryMessage = {
      kind: 'message', ...roomOf(ch), body: withReplyHint(withFiles(line.body, line.files), ch.name, path, tools), ref,
      from: { name: line.from.name, id: line.from.seat, role: deliveryRoleOf(line.from.role) },
    }
    if (line.to?.length) msg.to = line.to
    if (line.replyTo !== undefined) msg.inReplyTo = `${ch.name}#${line.replyTo}`
    if (line.afar) msg.fromAfar = true
    if (line.reserved) msg.reserved = true
    return msg
  }
  const speechEdits = new Set<(s: SpeechOut) => Promise<string>>()
  /** The speech's envelope with what other extensions add for this agent. */
  async function withEdits(agent: AgentId, line: Line, msg: DeliveryMessage, tools: boolean): Promise<DeliveryMessage> {
    if (line.kind === 'message') for (const edit of speechEdits) {
      try { msg.body = await edit({ agent, from: line.from.seat, body: msg.body, tools }) } catch (e) { api.log(`${msg.ref}: a nota para ${agent} não foi feita: ${(e as Error).message}`) }
    }
    return msg
  }
  const noticeOf = (ch: Channel, body: string, ref?: number): DeliveryMessage =>
    ({ kind: 'notice', ...roomOf(ch), from: { ...SYSTEM_FROM }, body, ...(ref !== undefined ? { ref: `${ch.name}#${ref}` } : {}) })

  /** Delivers; a refusal of the core (the slot vanished) is logged and reads as `away`. */
  async function send(agent: AgentId, msg: DeliveryMessage, until?: string): Promise<DeliveryReceipt | undefined> {
    try {
      // The member's own object goes with whatever the channel delivers to it; one that cannot be read never holds the delivery.
      if (msg.about?.kind === 'channel') {
        const mine = await store.readProps(msg.about.id, agent).catch((e: unknown) => { api.log(`#${msg.room ?? '?'}: props de ${agent} ilegível: ${(e as Error).message}`) })
        if (mine?.ok && Object.keys(mine.props).length) msg.props = propsLine(mine.props)
      }
      return await api.delivery.deliver(agent, msg, until ? { until } : undefined)
    } catch (e) {
      api.log(`entrega para ${agent} em #${msg.room ?? '?'} falhou: ${(e as Error).message}`)
      return undefined
    }
  }
  /** Whether the receipt still waits in the core's queue (it may have gone out while the answer came back). */
  const stillWaits = (r: DeliveryReceipt): boolean => r.state === 'queued' && api.delivery.pending(r.slotId).some((p) => p.id === r.id)

  function track(agent: AgentId, id: ChannelId, r: DeliveryReceipt, t: Tally & { rideFrom?: number }, reads?: number): void {
    const key = keyOf(agent, id)
    if (!stillWaits(r)) return
    pending.set(key, { ...t, receipt: r.id, channel: id, ...(reads !== undefined ? { reads } : {}) })
    byReceipt.set(r.id, key)
  }
  function untrack(key: string): Waiting | undefined {
    const w = pending.get(key)
    if (!w) return undefined
    pending.delete(key)
    byReceipt.delete(w.receipt)
    return w
  }
  /** Takes out of the core's queue the line that waited for `agent` in the channel. */
  function cancelWaiting(agent: AgentId, id: ChannelId): void {
    const w = untrack(keyOf(agent, id))
    if (w) api.delivery.cancel(w.receipt)
  }

  /** A being is never away: what is delivered to it is kept for it. */
  const isAway = (agent: AgentId): boolean => {
    if (isBeingId(agent)) return !beingIsThere(api, agent)
    const s = slotOf(agent)
    return !s || !slotIsLive(s)
  }
  /**
   * Whether `who` sees the line `seq` of the channel (rules.ts `visibleTo`): the person (and a being with her power) always; an agent in its open window
   * from memory, else by its closed windows (audience.json, read only then). A line it does not see is, to it, no line at all.
   */
  async function sees(ch: Channel, who: Who, seq: number): Promise<boolean> {
    if (who === USER || visibleTo(who, seq, ch) || hasPersonsPower(api, who)) return true
    // A broadcast's target sees by the line (rules.ts `broadcastSees`): an open round that asked it, else the line itself.
    if (isBroadcast(ch) && !hears(ch, who)) {
      if (Object.hasOwn(book.get(ch.id, seq)?.members ?? {}, who)) return true
      const [l] = await store.peek(ch.id, seq, seq)
      return l?.seq === seq && lineVisibleTo(who, l, ch)
    }
    return visibleTo(who, seq, ch, (await store.audience(ch.id))[who] ?? [])
  }
  /** Whether a line goes to `agent` now: it hears the channel and, a derived line (an edit, a pin), it sees the line it is about. */
  async function reaches(ch: Channel, agent: AgentId, line: Line): Promise<boolean> {
    if (!hears(ch, agent)) return false
    const target = targetOf(line)
    return target === undefined || sees(ch, agent, target)
  }

  function remember(agent: AgentId, id: ChannelId, line: Line): void {
    let per = missed.get(agent)
    if (!per) missed.set(agent, (per = new Map()))
    const t = per.get(id)
    if (t) count(t, line)
    else per.set(id, tallyOf(line))
  }
  function forgetMissed(agent: AgentId, id?: ChannelId): void {
    if (id === undefined) { missed.delete(agent); return }
    const per = missed.get(agent)
    if (!per) return
    per.delete(id)
    if (per.size === 0) missed.delete(agent)
  }

  // ---- the ride: reactions to the member's own lines go along with a delivery it gets anyway (never one of their own) ----
  /** The channel's tail up to `upTo`, read once per fan-out and only when some delivery needs it. */
  const tailOnce = (id: ChannelId, upTo?: number): (() => Promise<Line[]>) => {
    let got: Promise<Line[]> | undefined
    return () => (got ??= store.history(id, upTo === undefined ? undefined : upTo + 1, TAIL_LINES))
  }
  const cursorOf = (ch: Channel, agent: AgentId): number => (Object.hasOwn(ch.members, agent) ? ch.members[agent]!.reactionsSeen ?? 0 : 0)
  /** Puts on `msg` the reactions after `from`; the ride, so `rode` moves the cursor once the delivery went to the core. */
  async function ride(agent: AgentId, msg: DeliveryMessage, from: number, tail: () => Promise<Line[]>): Promise<ReactionRide> {
    const r = reactionRide(await tail(), agent, from)
    if (r.text) msg.reactions = r.text
    return r
  }
  /**
   * The ride went with a delivery the core took (inside, typed or queued): the cursor moves past it, on disk, so a restart
   * never repeats it. A queued one that is merged later rides again on the merged notice (`rideFrom`).
   */
  async function rode(agent: AgentId, ch: Channel, r: ReactionRide): Promise<void> {
    if (!r.text) return
    store.markReactionsSeen(ch.id, agent, r.last)
    store.clearReactionDue(ch.id, agent)
    await store.flush()
  }

  /** A member whose reactions wait for its process: the deadline stays in the index and the clock ignores it. */
  const parked = (ch: Channel, agent: AgentId): boolean => !ch.closed && hears(ch, agent) && isAway(agent)

  /**
   * The member's `reactionDue` passed: what would still ride goes alone, in one notice, the cursor past it. Nothing goes when no
   * reaction that asks for it is left, the channel is closed, or the member does not hear; one that does not run keeps the
   * deadline for `spawned`. Inside the lane.
   */
  async function tellReactions(ch: Channel, agent: AgentId): Promise<void> {
    if (parked(ch, agent)) return
    store.clearReactionDue(ch.id, agent)
    if (!ch.closed && hears(ch, agent)) {
      const lines = await tailOnce(ch.id)()
      const from = cursorOf(ch, agent)
      if (reactionWaits(lines, agent, from)) {
        const got = reactionRide(lines, agent, from)
        const r = await send(agent, noticeOf(ch, reactionNotice(ch.name, got.text!)))
        if (r && r.state !== 'dropped') store.markReactionsSeen(ch.id, agent, got.last)
      }
    }
    await store.flush()
  }

  /**
   * One line to one member, with the rule of one waiting delivery per (member, channel). `tail` given (a message): the
   * reactions to the member's lines ride on it.
   */
  /** The gap a reserved conversation left in what `agent` heard rides on `msg` (once: `gone` drops it after the core took it). */
  function withGap(agent: AgentId, ch: Channel, msg: DeliveryMessage): (() => void) | undefined {
    const g = Object.hasOwn(ch.members, agent) ? ch.members[agent]!.gap : undefined
    if (!g) return undefined
    msg.gap = gapText(g.since, g.until)
    return () => store.clearGap(ch.id, agent)
  }

  /**
   * Delivers what the person shared with `agent` and it was not told yet (`Member.shared`): only while it hears and runs, else it
   * stays owed. The live speeches among the spans (amends folded), at most SHARE_DELIVER_MAX, each marked `sharedBy`; a notice
   * says how many more it reads. The gap a reserved conversation left rides on the first. Returns how many went.
   */
  async function deliverShares(ch: Channel, agent: AgentId): Promise<number> {
    const owed = Object.hasOwn(ch.members, agent) ? ch.members[agent]!.shared : undefined
    const by = (ch.members[agent]?.sharedBy ?? [USER]).map(nameOf).join(', ')
    if (!owed?.length || !hears(ch, agent) || isAway(agent)) return 0
    const tail = (await store.peekTail(ch.id, TAIL_LINES)).lines
    const speeches: Line[] = []
    for (const [lo, hi] of owed) {
      for (const l of foldAmends(await store.peek(ch.id, lo, hi), tail)) if (l.kind === 'message' && l.deletedAt === undefined) speeches.push(l)
    }
    store.clearShared(ch.id, agent)
    await store.flush()
    let sent = 0
    for (const l of speeches.slice(0, SHARE_DELIVER_MAX)) {
      const tools = api.delivery.hasTools(agent)
      const msg = await withEdits(agent, l, envelopeOf(ch, l, api.delivery.routeOf(agent), tools), tools)
      msg.sharedBy = by
      const gone = withGap(agent, ch, msg)
      const r = await send(agent, msg)
      if (!r) break
      if (gone && r.state !== 'dropped') { gone(); await store.flush() }
      sent++
    }
    if (speeches.length > SHARE_DELIVER_MAX) await send(agent, noticeOf(ch, sharedMoreNotice(ch.name, speeches.length - SHARE_DELIVER_MAX)))
    return sent
  }

  /**
   * Delivers what `agent` was owed on return (`Member.owed`): only while it hears and runs, else it stays owed. The return notice
   * with the gap first, then the results of its polls that closed while it was out (the gap riding on the first when there is no
   * notice). Inside the lane. Returns how many went.
   */
  async function deliverOwed(ch: Channel, agent: AgentId): Promise<number> {
    const owed = Object.hasOwn(ch.members, agent) ? ch.members[agent]!.owed : undefined
    if (!owed || !hears(ch, agent) || isAway(agent)) return 0
    store.clearOwed(ch.id, agent)
    let sent = 0
    const g = ch.members[agent]!.gap
    if (owed.notice && g) {
      const gap = gapText(g.since, g.until)
      const body = owed.notice === 'undeafen' ? undeafenedNotice(ch.name, gap, false) : unreservedLine(ch.name, nameOf(owed.by ?? USER))
      if (await send(agent, { ...noticeOf(ch, body), gap })) { store.clearGap(ch.id, agent); sent++ }
    }
    for (const seq of owed.results ?? []) {
      const [l] = await store.peek(ch.id, seq, seq)
      if (l?.seq !== seq || !l.result) continue
      const msg = resultNotice(ch, l, l.result)
      const gone = withGap(agent, ch, msg)
      const r = await send(agent, msg)
      if (r) { gone?.(); sent++ }
    }
    await store.flush()
    return sent
  }

  async function deliverLine(agent: AgentId, ch: Channel, line: Line, tail?: () => Promise<Line[]>, forAgent?: string): Promise<LineReceipt> {
    if (isAway(agent)) { remember(agent, ch.id, line); return 'away' }
    const key = keyOf(agent, ch.id)
    const cursor = cursorOf(ch, agent)
    const w = untrack(key)
    if (w && api.delivery.cancel(w.receipt)) {
      count(w, line)
      const msg = noticeOf(ch, await withDigest(agent, mergedNotice(ch.name, w, api.delivery.routeOf(agent), api.delivery.hasTools(agent)), w), line.seq)
      // What rode on the cancelled delivery rides again, with what came since.
      const from = Math.min(w.rideFrom ?? cursor, cursor)
      const got = tail || w.rideFrom !== undefined ? await ride(agent, msg, from, tail ?? tailOnce(ch.id, line.seq)) : undefined
      if (line.reserved) msg.reserved = true
      const gone = withGap(agent, ch, msg)
      const r = await send(agent, msg)
      if (!r) return 'away'
      if (gone && r.state !== 'dropped') { gone(); await store.flush() }
      const { rideFrom: _was, reads: _text, channel: _ch, receipt: _r, ...tally } = w
      track(agent, ch.id, r, got?.text ? { ...tally, rideFrom: from } : tally)
      if (got && r.state !== 'dropped') await rode(agent, ch, got)
      return receiptState(r)
    }
    const tools = api.delivery.hasTools(agent)
    // `forAgent` goes only into the copy the envelope is made from (before the reply hint), never into the record's line.
    const shown = forAgent ? { ...line, body: `${line.body} ${forAgent}` } : line
    const msg = await withEdits(agent, line, envelopeOf(ch, shown, api.delivery.routeOf(agent), tools), tools)
    const got = tail ? await ride(agent, msg, cursor, tail) : undefined
    const gone = withGap(agent, ch, msg)
    const r = await send(agent, msg)
    if (!r) return 'away'
    if (gone && r.state !== 'dropped') { gone(); await store.flush() }
    track(agent, ch.id, r, got?.text ? { ...tallyOf(line), rideFrom: cursor } : tallyOf(line), line.seq)
    if (reachedPane(r)) noteRead(ch.id, agent, line.seq)
    if (got && r.state !== 'dropped') await rode(agent, ch, got)
    return receiptState(r)
  }
  /** The delivery's text is in the member's pane: inside, or typed and submitted (not left unsent in the box). */
  const reachedPane = (r: DeliveryReceipt): boolean => (r.state === 'inside' || r.state === 'typed') && r.unsent !== true
  const receiptState = (r: DeliveryReceipt): LineReceipt => (r.state === 'dropped' ? 'away' : r.state)

  /** A notice of the tether to the agent it is about; not merged (it is about that agent), nothing when it does not run. */
  async function tell(agent: AgentId, ch: Channel, body: string, line: Line): Promise<void> {
    // Out of the conversation (deafened, or out of a reserved one): nothing of the channel reaches it, not even a notice about
    // itself (deafen and undeafen send their own; one who joins during a reservation learns it at its end, by the gap).
    if (isMember(ch, agent) && !hears(ch, agent)) return
    if (isAway(agent)) {
      // A broadcast's target is never remembered (no return notice, no gap): it waits for the waves.
      if (isBroadcast(ch) && !isMember(ch, agent)) reachLater(ch, line.seq, agent)
      else remember(agent, ch.id, line)
      return
    }
    await send(agent, noticeOf(ch, body, line.seq))
  }

  /**
   * Every agent of the channel but `except` gets the line; `personal` gives some of them their own text instead, and a `null` text gives that
   * one nothing. `audience`: agents that are no members (a broadcast's targets) that get it too, each by its `personal` text.
   */
  async function fanout(ch: Channel, line: Line, except?: AgentId, personal?: ReadonlyMap<AgentId, string | null>, audience?: readonly AgentId[]): Promise<Record<AgentId, LineReceipt>> {
    const out: Record<AgentId, LineReceipt> = {}
    // Reactions ride only on a message (a line that is delivered anyway), never on a notice or a reaction.
    const tail = line.kind === 'message' ? tailOnce(ch.id, line.seq) : undefined
    const who = audience?.length ? [...new Set([...agentsOf(ch), ...audience])] : agentsOf(ch)
    await Promise.all(who.map(async (agent) => {
      if (agent === except) return
      const text = personal?.get(agent)
      if (text === null) return
      if (text !== undefined) { await tell(agent, ch, text, line); return }
      // Only who hears gets it, and a derived line only who sees its target: a merged or a return notice never counts the rest.
      if (!(await reaches(ch, agent, line))) return
      out[agent] = await deliverLine(agent, ch, line, tail)
    }))
    return out
  }

  async function append(ch: Channel, line: NewLine): Promise<Line> {
    const written = await store.append(ch.id, line)
    api.events.emit('line', { channelId: ch.id, room: ch.name, line: written } satisfies LineEvent, TO_PERSON)
    // Who spoke is no longer at what it was doing.
    if (written.kind !== 'notice') doing.set(ch.id, written.from.seat, written.from.name, null)
    return written
  }
  const emitChannel = (ch: Channel): void => {
    doing.keepOnly(ch.id, (member) => !ch.closed && ch.members[member] !== undefined && ch.members[member]!.muted === undefined)
    api.events.emit('channel', { channel: ch } satisfies ChannelEvent, TO_PERSON)
  }
  /** The text of a system line of the person's management from a device: the first sentence says it was from afar. */
  const afarText = (body: string): string => body.replace(/^([^\n]*?)(\.?)(\n|$)/, `$1${AFAR_MARK}$2$3`)
  const notice = (ch: Channel, body: string, type: LineEventType, who?: AgentId, by?: Who, afar?: FromAfar): Promise<Line> =>
    append(ch, {
      kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: afar?.fromAfar === true ? afarText(body) : body,
      event: { type, ...(who !== undefined ? { who } : {}), ...(by !== undefined ? { by } : {}) },
      ...(afar?.fromAfar === true ? { afar: true as const } : {}),
    })
  const ownerEnded = (ch: Channel, agent: AgentId, name: string): Promise<Line> => notice(ch, ownerEndedLine(ch.name, name, moderatorName()), 'owner-ended', agent)

  /** The person speaks in `ch`: she is in it from then on, with no notice (a broadcast holds only its owner). One removed was refused before this. Inside the lane. */
  async function personSpeaks(ch: Channel): Promise<void> {
    if (Object.hasOwn(ch.members, USER) || (isBroadcast(ch) && agentOwnerOf(ch) !== undefined)) return
    const done = await store.join(ch.id, USER, nameOf(USER), 'self')
    if (done.ok && !done.already) emitChannel(ch)
  }

  /** Puts `agent` in the channel's record; a being gets its mark, so its end is heard. */
  async function enter(...args: Parameters<ChannelStore['join']>): ReturnType<ChannelStore['join']> {
    if (isBeingId(args[1])) await markBeing(api, args[1])
    return store.join(...args)
  }

  const isAgent = (id: AgentId): boolean => { if (isBeingId(id)) return beingIsThere(api, id); const s = slotOf(id); return s !== undefined && s.kind !== 'shell' }

  // ---- the read cursor (see the header): batched, one timer per kind for the whole tether ----
  /** The cursors that rose since the last event, per channel (bounded by the members of the channels touched in READ_EVENT_MS). */
  const raised = new Map<ChannelId, Map<AgentId, number>>()
  let readEventTimer: unknown
  let readFlushTimer: unknown
  function emitReads(): void {
    readEventTimer = undefined
    for (const [channelId, per] of raised) api.events.emit('read', { channelId, reads: [...per].map(([member, seq]) => ({ member, seq })) } satisfies ReadEvent, TO_PERSON)
    raised.clear()
  }
  function noteRead(id: ChannelId, agent: AgentId, seq: number): void {
    if (disposed) return
    // A broadcast's target has no cursor in the index: its open rounds up to `seq` are read.
    const bc = store.get(id)
    if (bc && isBroadcast(bc) && !hears(bc, agent)) {
      for (const r of book.ofAgent(agent)) if (r.id === id && r.round.seq <= seq) book.move(id, r.round.seq, agent, 'read')
      return
    }
    if (!store.markRead(id, agent, seq)) return
    const at = store.get(id)?.members[agent]?.readUpTo
    if (at === undefined) return
    let per = raised.get(id)
    if (!per) raised.set(id, (per = new Map()))
    per.set(agent, at)
    readEventTimer ??= readClock.set(emitReads, READ_EVENT_MS)
    readFlushTimer ??= readClock.set(() => {
      readFlushTimer = undefined
      store.flush().catch((e: unknown) => api.log(`canais: índice (leituras): ${(e as Error).message}`))
    }, READ_FLUSH_MS)
  }

  // ---- the done of a turn a line opened (2.6) ----
  /** Follows one state of a watched member: a start edge decides who opened the turn; its end clears a line's `done`. */
  function observe(s: SlotState, w: TurnWatch): void {
    if (s.turn === 'busy') {
      if (!s.busySince || s.busySince === w.busy) return
      const start = Date.parse(s.busySince)
      const line = w.line
      w.busy = s.busySince
      w.line = undefined
      w.opened = undefined
      if (line === undefined) return
      // The turn is hers when she typed after the latest line or since the member went idle (her prompt, even one sent
      // just before a line came in); otherwise the line opened it.
      const typed = api.slots.userTypedAt(s.slotId)
      if (typed === undefined || typed < Math.min(line, w.idle ?? line)) w.opened = start
      return
    }
    w.busy = undefined
    if (s.idleSince) w.idle = Date.parse(s.idleSince)
    const opened = w.opened
    w.opened = undefined
    // `waiting` keeps the turn busy, so only a finished turn gets here; a reset (no `done`) just ends the watch of the turn.
    // The `done` of a commanded pane is in `attentionFor` (routed to its owner).
    if (opened === undefined || (s.attention ?? s.attentionFor?.value) !== 'done') return
    const typed = api.slots.userTypedAt(s.slotId)
    if (typed !== undefined && typed >= opened) return
    try { api.attention.seen(s.slotId) } catch (e) { api.log(`attention.seen ${s.slotId}: ${(e as Error).message}`) }
  }
  own.add(api.delivery.onDidDeliver((r) => {
    const cast = roundReceipts.get(r.id)
    if (cast) {
      roundReceipts.delete(r.id)
      if (r.state === 'inside' || r.state === 'typed') book.move(cast.id, cast.seq, cast.agent, reachedPane(r) ? 'read' : 'delivered')
    }
    const key = byReceipt.get(r.id)
    const waited = key !== undefined && pending.get(key)?.receipt === r.id ? untrack(key) : undefined
    // What waited in the queue and was let go with its own text has been read (a merged notice has no `reads`).
    if (waited?.reads !== undefined && reachedPane(r)) noteRead(waited.channel, r.slotId, waited.reads)
    // What waited went (a pause let go, the pane came back): the person's views read the members again, so "guardada" goes (#46).
    if (waited) { const ch = store.get(waited.channel); if (ch) emitChannel(ch) }
    if (r.unsent || (r.state !== 'inside' && r.state !== 'typed')) return
    const s = slotOf(r.slotId)
    if (!s) return
    let w = turns.get(r.slotId)
    if (w) observe(s, w) // a start edge not seen yet belongs to the window before this line
    else {
      // First line: the turn in progress (if any) is not this line's; the idle clock comes from the slot.
      w = s.turn === 'busy' ? (s.busySince ? { busy: s.busySince } : {}) : (s.idleSince ? { idle: Date.parse(s.idleSince) } : {})
      turns.set(r.slotId, w)
    }
    w.line = Date.now()
  }))
  own.add(api.slots.onState((s) => {
    const w = turns.get(s.slotId)
    if (w) observe(s, w)
    followWoken(s)
    // A turn that started after a round's message reached the target: it is thinking (its open rounds, from the reverse index).
    if (s.turn === 'busy' && s.busySince) {
      const since = Date.parse(s.busySince)
      for (const { id, round } of book.ofAgent(s.slotId)) {
        const m = round.members[s.slotId]!
        if ((m.state === 'delivered' || m.state === 'read') && m.at !== undefined && since >= Date.parse(m.at)) book.move(id, round.seq, s.slotId, 'thinking')
      }
    }
  }))

  const fail = (error: Refusal): { ok: false; error: Refusal } => ({ ok: false, error })

  // ---- broadcasts (see the header) ----
  const isoNow = (): string => new Date(clock.now()).toISOString()
  const book = createRoundBook(store, {
    clock: readClock, now: isoNow, log: (m) => api.log(m),
    changed: (channelId, r) => api.events.emit('round', { channelId, seq: r.seq, counts: { ...r.counts }, ...(r.closed ? { closed: r.closed } : {}) } satisfies RoundEvent, TO_PERSON),
  })
  /** The deliveries of a round still in the core's queue: receipt -> the round and the target (bounded by the open rounds' targets). */
  const roundReceipts = new Map<string, { id: ChannelId; seq: number; agent: AgentId }>()

  // ---- the waves (see the header): the sleeping targets woken a few at a time, each put back as it was ----
  type Prev = 'suspended' | 'asleep'
  /** The rounds waiting to wake targets, in the order they asked: each one's suspended (wave 2) before its hibernated (wave 3). */
  const waves = new Map<string, Record<Prev, AgentId[]>>()
  /** The targets in some wave, with how they slept: one wake per agent, however many rounds wait for it. */
  const sleepers = new Map<AgentId, Prev>()
  /** Targets whose turn came while the person held the pane: not woken, tried again at the next pump. */
  const heldBack = new Map<AgentId, Prev>()
  /** Woken and not back (at most WAKE_CAP): `delivered` once its rounds' lines went, `busy` once a turn started after them. */
  const woken = new Map<AgentId, { prev: Prev; delivered: boolean; busy: boolean; live: boolean }>()
  let pumpArmed = false

  /** How the target sleeps now (the slot's intent, else the desk map), or undefined when it runs or just stopped. */
  function sleepOf(agent: AgentId): Prev | undefined {
    const s = slotOf(agent)
    if (!s || slotIsLive(s)) return undefined
    const d = api.desks?.deskOf(agent)
    const p = d?.panes.find((x) => x.id === agent)
    if (s.want === 'asleep' || d?.asleep === true || p?.asleep === true) return 'asleep'
    if (s.want === 'suspended' || p?.suspended === true) return 'suspended'
    return undefined
  }
  /** The open rounds that still owe `agent` their line (it never got it). */
  const owedRounds = (agent: AgentId): Array<{ id: ChannelId; round: Round }> =>
    book.ofAgent(agent).filter((r) => r.round.members[agent]!.state === 'queued')
  /** Writes `patch` on `agent` in each of its open rounds that `pick` chooses. */
  function markRounds(agent: AgentId, patch: WavePatch, pick: (m: RoundMember) => boolean): void {
    for (const { id, round } of book.ofAgent(agent)) if (pick(round.members[agent]!)) book.mark(id, round.seq, agent, patch)
  }

  /**
   * THE SEAM OF THE WAVES: a target of the round `seq` whose process does not run now. A suspended or hibernated one joins the
   * round's wave (its `prev` on the round); one that only stopped stays `queued` until it runs again. Nothing is remembered for
   * it (no return notice, no gap). A line that is no round (an open round's summary) waits for nothing.
   */
  function reachLater(ch: Channel, seq: number, agent: AgentId): void {
    if (disposed) return
    const round = book.get(ch.id, seq)
    if (!round || !Object.hasOwn(round.members, agent) || woken.has(agent)) return
    const prev = round.members[agent]!.prev ?? sleepOf(agent)
    if (!prev) return
    if (round.members[agent]!.prev !== prev) book.mark(ch.id, seq, agent, { prev })
    if (sleepers.has(agent) || heldBack.has(agent)) return
    const key = `${ch.id} ${seq}`
    let wave = waves.get(key)
    if (!wave) waves.set(key, (wave = { suspended: [], asleep: [] }))
    wave[prev].push(agent)
    sleepers.set(agent, prev)
    schedulePump()
  }

  /** One pump per tick: every target a round's fan-out queued is in its wave before the first one is woken. */
  function schedulePump(): void {
    if (pumpArmed || disposed) return
    pumpArmed = true
    queueMicrotask(() => { pumpArmed = false; pump() })
  }
  /** The next sleeper in wave order, out of its wave. */
  function nextSleeper(): AgentId | undefined {
    for (const [key, wave] of waves) {
      for (const list of [wave.suspended, wave.asleep]) {
        while (list.length) {
          const agent = list.shift()!
          if (sleepers.has(agent)) return agent
        }
      }
      waves.delete(key)
    }
    return undefined
  }
  /**
   * Wakes sleepers while fewer than WAKE_CAP are woken and not back: the held ones first (their turn came already). The `woke`
   * marks of the whole batch go to disk in ONE write before any of them starts.
   */
  function pump(): void {
    if (disposed) return
    const batch: AgentId[] = []
    for (const [agent, prev] of [...heldBack]) {
      if (woken.size >= WAKE_CAP) break
      if (!owedRounds(agent).length || !sleepOf(agent)) { heldBack.delete(agent); continue }
      if (!api.slots.userFree(agent)) continue
      heldBack.delete(agent)
      if (wake(agent, prev)) batch.push(agent)
    }
    while (woken.size < WAKE_CAP) {
      const agent = nextSleeper()
      if (agent === undefined) break
      const prev = sleepers.get(agent)!
      sleepers.delete(agent)
      if (wake(agent, prev)) batch.push(agent)
    }
    if (!batch.length) return
    void book.flush().then(() => Promise.all(batch.map((agent) => api.slots.start(agent).catch((e: unknown) => {
      api.log(`canais: acordar ${agent} para o broadcast falhou: ${(e as Error).message}`)
      putBack(agent)
    }))))
  }
  /** Takes the target into the woken (its rounds marked `waking`); whether it is to be started. */
  function wake(agent: AgentId, prev: Prev): boolean {
    if (!owedRounds(agent).length || !sleepOf(agent)) return false // it came back on its own, or nothing is owed any more
    if (!api.slots.userFree(agent)) {
      heldBack.set(agent, prev)
      markRounds(agent, { why: 'with-user' }, (m) => m.state === 'queued')
      return false
    }
    woken.set(agent, { prev, delivered: false, busy: false, live: false })
    markRounds(agent, { prev, woke: true, wake: 'waking', why: undefined }, (m) => m.state === 'queued')
    return true
  }
  /** The woken target goes back to sleep as it was (`slots.sleep`, no app); its rounds say `back`; the next sleeper is woken. */
  function putBack(agent: AgentId): void {
    const w = woken.get(agent)
    if (!w) return
    woken.delete(agent)
    markRounds(agent, { wake: 'back' }, (m) => m.wake === 'waking')
    void api.slots.sleep(agent, w.prev).catch((e: unknown) => {
      // Refused (the person took the pane, or marked it "Não suspender"): it stays awake, and its rounds say so.
      api.log(`canais: devolver ${agent} ao sono (${w.prev}) recusado: ${(e as Error).message}`)
      markRounds(agent, { wake: undefined }, (m) => m.wake === 'back')
    })
    schedulePump()
  }
  /**
   * The target runs again (`spawned`): the ORIGINAL lines of its open rounds that never reached it go now (the owner's message, a
   * poll's request), never a notice. Out of any wave; a woken one with nothing left goes back at once.
   */
  async function reachReturned(agent: AgentId): Promise<void> {
    sleepers.delete(agent)
    heldBack.delete(agent)
    const w = woken.get(agent)
    const owed = owedRounds(agent)
    if (w) { w.delivered = true; w.live = true }
    if (!owed.length) { if (w) putBack(agent); return }
    await Promise.all(owed.map(({ id, round }) => lane(id, async () => {
      const c = store.get(id)
      if (!c || !book.get(id, round.seq)) return
      if (round.kind === 'poll') {
        const p = openPolls(c).find((x) => x.seq === round.seq)
        if (p) await ask(c, p, [agent])
        return
      }
      const [l] = await store.peek(id, round.seq, round.seq)
      if (l?.seq === round.seq) await castTo(c, l, agent)
    })))
  }
  /** A state of a woken target: back to sleep on the busy -> idle edge after its lines; a start that died gives the slot back. */
  function followWoken(s: SlotState): void {
    const w = woken.get(s.slotId)
    if (!w) return
    if (slotIsLive(s)) {
      w.live = true
      if (!w.delivered) return
      if (s.turn === 'busy') w.busy = true
      else if (w.busy) putBack(s.slotId)
      return
    }
    // It was up and stopped (an error, an exit, the person): the waves let it go and give it its intent back.
    if (w.live) putBack(s.slotId)
  }
  /**
   * The round closes: a woken target that is idle and owed nothing else goes back now (a busy one at its idle edge); a target
   * still waiting for its wave and owed nothing else leaves the wave. Before the round is written, so it is written `back`.
   */
  function wavesAtClose(id: ChannelId, round: Round): void {
    waves.delete(`${id} ${round.seq}`)
    for (const agent of Object.keys(round.members)) {
      const others = owedRounds(agent).some((r) => !(r.id === id && r.round.seq === round.seq))
      if (others) continue
      sleepers.delete(agent)
      heldBack.delete(agent)
      const w = woken.get(agent)
      const s = slotOf(agent)
      if (w && w.live && s?.turn !== 'busy') putBack(agent)
    }
  }
  /**
   * After a restart: a target woken and not back (`waking` on disk) goes back to sleep; a sleeper still owed its line joins
   * its round's wave again.
   */
  function resumeWaves(): void {
    for (const c of store.channels()) {
      if (!isBroadcast(c)) continue
      for (const round of book.openOf(c.id)) {
        for (const [agent, m] of Object.entries(round.members)) {
          if (m.woke && m.wake === 'waking' && m.prev) {
            if (woken.has(agent)) continue
            woken.set(agent, { prev: m.prev, delivered: true, busy: false, live: true })
            putBack(agent)
          } else if (m.state === 'queued' && !m.woke && isAway(agent)) reachLater(c, round.seq, agent)
        }
      }
    }
  }

  /** A target's delivery: queued, it waits for `onDidDeliver`; handed to the pane, the round moves now. */
  function roundReceipt(id: ChannelId, seq: number, agent: AgentId, r: DeliveryReceipt): void {
    if (r.state === 'queued') { roundReceipts.set(r.id, { id, seq, agent }); return }
    if (r.state === 'inside' || r.state === 'typed') book.move(id, seq, agent, reachedPane(r) ? 'read' : 'delivered')
  }

  /** Every agent pane with its name, desk and state: ONE enumeration of the slots and one of the desk map, per message. */
  function agentFacts(): AgentFacts[] {
    const where = new Map<string, { desk: DeskMapDesk; pane: DeskMapPane }>()
    for (const d of api.desks?.map()?.desks ?? []) for (const p of d.panes) if (p.type === 'terminal') where.set(p.id, { desk: d, pane: p })
    return api.slots.list().filter((s) => s.kind !== 'shell').map((s) => {
      const w = where.get(s.slotId)
      const state: TargetState | undefined = w?.desk.asleep || w?.pane.asleep || s.want === 'asleep' ? 'asleep'
        : w?.pane.suspended || s.want === 'suspended' ? 'suspended' : slotIsLive(s) ? 'live' : undefined
      return { id: s.slotId, name: slotTitle(s), ...(w ? { desk: { id: w.desk.id, name: w.desk.name } } : {}), ...(state ? { state } : {}) }
    })
  }

  /** The agents of every earlier round `from` names, together; the first entry that cannot be read refuses the whole. */
  async function fromSet(ch: Channel, from: TargetFrom | readonly TargetFrom[]): Promise<Set<AgentId> | Refusal> {
    const all = new Set<AgentId>()
    for (const one of [from].flat()) {
      const got = await fromOne(ch, one)
      if (typeof got === 'string') return got
      for (const id of got) all.add(id)
    }
    return all
  }

  /** The agents of an earlier round of the channel that `from` picks (a poll's voters of options, who replied or not, who received it). */
  async function fromOne(ch: Channel, from: TargetFrom): Promise<Set<AgentId> | Refusal> {
    const out = new Set<AgentId>()
    const add = (id: Who): void => { if (id !== USER) out.add(id) }
    const pick = from.options !== undefined || from.replied === true || from.notReplied === true || from.received === true
    // Who a poll reached is in its round, not in the poll.
    const addReceived = async (): Promise<boolean> => {
      if (!from.received) return true
      const round = await book.load(ch.id, from.seq)
      if (round) for (const id of receivedOf(round)) add(id)
      return round !== undefined
    }
    const p = ch.polls?.[String(from.seq)]
    if (p) {
      const called = p.to.map((t) => t.id)
      for (const [id, v] of Object.entries(p.votes)) if (!pick || from.replied || from.options?.includes(v.option)) add(id)
      if (!pick || from.notReplied) for (const id of called) if (!Object.hasOwn(p.votes, id)) add(id)
      return await addReceived() ? out : 'unknown-round'
    }
    const closedAt = ch.pollsClosed?.find((c) => c.poll === from.seq)?.line
    if (closedAt !== undefined) {
      const [l] = await store.peek(ch.id, closedAt, closedAt)
      if (l?.seq !== closedAt || !l.result) return 'unknown-round'
      for (const t of l.result.tally) if (!pick || from.replied || from.options?.includes(t.option)) for (const v of t.voters) add(v.id)
      if (!pick || from.notReplied) for (const m of l.result.missing) add(m.id)
      return await addReceived() ? out : 'unknown-round'
    }
    const round = await book.load(ch.id, from.seq)
    if (!round) return 'unknown-round'
    if (from.options !== undefined) return 'bad-request'
    if (!pick || from.replied) for (const id of repliedOf(round, true)) add(id)
    if (!pick || from.notReplied) for (const id of repliedOf(round, false)) add(id)
    if (from.received) for (const id of receivedOf(round)) add(id)
    return out
  }

  /** The agent ids `raw` reaches in the broadcast, resolved now, and the spec the line keeps (its default states written in); never its author nor the owner. */
  async function resolveIds(ch: Channel, raw: unknown, who: Who): Promise<{ ids: AgentId[]; spec: BroadcastTarget } | Refusal> {
    if (raw === undefined) return 'no-target'
    const parsed = parseTarget(raw)
    if (parsed === 'bad-request') return parsed
    const spec = withDefaultStates(parsed)
    const from = spec.from ? await fromSet(ch, spec.from) : undefined
    if (typeof from === 'string') return from
    const owner = agentOwnerOf(ch)
    const ids = resolveTarget(spec, isBeingId(who) ? agentFacts().filter((a) => api.reach?.sees(who, { kind: 'pane', id: a.id }) === true) : agentFacts(), from).filter((a) => a !== who && a !== owner)
    return ids.length ? { ids, spec } : 'nobody-targeted'
  }

  /** The owner's line to one target: its text as written and how to reply; nothing remembered when it does not run. */
  async function castTo(ch: Channel, line: Line, agent: AgentId): Promise<LineReceipt> {
    if (isAway(agent)) { reachLater(ch, line.seq, agent); return 'away' }
    const route = api.delivery.routeOf(agent)
    const tools = api.delivery.hasTools(agent)
    const msg = envelopeOf(ch, line, route, tools)
    msg.body = withBroadcastHint(withFiles(line.body, line.files), ch.name, line.seq, { quick: line.quick === true, open: line.mode === 'open', tools })
    const r = await send(agent, await withEdits(agent, line, msg, tools))
    if (!r || r.state === 'dropped') return 'away'
    roundReceipt(ch.id, line.seq, agent, r)
    return receiptState(r)
  }

  /**
   * Closes the open round `seq`: written and out of memory; what of it still waits in the queue is cancelled (a closed round asks
   * nobody); in the open mode, each target gets the others' replies in ONE summary (one line in the record). Inside the lane.
   */
  async function closeRound(ch: Channel, seq: number, by: RoundClosedBy, poll?: OpenPoll): Promise<Round | undefined> {
    const open = book.get(ch.id, seq)
    if (open) wavesAtClose(ch.id, open)
    const round = await book.close(ch.id, seq, by)
    if (!round) return undefined
    for (const [receipt, c] of roundReceipts) if (c.id === ch.id && c.seq === seq) { roundReceipts.delete(receipt); if (round.kind === 'message') api.delivery.cancel(receipt) }
    if (round.mode === 'open' && (round.kind === 'message' || poll !== undefined)) {
      const replies: Array<{ agent: AgentId; name: string; body: string }> = []
      // A poll's round: the replies are the targets' votes (the option, and the reason when there is one).
      if (poll) for (const [agent, v] of Object.entries(poll.votes)) if (Object.hasOwn(round.members, agent)) replies.push({ agent, name: v.name, body: `${poll.options[v.option - 1] ?? String(v.option)}${v.reason ? ` — ${v.reason}` : ''}` })
      if (round.kind === 'message') for (const [agent, m] of Object.entries(round.members)) {
        for (const r of m.replies ?? []) {
          const [l] = await store.peek(ch.id, r, r)
          if (l?.seq === r && l.kind === 'message' && l.deletedAt === undefined) replies.push({ agent, name: l.from.name, body: withFiles(l.body, l.files) })
        }
      }
      const ids = Object.keys(round.members)
      const line = await append(ch, {
        kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: roundSummaryText(ch.name, seq, replies),
        event: { type: 'round-close' }, round: { seq }, target: { ids },
      })
      const personal = new Map(ids.map((a) => [a, roundSummaryText(ch.name, seq, replies.filter((r) => r.agent !== a))]))
      await fanout(ch, line, undefined, personal, ids)
    }
    return round
  }

  // ---- polls: lines of their own, the open ones in the index, ONE clock for every channel ----
  // No line of a poll is a `line` event (the event is `poll`); only the request and the result are delivered (see the header).
  let clockTimer: unknown
  let clockAt: number | undefined
  let disposed = false

  const personOf = (who: Who): PollPerson => ({ id: who, name: nameOf(who) })
  /** Whom the act is recorded as: the agent that did it with the person's power, else `who`. Who may do it is asked of `who`. */
  const authorOf = (who: Who, act?: ActVia): PollPerson =>
    act?.by ? { id: act.by.id, name: (isBeingId(act.by.id) ? identityOf(api, act.by.id)?.name : undefined) ?? act.by.name } : personOf(who)
  /** `who` (by its seat) as the author of a line: who it is goes written with what it says. */
  const speaking = (who: PollPerson, ch: Channel): LineFrom => {
    const user = identityOf(api, who.id)
    return { ...(user ? { type: user.type } : {}), id: user?.id ?? who.id, name: who.name, role: speakerRoleOf(who.id, ch), seat: who.id }
  }
  /** Whom the lines of an act leave out: the agent that did it; the person is no member. */
  const speakerOf = (author: PollPerson): AgentId | undefined => (author.id === USER ? undefined : author.id)
  /** The `by` of a member that `author` put in. */
  const joinerOf = (author: PollPerson, agent: AgentId): Who | 'self' | 'user' => (author.id === agent ? 'self' : author.id === USER ? 'user' : author.id)
  const pollEvent = (ch: Channel, line: Line, poll?: OpenPoll): void => {
    api.events.emit('poll', { channelId: ch.id, room: ch.name, line, ...(poll ? { poll } : {}) } satisfies PollEvent, TO_PERSON)
  }
  /** The pane is on a sleeping desk (or sleeps itself). */
  const asleep = (agent: AgentId): boolean => {
    const d = api.desks?.deskOf(agent)
    return d !== undefined && (d.asleep === true || d.panes.some((p) => p.id === agent && p.asleep === true))
  }
  /** Why an agent does not hear now, or undefined when it does (inside, or a terminal an agent holds). */
  const deafWhy = (agent: AgentId): Deaf | undefined => {
    if (isAway(agent)) return asleep(agent) ? 'asleep' : 'stopped'
    return api.delivery.routeOf(agent) === 'wait' ? 'with-user' : undefined
  }
  const missingWhy = (id: Who): PollMissingWhy => (id === USER ? 'no-answer' : deafWhy(id) ?? 'no-answer')

  /** The request of `p` as `agent` gets it: the question (and how to vote, when typed); the poll's parts are attributes. */
  const requestOf = (ch: Channel, p: OpenPoll, agent: AgentId): DeliveryMessage => ({
    kind: 'request', ...roomOf(ch), ref: `${ch.name}#${p.seq}`,
    from: { name: p.author.name, id: p.author.id, role: deliveryRoleOf(speakerRoleOf(p.author.id, ch)) },
    body: withVoteHint(p.question, ch.name, p.seq, api.delivery.routeOf(agent), api.delivery.hasTools(agent)),
    poll: { poll: p.type, options: numberedOptions(p.options), closes: clockText(p.closesAt, clock.now()) },
    ...(p.afar ? { fromAfar: true } : {}),
  })
  /**
   * Hands the request of the open poll `p` to each of `agents` still owed it and running, then writes who got it (`asked`)
   * in one index write. A called that does not run is left for `spawned`. Inside the lane.
   */
  async function ask(ch: Channel, p: OpenPoll, agents: readonly AgentId[]): Promise<void> {
    if (Date.parse(p.closesAt) <= clock.now()) return
    const asked: Record<AgentId, string> = {}
    const cast = isBroadcast(ch)
    await Promise.all(agents.map(async (agent) => {
      if (!owesRequest(ch, p, agent)) return
      if (isAway(agent)) { if (cast) reachLater(ch, p.seq, agent); return }
      if (!cast && !hears(ch, agent)) return
      const r = await send(agent, requestOf(ch, p, agent), p.closesAt)
      if (r && r.state !== 'dropped') {
        asked[agent] = r.id
        if (cast) roundReceipt(ch.id, p.seq, agent, r)
      }
    }))
    if (Object.keys(asked).length) await store.setAsked(ch.id, p.seq, asked)
  }

  /**
   * Closes the open poll `p`: the result notice (a line delivered to no one), the index, the event; what of its requests still
   * waits in the queue is cancelled, and its author (an agent) gets the result, once. Inside the lane.
   */
  async function closePoll(ch: Channel, p: OpenPoll, how: Pick<PollResult, 'by' | 'closer' | 'away'>, afar?: FromAfar): Promise<PollClosed> {
    const result = pollResult(ch, p, how, missingWhy)
    const text = pollResultText(ch.name, result)
    const line = await store.append(ch.id, {
      kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: afar?.fromAfar === true ? afarText(text) : text,
      event: { type: 'poll-close', ...(how.closer ? { by: how.closer.id } : {}) }, result,
      ...(afar?.fromAfar === true ? { afar: true as const } : {}),
    })
    await store.closePoll(ch.id, p.seq, line.seq)
    pollEvent(ch, line)
    for (const receipt of Object.values(p.asked ?? {})) api.delivery.cancel(receipt)
    // The author who closed it has the result in the verb's answer: a delivery would only open one more turn.
    // Only to an author that hears the channel now: the votes came while it was there, or they are not its to see.
    // A deafened author gets it when it hears again (`undeafen`), kept in its `deafened.results`.
    if (p.author.id !== USER && how.closer?.id !== p.author.id) {
      if (isDeafened(ch, p.author.id)) await store.holdResult(ch.id, p.author.id, line.seq)
      // Out of a reserved conversation: held the same way, delivered when the reservation ends.
      else if (isMember(ch, p.author.id) && !hears(ch, p.author.id)) await store.holdResult(ch.id, p.author.id, line.seq)
      else if (hears(ch, p.author.id) && await sees(ch, p.author.id, p.seq)) await send(p.author.id, resultNotice(ch, line, result))
    }
    // A broadcast's poll is a round too: it closes with the poll.
    if (isBroadcast(ch)) await closeRound(ch, p.seq, 'poll', p)
    return { line, result }
  }
  /** The result notice of a closed poll as its author gets it: the close line's text, the poll's parts as attributes. */
  const resultNotice = (ch: Channel, line: Line, result: PollResult): DeliveryMessage => ({
    kind: 'notice', ...roomOf(ch), from: { ...SYSTEM_FROM }, body: line.body, ref: `${ch.name}#${line.seq}`,
    poll: { poll: `${ch.name}#${result.poll}`, closedBy: result.by, tally: tallyText(result.tally) },
  })
  /** The open polls of `ch` all of whose still called voted close (one called left). Inside the lane. */
  async function settlePolls(ch: Channel): Promise<void> {
    let closed = false
    for (const p of openPolls(ch)) if (allVoted(ch, p)) { await closePoll(ch, p, { by: 'all-voted' }); closed = true }
    if (closed) arm()
  }
  /** The channel closes: every open poll closes with it. Inside the lane. */
  async function closeAllPolls(ch: Channel, by: PollClosedBy = 'channel-closed'): Promise<void> {
    const open = openPolls(ch)
    for (const p of open) await closePoll(ch, p, { by })
    if (open.length) arm()
  }
  /** Why the seq is not an open poll: a poll that closed, or no poll at all. Inside the lane. */
  async function notOpen(id: ChannelId, seq: number, who: Who = USER): Promise<{ ok: false; error: Refusal }> {
    if (!Number.isInteger(seq) || seq < 1 || seq > await store.lastSeq(id)) return fail('unknown-poll')
    const ch = store.get(id)
    if (ch && !(await sees(ch, who, seq))) return fail('unknown-poll')
    const [l] = await store.since(id, seq - 1, 1)
    return fail(l?.seq === seq && l.kind === 'poll' ? 'poll-closed' : 'unknown-poll')
  }

  /**
   * Points the one clock at the nearest deadline of every channel (or disarms it). It reads the index, bounded by channels x
   * (POLLS_OPEN_PER_CHANNEL + members), only when a poll or a round opens or closes and when the clock rings, never per line.
   */
  function arm(): void {
    if (disposed) return
    const next = [nextPollDeadline(store.channels()), book.nextDeadline(), nextReactionDue(store.channels(), parked)].filter((t) => t !== undefined)
    point(next.length ? Math.min(...next) : undefined)
  }
  function point(at: number | undefined): void {
    if (disposed) return
    if (at === clockAt && (at === undefined) === (clockTimer === undefined)) return
    if (clockTimer !== undefined) clock.clear(clockTimer)
    clockTimer = undefined
    clockAt = at
    if (at === undefined) return
    clockTimer = clock.set(() => {
      clockTimer = undefined
      clockAt = undefined
      void due().catch((e: unknown) => api.log(`canais: prazo das enquetes e reações: ${(e as Error).message}`))
    }, Math.min(Math.max(0, at - clock.now()), MAX_DELAY_MS))
  }
  const reactionEnded = (m: Member | undefined): boolean => m?.reactionDue !== undefined && Date.parse(m.reactionDue) <= clock.now()
  /**
   * The clock rang: every poll whose deadline passed closes by `timeout` (`away` when it passed before this tetherd opened), and
   * the reactions whose wait ended go to their authors.
   */
  async function due(): Promise<void> {
    const now = clock.now()
    await Promise.all(store.channels().filter((ch) => openPolls(ch).some((p) => Date.parse(p.closesAt) <= now)).map((ch) => lane(ch.id, async () => {
      for (const p of openPolls(ch)) {
        const at = Date.parse(p.closesAt)
        if (at <= clock.now()) await closePoll(ch, p, { by: 'timeout', ...(at < bootAt ? { away: true } : {}) })
      }
    })))
    // The rounds of the broadcasts whose deadline passed (a poll's round closed with its poll above).
    await Promise.all(store.channels().filter((ch) => isBroadcast(ch) && book.openOf(ch.id).some((r) => Date.parse(r.closesAt) <= now)).map((ch) => lane(ch.id, async () => {
      for (const r of book.openOf(ch.id)) if (Date.parse(r.closesAt) <= clock.now()) await closeRound(ch, r.seq, 'timeout')
    })))
    const owed = (ch: Channel): AgentId[] => agentsOf(ch).filter((a) => reactionEnded(ch.members[a]) && !parked(ch, a))
    await Promise.all(store.channels().filter((ch) => owed(ch).length).map((ch) => lane(ch.id, async () => {
      for (const agent of owed(ch)) await tellReactions(ch, agent)
    })))
    arm()
  }

  // ---- the desk channel (DeskGestures) ----
  /** The desk channel `id`, or the refusal. Inside the lane. */
  const deskChannel = (id: ChannelId): Channel | { ok: false; error: Refusal } => {
    const ch = store.get(id)
    if (!ch) return fail('unknown-channel')
    return isDeskChannel(ch) ? ch : fail('bad-request')
  }
  const refused = (v: Channel | { ok: false; error: Refusal }): v is { ok: false; error: Refusal } => 'ok' in v
  /**
   * The join notice of each joiner, for the fan-out of the line that brought them. A joiner that is not the desk's owner and has
   * no path inside gets nothing (`null`): joining by the desk is automatic, and a typed notice (now, or queued and typed once
   * the pane is held and up) opens a turn of its own in a pane the owner commands, right next to the owner's brief, whose answer
   * then becomes the pane's last answer. The route, not who holds the pane now: a pane just opened is joined before it is held
   * and alive. The first speech that reaches it carries the reply hint. The owner is still told: it learns it has the room.
   */
  const joinNotices = (ch: Channel, joined: readonly AgentId[]): Map<AgentId, string | null> =>
    new Map(joined.map((a) => {
      const route = api.delivery.routeOf(a)
      const owner = ch.owner.kind === 'agent' && ch.owner.id === a
      return [a, !owner && route !== 'inside' ? null : joinedNotice(ch.name, DESK_JOINER, agentsOf(ch).filter((m) => m !== a).map(nameOf), route, api.delivery.hasTools(a), nameOf(a), false, isBeingId(a))]
    }))
  /** Joins `agent` by 'desk' in the store; whether it is new. Inside the lane. */
  async function deskJoin(ch: Channel, agent: AgentId): Promise<boolean> {
    const done = await enter(ch.id, agent, nameOf(agent), 'desk')
    if (!done.ok || done.already) return false
    forgetMissed(agent, ch.id)
    return true
  }

  const desk: DeskGestures = {
    open(deskId, input) {
      const id = deskChannelId(deskId)
      return lane(id, async () => {
        if (!isAgent(input.owner)) return fail('unknown-agent')
        let ch = store.get(id)
        let was: string | undefined
        const created = ch === undefined
        if (!ch) {
          const made = await store.create({ name: input.name, title: input.title, owner: { kind: 'user' }, createdBy: USER, desk: deskId })
          if (!made.ok) return made
          ch = made.channel
        } else {
          if (!isDeskChannel(ch)) return fail('bad-request')
          if (!ch.closed) return fail('exists')
          if (store.findOpen(ch.name)) {
            was = ch.name
            const renamed = await store.rename(id, slugOf(ch.name, store.openNames()))
            if (!renamed.ok) return renamed
          }
          const reopened = await store.reopen(id)
          if (!reopened.ok) return reopened
          await store.setTitle(id, input.title)
        }
        await store.setOwner(id, { kind: 'agent', id: input.owner, name: nameOf(input.owner) })
        const joined: AgentId[] = []
        if (await deskJoin(ch, input.owner)) joined.push(input.owner)
        for (const a of input.panes) if (a !== input.owner && isAgent(a) && joinsByDesk(ch, a) && await deskJoin(ch, a)) joined.push(a)
        const owner = nameOf(input.owner)
        const line = created
          ? await notice(ch, deskCreatedLine(ch.name, owner), 'create', input.owner)
          : await notice(ch, deskReopenedLine(ch.name, owner, was), 'reopen', input.owner)
        emitChannel(ch)
        await fanout(ch, line, undefined, joinNotices(ch, joined))
        return { ok: true as const, channel: ch, created, reopened: !created, line }
      })
    },

    setOwner(id, owner) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        if (!isAgent(owner)) return fail('unknown-agent')
        if (ch.owner.kind === 'agent' && ch.owner.id === owner && !ch.ownerEnded && isMember(ch, owner)) return { ok: true as const, channel: ch, changed: false }
        await store.setOwner(id, { kind: 'agent', id: owner, name: nameOf(owner) })
        const joined = await deskJoin(ch, owner)
        const line = await notice(ch, ownerChangedLine(ch.name, nameOf(owner)), 'owner-changed', owner)
        emitChannel(ch)
        await fanout(ch, line, undefined, joinNotices(ch, joined ? [owner] : []))
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    enter(id, agent) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        if (!isAgent(agent) || !joinsByDesk(ch, agent) || !(await deskJoin(ch, agent))) return { ok: true as const, channel: ch, joined: false }
        const line = await notice(ch, joinedLine(ch.name, nameOf(agent)), 'join', agent)
        emitChannel(ch)
        await fanout(ch, line, undefined, joinNotices(ch, [agent]))
        return { ok: true as const, channel: ch, joined: true, line }
      })
    },

    exit(id, agent) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        const cleared = await store.clearRemoved(id, agent)
        if (!cleared.ok) return cleared
        const isOwner = ch.owner.kind === 'agent' && ch.owner.id === agent
        if (isOwner || ch.members[agent]?.by !== 'desk' || !isMember(ch, agent)) {
          if (cleared.changed) emitChannel(ch)
          return { ok: true as const, channel: ch, left: false }
        }
        const name = nameOf(agent)
        const done = await store.leave(id, agent)
        if (!done.ok) return done
        cancelWaiting(agent, id)
        forgetMissed(agent, id)
        const line = await notice(ch, leftLine(ch.name, name), 'leave', agent)
        emitChannel(ch)
        // No longer a member: the desk took it out, so it is told apart.
        if (!ch.closed && !isAway(agent)) await send(agent, noticeOf(ch, line.body, line.seq))
        await fanout(ch, line)
        return { ok: true as const, channel: ch, left: true, line }
      })
    },

    close(id, why) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        const done = await store.close(id, USER)
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false }
        for (const agent of agentsOf(ch)) { cancelWaiting(agent, id); forgetMissed(agent, id) }
        await closeAllPolls(ch)
        const line = await notice(ch, deskClosedLine(ch.name, why), 'close', undefined, USER)
        emitChannel(ch)
        await fanout(ch, line)
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    retitle(id, title) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        const done = await store.setTitle(id, title)
        if (!done.ok) return done
        if (done.changed) emitChannel(ch)
        return { ok: true as const, channel: ch, changed: done.changed }
      })
    },

    autoName(id, name) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        const was = ch.name
        const done = await store.rename(id, name, 'desk')
        if (!done.ok) return done
        if (!done.changed) {
          const marked = await store.setNameBy(id, 'desk')
          return marked.ok ? { ok: true as const, channel: ch, changed: false, was } : marked
        }
        const line = await notice(ch, deskRenamedLine(was, ch.name), 'rename')
        emitChannel(ch)
        await fanout(ch, line)
        return { ok: true as const, channel: ch, changed: true, was, line }
      })
    },

    keepName(id) {
      return lane(id, async () => {
        const ch = deskChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        const done = await store.setNameBy(id, 'hand')
        if (!done.ok) return done
        return { ok: true as const, channel: ch, changed: done.changed }
      })
    },
  }

  /** The common channel `id` a record keeps, or the refusal (a desk channel is the desk's). Inside the lane. */
  const linkedChannel = (id: ChannelId): Channel | { ok: false; error: Refusal } => {
    const ch = store.get(id)
    if (!ch) return fail('unknown-channel')
    return isDeskChannel(ch) ? fail('bad-request') : ch
  }
  /** The join notice of an agent a linked gesture brought in; `by` absent when it did the act itself. */
  const linkedJoinNotice = (ch: Channel, agent: AgentId, by: Who, byName = nameOf(by)): string =>
    joinedNotice(ch.name, by === agent ? undefined : byName, agentsOf(ch).filter((m) => m !== agent).map(nameOf), api.delivery.routeOf(agent), api.delivery.hasTools(agent), nameOf(agent), false, isBeingId(agent))

  const linked: LinkedGestures = {
    async open(owner, input) {
      if (!isAgent(owner)) return fail('unknown-agent')
      const made = await store.create({
        name: slugOf(input.name, store.openNames()), title: input.title,
        owner: { kind: 'agent', id: owner, name: nameOf(owner) }, createdBy: input.by,
      })
      if (!made.ok) return made
      const ch = made.channel
      return lane(ch.id, async () => {
        const line = await notice(ch, createdLine(ch.name, nameOf(input.by)), 'create', owner, input.by)
        emitChannel(ch)
        await tell(owner, ch, input.by === owner ? createdNotice(ch.name, nameOf(owner)) : linkedJoinNotice(ch, owner, input.by), line)
        return { ok: true as const, channel: ch, line }
      })
    },

    setOwner(id, owner, by) {
      return lane(id, async () => {
        const ch = linkedChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        if (!isAgent(owner)) return fail('unknown-agent')
        if (ch.owner.kind === 'agent' && ch.owner.id === owner && !ch.ownerEnded && isMember(ch, owner)) return { ok: true as const, channel: ch, changed: false }
        await store.setOwner(id, { kind: 'agent', id: owner, name: nameOf(owner) })
        const joined = await enter(id, owner, nameOf(owner), by === owner ? 'self' : by)
        if (!joined.ok) return joined
        if (!joined.already) forgetMissed(owner, id)
        const line = await notice(ch, ownerChangedLine(ch.name, nameOf(owner)), 'owner-changed', owner, by)
        emitChannel(ch)
        await fanout(ch, line, undefined, joined.already ? undefined : new Map([[owner, linkedJoinNotice(ch, owner, by)]]))
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    retitle(id, title, name, by) {
      return lane(id, async () => {
        const ch = linkedChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        const was = ch.name
        const titled = await store.setTitle(id, title)
        if (!titled.ok) return titled
        const open = store.openNames()
        const want = slugOf(name, { has: (n) => n !== was && open.has(n) })
        let line: Line | undefined
        if (want !== was) {
          const done = await store.rename(id, want)
          if (!done.ok) return done
          line = await notice(ch, renamedLine(was, ch.name, nameOf(by)), 'rename', undefined, by)
        }
        if (!titled.changed && !line) return { ok: true as const, channel: ch, changed: false, was }
        emitChannel(ch)
        if (line) await fanout(ch, line, by === USER ? undefined : by)
        return { ok: true as const, channel: ch, changed: true, was, ...(line ? { line } : {}) }
      })
    },

    say(id, input) {
      return lane(id, async () => {
        const ch = linkedChannel(id)
        if (refused(ch)) return ch
        if (ch.closed) return fail('closed')
        if (typeof input.body !== 'string' || input.body.trim() === '') return fail('bad-request')
        if (!isMember(ch, input.to)) return fail('not-member')
        const out = outOf(ch, input.to)
        if (out) return fail(out)
        const line = await append(ch, { kind: 'message', from: { ...SYSTEM_LINE_FROM }, body: input.body, to: [nameOf(input.to)] })
        const receipt = await deliverLine(input.to, ch, line)
        return { ok: true as const, line, receipt }
      })
    },
  }

  const system: SystemGestures = {
    say(id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        if (ch.closed) return fail('closed')
        if (typeof input.body !== 'string' || input.body.trim() === '') return fail('bad-request')
        const to = input.to
        if (to !== undefined) {
          if (!isMember(ch, to)) return fail('not-member')
          const out = outOf(ch, to)
          if (out) return fail(out)
        }
        const line = await append(ch, { kind: 'message', from: { ...SYSTEM_LINE_FROM }, body: input.body, ...(to !== undefined ? { to: [nameOf(to)] } : {}) })
        if (to === undefined) return { ok: true as const, line }
        return { ok: true as const, line, receipt: await deliverLine(to, ch, line, undefined, input.forAgent) }
      })
    },
  }

  /**
   * `say` in a broadcast (P8b). Its author (the person, the owner) opens a round: the line carries the target resolved now and goes
   * to those agents alone. Anyone else speaks only as the reply (`replyTo`) to an open round that asked it, and the reply goes to
   * the agent owner alone (the person reads the record). Inside the lane.
   */
  async function castSay(who: Who, ch: Channel, input: SayInput): Promise<Outcome<{ line: Line; receipts: Record<AgentId, LineReceipt> }> & { file?: string }> {
    const author = isBroadcastAuthor(who, ch)
    let cast: { ids: AgentId[]; spec: BroadcastTarget } | undefined
    let round: Round | undefined
    if (author) {
      const refusal = broadcastSayRefusal(who, ch, false)
      if (refusal) return fail(refusal)
      if (input.mode !== undefined && input.mode !== 'closed' && input.mode !== 'open') return fail('bad-request')
      if (input.replyTo !== undefined) {
        const r = input.replyTo
        if (!Number.isInteger(r) || r < 1 || r > await store.lastSeq(ch.id)) return fail('unknown-line')
      }
      const got = await resolveIds(ch, input.target, who)
      if (typeof got === 'string') return fail(got)
      cast = got
    } else {
      if (ch.closed) return fail('closed')
      if (input.target !== undefined || input.quick !== undefined || input.mode !== undefined) return fail('not-owner')
      round = input.replyTo !== undefined ? book.get(ch.id, input.replyTo) : undefined
      const refusal = broadcastSayRefusal(who, ch, round !== undefined && round.kind === 'message' && Object.hasOwn(round.members, who))
      if (refusal) return fail(refusal)
    }
    const sources = input.files ?? []
    const stored = sources.length ? await storeFiles(store.filesDir(ch.id), sources, undefined, { fromAfar: input.fromAfar === true }) : undefined
    if (stored && !stored.ok) return { ok: false as const, error: stored.error, file: stored.file }
    const files = stored?.ok ? stored.files : []
    const owner = agentOwnerOf(ch)
    if (who === USER) await personSpeaks(ch)
    const line = await append(ch, {
      ...(files.length ? { files } : {}),
      kind: 'message', from: speaking(personOf(who), ch), body: input.body,
      ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
      ...(input.fromAfar === true ? { afar: true as const } : {}),
      ...(cast
        ? { target: { ids: cast.ids, spec: cast.spec }, ...(input.quick === true ? { quick: true as const } : {}), ...(input.mode === 'open' ? { mode: 'open' as const } : {}) }
        : { to: [nameOf(owner ?? USER)] }),
    })
    const receipts: Record<AgentId, LineReceipt> = {}
    if (cast) {
      const targets = cast.ids
      await book.open(ch.id, newRound({
        seq: line.seq, kind: 'message', author: who, mode: input.mode === 'open' ? 'open' : 'closed', quick: input.quick === true,
        openedAt: isoNow(), closesAt: new Date(clock.now() + ROUND_TIMEOUT_DEFAULT_MS).toISOString(), targets: targets.map((a) => ({ id: a, name: nameOf(a) })),
      }))
      arm()
      await Promise.all(targets.map(async (a) => { receipts[a] = await castTo(ch, line, a) }))
    } else {
      book.move(ch.id, round!.seq, who, 'replied', line.seq)
      if (owner !== undefined && owner !== who) receipts[owner] = await deliverLine(owner, ch, line)
    }
    return { ok: true as const, line, receipts }
  }

  const channels: Channels = {
    store,
    doing,
    onDigest: (hook) => { digests.add(hook); return () => { digests.delete(hook) } },
    onSpeechOut: (edit) => { speechEdits.add(edit); return () => { speechEdits.delete(edit) } },
    noteRead,
    nameOf,
    desk,
    linked,
    system,

    async create(who, input) {
      if (who !== USER && !isAgent(who)) return fail('unknown-agent')
      if (input.kind !== undefined && input.kind !== 'broadcast') return fail('bad-request')
      const owner = who === USER ? { kind: 'user' as const } : { kind: 'agent' as const, id: who, name: nameOf(who) }
      const author = authorOf(who, input)
      const made = await store.create({ name: input.name, ...(input.title !== undefined ? { title: input.title } : {}), owner, createdBy: author.id, ...(input.kind ? { kind: input.kind } : {}) })
      if (!made.ok) return made
      const ch = made.channel
      return lane(ch.id, async () => {
        const line = await notice(ch, createdLine(ch.name, author.name), 'create', who === USER ? undefined : who, author.id, input)
        emitChannel(ch)
        if (who !== USER) await tell(who, ch, createdNotice(ch.name, nameOf(who)), line)
        return { ok: true as const, channel: ch, line }
      })
    },

    say(who, id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const sources = input.files ?? []
        if (typeof input.body !== 'string' || (input.body.trim() === '' && sources.length === 0)) return fail('bad-request')
        if (isBroadcast(ch)) return castSay(who, ch, input)
        if (input.target !== undefined || input.quick !== undefined || input.mode !== undefined) return fail('bad-request')
        const refusal = sayRefusal(who, ch)
        if (refusal) return fail(refusal)
        // The person said it to the audience her screen showed: if who hears changed since, she sees the new one first.
        if (who === USER && input.audRev !== undefined && input.audRev !== (ch.audRev ?? 0)) return fail('audience-changed')
        // An agent answers only a line it sees: one it does not, like one that does not exist, is `unknown-line`.
        if (who !== USER && input.replyTo !== undefined) {
          const r = input.replyTo
          if (!Number.isInteger(r) || r < 1 || r > await store.lastSeq(id) || !(await sees(ch, who, r))) return fail('unknown-line')
        }
        // The files are checked again here (never trusting the screen) and copied before the line: a line never names a missing file.
        const stored = sources.length ? await storeFiles(store.filesDir(ch.id), sources, undefined, { fromAfar: input.fromAfar === true }) : undefined
        if (stored && !stored.ok) return { ok: false as const, error: stored.error, file: stored.file }
        const files = stored?.ok ? stored.files : []
        if (who === USER) await personSpeaks(ch)
        const line = await append(ch, {
          ...(files.length ? { files } : {}),
          kind: 'message', from: speaking(personOf(who), ch), body: input.body,
          ...(input.to?.length ? { to: [...input.to] } : {}), ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
          ...(input.fromAfar === true ? { afar: true as const } : {}),
          ...(ch.reserved ? { reserved: true as const } : {}),
        })
        const receipts = await fanout(ch, line, who === USER ? undefined : who)
        return { ok: true as const, line, receipts }
      })
    },

    react(who, id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        // Who may react comes first, so a stranger learns `not-member` and nothing about the line. A broadcast's target reacts
        // only on the open round that asked it (P8b: it does not speak unasked).
        const asTarget = isBroadcast(ch) && !isBroadcastAuthor(who, ch)
        const first = asTarget ? (ch.closed ? 'closed' : Object.hasOwn(book.get(id, input.seq)?.members ?? {}, who) ? undefined : 'broadcast-not-asked') : reactRefusal(who, ch)
        if (first) return fail(first)
        const reaction = parseReaction(input.reaction)
        if (!reaction) return fail('bad-reaction')
        const muted = asTarget ? undefined : reactRefusal(who, ch, reaction)
        if (muted) return fail(muted)
        // A line the reactor does not see answers as one that does not exist, before anything else is said of it.
        if (!Number.isInteger(input.seq) || input.seq < 1 || !(await sees(ch, who, input.seq))) return fail('unknown-line')
        const last = await store.lastSeq(id)
        if (input.seq > last) return fail('unknown-line')
        if (input.seq <= last - REACTION_WINDOW) return fail('too-old')
        // The message and every line after it: the reactions to it can only be among them (it is in the window).
        const lines = await store.since(id, input.seq - 1, REACTION_WINDOW + 1)
        const target = lines[0]
        if (!target || target.seq !== input.seq) return fail('unknown-line')
        if (target.kind !== 'message') return fail('not-a-message')
        const by = authorOf(who, input)
        const tallies = sumReactions(lines).get(input.seq) ?? []
        const key = reactionKey(reaction.emoji)
        const mine = tallies.some((t) => reactionKey(t.emoji) === key && t.by.some((b) => b.id === by.id))
        const op = input.remove === true ? 'remove' as const : 'add' as const
        if ((op === 'add') === mine) return { ok: true as const, changed: false, reaction }
        if (op === 'add') {
          const capped = reactionLimit(tallies, by.id, reaction)
          if (capped) return fail(capped)
        }
        const now = Date.now()
        const rateKey = keyOf(by.id, id)
        const recent = (rates.get(rateKey) ?? []).filter((t) => now - t < 60_000)
        if (recent.length >= REACTIONS_PER_MINUTE) { rates.set(rateKey, recent); return fail('slow-down') }
        recent.push(now)
        rates.set(rateKey, recent)
        // A line of its own: no fan-out, no `line` event. The index changes only to arm the wait of the speech's author.
        const line = await store.append(id, {
          kind: 'reaction', from: speaking(by, ch), body: '',
          react: { seq: input.seq, emoji: reaction.emoji, op },
        })
        api.events.emit('reaction', { channelId: id, room: ch.name, line } satisfies ReactionEvent, TO_PERSON)
        const delay = op === 'add' ? reactionNoticeDelay(reaction.name) : undefined
        const author = target.from.seat
        // A being has no turn to protect: a reaction that asks for a notice is told at once.
        if (delay !== undefined && author !== by.id && isBeingId(author)) await tellReactions(ch, author)
        else if (delay !== undefined && author !== by.id && isMember(ch, author)) {
          const at = clock.now() + delay
          if (store.armReaction(id, author, new Date(at).toISOString())) {
            await store.flush()
            // Only an earlier deadline re-points the clock: no scan per reaction.
            if (clockAt === undefined || at < clockAt) point(at)
          }
        }
        return { ok: true as const, changed: true, reaction, line }
      })
    },

    amend(who, id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        if (ch.closed) return fail('closed')
        if (!Number.isInteger(input.seq) || input.seq < 1 || !(await sees(ch, who, input.seq))) return fail('unknown-line')
        const last = await store.lastSeq(id)
        if (input.seq > last) return fail('unknown-line')
        if (input.seq <= last - AMEND_WINDOW) return fail('too-old')
        // The speech (as the reads fold it: its latest text, deleted or not) and every line after it.
        const lines = await store.since(id, input.seq - 1, AMEND_WINDOW + 1)
        const target = lines[0]
        if (!target || target.seq !== input.seq) return fail('unknown-line')
        if (target.kind !== 'message') return fail('not-a-message')
        const op = input.remove === true ? 'delete' as const : 'edit' as const
        const author = authorOf(who, input)
        // The reads fold the edits of the person and of beings only (store.ts `folded`).
        if (author.id !== USER && !isBeingId(author.id)) return fail('not-own')
        const refusal = amendRefusal(op, who, ch, target, lines, author.id)
        if (refusal) return fail(refusal)
        if (op === 'edit') {
          if (typeof input.body !== 'string' || (input.body.trim() === '' && !target.files?.length)) return fail('bad-request')
          if (input.body === target.body) return { ok: true as const, changed: false, target }
        }
        const line = await append(ch, {
          kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: op === 'edit' ? editedLine(author.name, input.seq) : deletedLine(author.name, input.seq),
          event: { type: op, by: author.id }, amend: { seq: input.seq, ...(op === 'edit' ? { body: input.body! } : {}) },
        })
        if (op === 'delete' && ch.pins?.includes(input.seq)) await store.setPinned(id, input.seq, false)
        await fanout(ch, line, speakerOf(author))
        return { ok: true as const, changed: true, line, target }
      })
    },

    pin(who, id, seq, on, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        if (!Number.isInteger(seq) || seq < 1 || seq > await store.lastSeq(id) || !(await sees(ch, who, seq))) return fail('unknown-line')
        const [target] = await store.peek(id, seq, seq)
        if (!target || target.seq !== seq) return fail('unknown-line')
        const author = authorOf(who, opts)
        const refusal = pinRefusal(on ? 'pin' : 'unpin', who, ch, target, author.id)
        if (refusal) return fail(refusal)
        const set = await store.setPinned(id, seq, on)
        if (!set.ok) return set
        const line = await append(ch, {
          kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: on ? pinnedLine(author.name, seq) : unpinnedLine(author.name, seq),
          event: { type: on ? 'pin' : 'unpin', by: author.id }, pin: { seq },
        })
        await fanout(ch, line, speakerOf(author))
        return { ok: true as const, line, channel: ch }
      })
    },

    poll(who, id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const now = clock.now()
        const author = authorOf(who, input)
        const rateKey = `${keyOf(author.id, id)} poll`
        const recent = (rates.get(rateKey) ?? []).filter((t) => now - t < 3_600_000)
        rates.set(rateKey, recent)
        // A broadcast's poll: only its author opens one, with a target in place of `to` (resolved once, now).
        let cast: { ids: AgentId[]; spec: BroadcastTarget } | undefined
        if (isBroadcast(ch)) {
          if (!isBroadcastAuthor(who, ch)) return fail(ch.closed ? 'closed' : 'not-owner')
          if (input.to?.length) return fail('bad-request')
          if (input.mode !== undefined && input.mode !== 'closed' && input.mode !== 'open') return fail('bad-request')
        } else if (input.target !== undefined || input.mode !== undefined) return fail('bad-request')
        // A being with the person's power is not bound by what the owner took from her: it opens as itself.
        const refusal = pollOpenRefusal(personBarred(ch) ? author.id : who, ch, recent.length)
        if (refusal) return fail(refusal)
        if (isBroadcast(ch)) {
          const got = await resolveIds(ch, input.target, author.id)
          if (typeof got === 'string') return fail(got)
          cast = got
        }
        const question = typeof input.question === 'string' ? oneLine(input.question) : ''
        if (question === '') return fail('bad-request')
        if (question.length > POLL_QUESTION_MAX) return fail('too-long')
        const kind = pollOptions(input.options)
        if (typeof kind === 'string') return fail(kind)
        const timeout = input.timeoutMs ?? POLL_TIMEOUT_DEFAULT_MS
        if (!Number.isFinite(timeout) || timeout < POLL_TIMEOUT_MIN_MS || timeout > POLL_TIMEOUT_MAX_MS) return fail('bad-request')
        if (input.to?.some((w) => (w === USER ? isRemoved(ch, USER) : !isMember(ch, w)))) return fail('bad-request')
        // One out of the conversation is never called: naming it is refused, and the default leaves it out.
        const outCalled = input.to?.map((w) => outOf(ch, w)).find((o) => o !== undefined)
        if (outCalled) return fail(outCalled)
        // The author is never called; by default every agent member that hears but the author, the person only when named.
        const called = cast ? cast.ids : [...new Set(input.to?.length ? input.to : agentsOf(ch).filter((m) => hears(ch, m)))].filter((w) => w !== author.id || w === USER)
        if (called.length === 0) return fail('nobody-called')
        recent.push(now)
        const spec = { ...kind, question, to: called.map(personOf), closesAt: new Date(now + timeout).toISOString() }
        if (author.id === USER) await personSpeaks(ch)
        const line = await store.append(id, { kind: 'poll', from: speaking(author, ch), body: '', poll: spec, ...(input.fromAfar === true ? { afar: true as const } : {}), ...(cast ? { target: cast, ...(input.mode === 'open' ? { mode: 'open' as const } : {}) } : {}) })
        const poll: OpenPoll = { ...spec, seq: line.seq, author, votes: {}, ...(input.fromAfar === true ? { afar: true as const } : {}) }
        await store.openPoll(id, poll)
        if (cast) await book.open(id, newRound({ seq: line.seq, kind: 'poll', author: author.id, mode: input.mode === 'open' ? 'open' : 'closed', openedAt: isoNow(), closesAt: spec.closesAt, targets: spec.to.filter((t) => t.id !== USER).map((t) => ({ id: t.id, name: t.name })) }))
        pollEvent(ch, line, poll)
        arm()
        const deaf = spec.to.flatMap((t) => { const why = t.id === USER ? undefined : deafWhy(t.id); return why ? [{ ...t, why }] : [] })
        await ask(ch, poll, spec.to.map((t) => t.id))
        return { ok: true as const, line, poll, deaf }
      })
    },

    vote(who, id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        if (ch.closed) return fail('closed')
        // Out of the conversation: it votes on nothing (and learns nothing of the poll asked about).
        const out = who === USER && isRemoved(ch, USER) ? 'removed' : outOf(ch, who)
        if (out) return fail(out)
        const p = ch.polls?.[String(input.poll)]
        if (!p) return notOpen(id, input.poll, who)
        // A poll the voter does not see is, to it, no poll at all (never `not-called`, which would say one is open there).
        if (!(await sees(ch, who, p.seq))) return fail('unknown-poll')
        if (!isCalled(ch, p, who)) return fail('not-called')
        const option = parseVoteOption(p.options, input.vote)
        if (option === undefined) return fail('bad-option')
        const reason = typeof input.reason === 'string' && oneLine(input.reason) !== '' ? oneLine(input.reason) : undefined
        if (reason !== undefined && reason.length > POLL_REASON_MAX) return fail('too-long')
        const prev = p.votes[who]
        if (prev && prev.option === option && prev.reason === reason) return { ok: true as const, changed: false, option, poll: p }
        if (prev && (p.changes?.[who] ?? 0) >= POLL_VOTE_CHANGES) return fail('slow-down')
        const line = await store.append(id, {
          kind: 'vote', from: speaking(personOf(who), ch), body: '',
          vote: { poll: p.seq, option, ...(reason !== undefined ? { reason } : {}) },
        })
        await store.setVote(id, p.seq, who, { option, ...(reason !== undefined ? { reason } : {}), at: line.at, name: nameOf(who) }, prev !== undefined)
        if (who !== USER && isBroadcast(ch)) book.move(id, p.seq, who, 'replied')
        pollEvent(ch, line, p)
        if (!allVoted(ch, p)) return { ok: true as const, changed: true, option, poll: p, line }
        const closed = await closePoll(ch, p, { by: 'all-voted' })
        arm()
        return { ok: true as const, changed: true, option, poll: p, line, closed }
      })
    },

    pollClose(who, id, seq, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const out = outOf(ch, who)
        if (out) return fail(out)
        const p = ch.polls?.[String(seq)]
        if (!p) return notOpen(id, seq, who)
        if (!(await sees(ch, who, p.seq))) return fail('unknown-poll')
        const closer = authorOf(who, opts)
        if (!mayClosePoll(who, ch, p, closer.id)) return fail('not-author')
        const closed = await closePoll(ch, p, { by: 'author', closer }, opts)
        arm()
        return { ok: true as const, ...closed }
      })
    },

    pollClock: () => ({ armed: clockTimer !== undefined, ...(clockAt !== undefined ? { at: clockAt } : {}) }),

    round(who, id, input) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        if (!isBroadcast(ch)) return fail('bad-request')
        if (!isBroadcastAuthor(who, ch)) return fail('not-owner')
        if (!Number.isInteger(input.seq) || input.seq < 1) return fail('unknown-round')
        let round = await book.load(id, input.seq)
        if (!round) return fail('unknown-round')
        if (input.close === true && !round.closed) {
          round = (await closeRound(ch, input.seq, 'owner')) ?? round
          // A poll's round: its poll closes with it, by its author's hand.
          const p = ch.polls?.[String(input.seq)]
          if (p) await closePoll(ch, p, { by: 'author', closer: authorOf(who, input) })
          arm()
        }
        const { members: _targets, ...head } = round
        return { ok: true as const, round: head, open: round.closed === undefined, page: roundPage(round, input) }
      })
    },

    join(who, id, agent, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const target = agent ?? who
        // The person enters by speaking or by owning; only one that was removed is put back, by herself or by who commands the channel.
        if (target === USER ? !isRemoved(ch, USER) : !isAgent(target)) return fail(target === USER ? 'bad-request' : 'unknown-agent')
        // A broadcast has no members to join: each message picks whom it reaches.
        if (isBroadcast(ch)) return fail('broadcast')
        const refusal = joinRefusal(who, ch, target, deskOwnerOf(ch))
        if (refusal) return fail(refusal)
        const author = authorOf(who, opts)
        const done = await enter(id, target, nameOf(target), joinerOf(author, target))
        if (!done.ok) return done
        if (done.already) return { ok: true as const, channel: ch, already: true }
        forgetMissed(target, id)
        const line = await notice(ch, joinedLine(ch.name, nameOf(target)), 'join', target, author.id, opts)
        emitChannel(ch)
        // Nothing is delivered to the person: the line is on her screen.
        if (target === USER) { await fanout(ch, line, speakerOf(author)); return { ok: true as const, channel: ch, already: false, line } }
        const members = agentsOf(ch).filter((m) => m !== target).map(nameOf)
        const text = joinedNotice(ch.name, author.id === target ? undefined : author.name, members, api.delivery.routeOf(target), api.delivery.hasTools(target), nameOf(target), opts?.fromAfar === true, isBeingId(target))
        await fanout(ch, line, undefined, new Map([[target, text]]))
        return { ok: true as const, channel: ch, already: false, line }
      })
    },

    leave(agent, id) {
      return lane(id, async () => {
        const name = nameOf(agent)
        const done = await store.leave(id, agent)
        if (!done.ok) return done
        const ch = done.channel
        cancelWaiting(agent, id)
        forgetMissed(agent, id)
        const line = await notice(ch, leftLine(ch.name, name), 'leave', agent, agent)
        if (done.endedOwner) await ownerEnded(ch, agent, name)
        emitChannel(ch)
        await fanout(ch, line)
        await settlePolls(ch)
        return { ok: true as const, channel: ch, line }
      })
    },

    remove(who, id, agent, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const may = moderateRefusal(who, ch, deskOwnerOf(ch)) ?? silenceRefusal(who, agent, ch)
        if (may) return fail(may)
        const author = authorOf(who, opts)
        const name = nameOf(agent)
        const done = await store.remove(id, agent, author.id)
        if (!done.ok) return done
        cancelWaiting(agent, id)
        forgetMissed(agent, id)
        const line = await notice(ch, removedLine(ch.name, name, author.name), 'remove', agent, author.id, opts)
        if (done.endedOwner) await ownerEnded(ch, agent, name)
        emitChannel(ch)
        // The removed one is no longer a member: it gets its own notice apart from the fan-out (the person, the line).
        if (agent !== USER && !isAway(agent)) await send(agent, noticeOf(ch, removedNotice(ch.name, author.name, opts?.fromAfar === true), line.seq))
        await fanout(ch, line)
        await settlePolls(ch)
        return { ok: true as const, channel: ch, line }
      })
    },

    mute(who, id, agent, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const may = moderateRefusal(who, ch, deskOwnerOf(ch)) ?? silenceRefusal(who, agent, ch)
        if (may) return fail(may)
        const author = authorOf(who, opts)
        const done = await store.mute(id, agent, author.id)
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false }
        const line = await notice(ch, mutedLine(ch.name, nameOf(agent), author.name), 'mute', agent, author.id, opts)
        emitChannel(ch)
        // P9: the line is in the conversation for everyone; the notice goes to the one muted (the person has the line).
        if (agent !== USER) await tell(agent, ch, mutedNotice(ch.name, author.name, opts?.fromAfar === true), line)
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    interrupted(who, id, agents, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        if (ch.closed) return fail('closed')
        if (agents.length === 0) return fail('bad-request')
        const author = authorOf(who, opts)
        const line = await notice(ch, interruptedLine(author.name, agents.map(nameOf)), 'interrupt', undefined, author.id, opts)
        return { ok: true as const, line }
      })
    },

    quiet(who, id, on, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const may = moderateRefusal(who, ch, deskOwnerOf(ch))
        if (may) return fail(may)
        const author = authorOf(who, opts)
        const done = await store.setQuiet(id, on, author.id)
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false }
        const line = await notice(ch, on ? quietLine(ch.name, author.name) : unquietLine(ch.name), on ? 'quiet' : 'unquiet', undefined, author.id, opts)
        emitChannel(ch)
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    unmute(who, id, agent, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const may = moderateRefusal(who, ch, deskOwnerOf(ch)) ?? personRefusal(agent, ch)
        if (may) return fail(may)
        const done = await store.unmute(id, agent)
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false }
        const line = await notice(ch, unmutedLine(ch.name, nameOf(agent)), 'unmute', agent, authorOf(who, opts).id, opts)
        emitChannel(ch)
        if (agent !== USER) await tell(agent, ch, unmutedNotice(ch.name, opts?.fromAfar === true), line)
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    deafen(who, id, agent, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = deafenRefusal(who, ch, agent)
        if (refusal) return fail(refusal)
        const done = await store.deafen(id, agent, authorOf(who, opts).id)
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false }
        // What waited in the queue for it here goes: the line (or merged notice) and the requests of the open polls. A request
        // taken out leaves `asked`, so it is asked again if the poll is still open when it hears.
        cancelWaiting(agent, id)
        const unasked = openPolls(ch).filter((p) => { const r = p.asked?.[agent]; return r !== undefined && api.delivery.cancel(r) }).map((p) => p.seq)
        if (unasked.length) await store.unask(id, agent, unasked)
        emitChannel(ch)
        // A poll that waited only for it closes now.
        await settlePolls(ch)
        if (!isAway(agent)) await send(agent, noticeOf(ch, deafenedNotice(ch.name, opts?.fromAfar === true)))
        return { ok: true as const, channel: ch, changed: true }
      })
    },

    undeafen(who, id, agent, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = deafenRefusal(who, ch, agent)
        if (refusal) return fail(refusal)
        const done = await store.undeafen(id, agent)
        if (!done.ok) return done
        if (!done.changed || !done.was) return { ok: true as const, channel: ch, changed: false }
        emitChannel(ch)
        const gap = gapText(done.was.since, new Date())
        // First the gap (the next delivery it gets says it), then what it is owed: its polls' results, the open polls' requests.
        if (isAway(agent)) {
          // Its pane is stopped: the notice and the results it held wait in what it is owed, until it runs again (`spawned`).
          await store.owe(id, agent, { notice: 'undeafen', results: done.was.results ?? [], gap: { since: done.was.since, until: new Date().toISOString() } })
        } else {
          await send(agent, { ...noticeOf(ch, undeafenedNotice(ch.name, gap, opts?.fromAfar === true)), gap })
          for (const seq of done.was.results ?? []) {
            const [l] = await store.peek(id, seq, seq)
            if (l?.seq === seq && l.result) await send(agent, resultNotice(ch, l, l.result))
          }
        }
        for (const p of openPolls(ch)) await ask(ch, p, [agent])
        await deliverShares(ch, agent)
        return { ok: true as const, channel: ch, changed: true, gap }
      })
    },

    reserve(who, id, heard, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const wanted = [...new Set(heard)]
        const refusal = reserveRefusal(who, ch, wanted)
        if (refusal) return fail(refusal)
        const author = authorOf(who, opts)
        const done = await store.reserve(id, wanted, author.id)
        if (!done.ok) return done
        // Requests of open polls that waited in the queue for who is out go (it is asked again when it hears).
        for (const agent of done.out) {
          const unasked = openPolls(ch).filter((p) => { const r = p.asked?.[agent]; return r !== undefined && api.delivery.cancel(r) }).map((p) => p.seq)
          if (unasked.length) await store.unask(id, agent, unasked)
        }
        // After the windows closed: only who hears sees the line. Nothing is delivered (decision 5: no notice going in).
        const line = await append(ch, {
          kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: reservedLine(ch.name, moderatorName(), ch.reserved!.heard.map(nameOf), author.id === USER ? undefined : author.name),
          event: { type: 'reserve', by: author.id }, reserved: true,
        })
        emitChannel(ch)
        // A poll that waited only for who is out closes now (as when one is deafened).
        await settlePolls(ch)
        return { ok: true as const, channel: ch, line, out: done.out }
      })
    },

    unreserve(who, id, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = audienceRefusal(who)
        if (refusal) return fail(refusal)
        const done = await store.unreserve(id)
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false }
        // Every member sees this line (the windows reopened at it); nothing is delivered now: the gap rides on the next delivery.
        const author = authorOf(who, opts)
        const line = await notice(ch, unreservedLine(ch.name, author.name), 'unreserve', undefined, author.id)
        emitChannel(ch)
        for (const p of openPolls(ch)) await ask(ch, p, done.back)
        // One whose pane is stopped gets its return notice when it runs again; the others get what they are owed (the results
        // of their polls) now, and what was shared with them meanwhile, the gap riding on the first.
        for (const agent of done.back) if (isAway(agent)) await store.owe(id, agent, { notice: 'unreserve', by: author.id })
        for (const agent of done.back) { await deliverOwed(ch, agent); await deliverShares(ch, agent) }
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    share(who, id, agent, lo, hi, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = shareRefusal(who, ch, agent, lo, hi, await store.lastSeq(id))
        if (refusal) return fail(refusal)
        const author = authorOf(who, opts)
        const done = await store.share(id, agent, lo, hi, author.id)
        if (!done.ok) return done
        const line = await append(ch, {
          kind: 'notice', from: { ...SYSTEM_LINE_FROM }, body: sharedLine(author.name, nameOf(agent), lo, hi),
          event: { type: 'share', who: agent, by: author.id }, ...(ch.reserved ? { reserved: true as const } : {}),
        })
        emitChannel(ch)
        const delivered = await deliverShares(ch, agent)
        return { ok: true as const, channel: ch, line, delivered }
      })
    },

    close(who, id, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = closeRefusal(who, ch)
        if (refusal) return fail(refusal)
        const author = authorOf(who, opts)
        const done = await store.close(id, author.id)
        if (!done.ok) return done
        for (const agent of agentsOf(ch)) { cancelWaiting(agent, id); forgetMissed(agent, id) }
        await closeAllPolls(ch)
        for (const r of book.openOf(id)) await closeRound(ch, r.seq, 'channel-closed')
        const line = await notice(ch, closedLine(ch.name, author.name), 'close', undefined, author.id, opts)
        emitChannel(ch)
        await fanout(ch, line, speakerOf(author))
        // Closing ended a reserved conversation: what was shared meanwhile with who was out goes now.
        for (const agent of done.back ?? []) if (isAway(agent)) await store.owe(id, agent, { notice: 'unreserve', by: author.id })
        for (const agent of done.back ?? []) { await deliverOwed(ch, agent); await deliverShares(ch, agent) }
        return { ok: true as const, channel: ch, line }
      })
    },

    reopen(who, id, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = reopenRefusal(who, ch)
        if (refusal) return fail(refusal)
        const done = await store.reopen(id)
        if (!done.ok) return done
        const author = authorOf(who, opts)
        const line = await notice(ch, reopenedLine(ch.name, author.name), 'reopen', undefined, author.id, opts)
        emitChannel(ch)
        await fanout(ch, line, speakerOf(author))
        return { ok: true as const, channel: ch, line }
      })
    },

    star(who, id, on) {
      return lane(id, async () => {
        if (who !== USER) return fail('not-owner')
        if (!store.get(id)) return fail('unknown-channel')
        const done = await store.setStarred(id, on)
        if (!done.ok) return done
        if (done.changed) emitChannel(done.channel)
        return { ok: true as const, channel: done.channel, changed: done.changed }
      })
    },

    rename(who, id, name, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = renameRefusal(who, ch, deskOwnerOf(ch))
        if (refusal) return fail(refusal)
        const was = ch.name
        const done = await store.rename(id, name, 'hand')
        if (!done.ok) return done
        if (!done.changed) return { ok: true as const, channel: ch, changed: false, was }
        const author = authorOf(who, opts)
        const line = await notice(ch, renamedLine(was, ch.name, author.name), 'rename', undefined, author.id, opts)
        emitChannel(ch)
        await fanout(ch, line, speakerOf(author))
        return { ok: true as const, channel: ch, changed: true, was, line }
      })
    },

    give(who, id, to, opts) {
      return lane(id, async () => {
        const ch = store.get(id)
        if (!ch) return fail('unknown-channel')
        const refusal = giveRefusal(who, ch, to)
        if (refusal) return fail(refusal)
        if (to !== USER && !isAgent(to)) return fail('unknown-agent')
        if (agentOwnerOf(ch) === (to === USER ? undefined : to)) return { ok: true as const, channel: ch, changed: false }
        const author = authorOf(who, opts)
        await store.setOwner(id, to === USER ? { kind: 'user' } : { kind: 'agent', id: to, name: nameOf(to) }, joinerOf(author, to))
        let joinedNew = false
        if (to !== USER) {
          const joined = await enter(id, to, nameOf(to), joinerOf(author, to))
          if (!joined.ok) return joined
          joinedNew = !joined.already
          if (joinedNew) forgetMissed(to, id)
        }
        const line = await notice(ch, ownerChangedLine(ch.name, nameOf(to)), 'owner-changed', to === USER ? undefined : to, author.id, opts)
        emitChannel(ch)
        const extra = joinedNew ? new Map([[to, linkedJoinNotice(ch, to, author.id, author.name)]]) : undefined
        await fanout(ch, line, speakerOf(author), extra)
        return { ok: true as const, channel: ch, changed: true, line }
      })
    },

    async forgotten(agent, name) {
      turns.delete(agent)
      for (const key of [...rates.keys()]) if (key.startsWith(`${agent} `)) rates.delete(key)
      forgetMissed(agent)
      for (const key of [...pending.keys()]) if (key.startsWith(`${agent} `)) untrack(key)
      const ids = store.channelsOf(agent).map((c) => c.id)
      if (ids.length === 0) return
      const label = name ?? nameOf(agent)
      // One index write for every channel; then each channel's line and fan-out in its own lane.
      const gone = await store.forget(agent)
      await Promise.all(gone.map(({ channel: ch, endedOwner }) => lane(ch.id, async () => {
        const line = await notice(ch, (isBeingId(agent) ? leftLine : forgottenLine)(ch.name, label), 'leave', agent)
        if (endedOwner) await ownerEnded(ch, agent, label)
        emitChannel(ch)
        await fanout(ch, line)
        await settlePolls(ch)
      })))
    },

    async spawned(agent) {
      // A broadcast's target: the lines of its open rounds that never reached it (woken by the waves, or back on its own).
      await reachReturned(agent)
      // What it was owed on return (the notice with the gap, the results of its polls) goes first.
      await Promise.all(store.channelsOf(agent).filter((c) => c.members[agent]?.owed)
        .map((c) => lane(c.id, async () => { await deliverOwed(c, agent) })))
      // What the person shared with it while it did not run goes now.
      await Promise.all(store.channelsOf(agent).filter((c) => c.members[agent]?.shared?.length)
        .map((c) => lane(c.id, async () => { await deliverShares(c, agent) })))
      // A poll still open that never reached it: the request now, with the time that is left.
      await Promise.all(store.channelsOf(agent).filter((c) => openPolls(c).some((p) => owesRequest(c, p, agent)))
        .map((c) => lane(c.id, async () => { for (const p of openPolls(c)) await ask(c, p, [agent]) })))
      // Reactions whose wait ended while it did not run go now; the ones still waiting go back to the clock.
      const waiting = store.channelsOf(agent).filter((c) => c.members[agent]?.reactionDue !== undefined)
      await Promise.all(waiting.map((c) => lane(c.id, async () => { if (reactionEnded(c.members[agent])) await tellReactions(c, agent) })))
      if (waiting.length) arm()
      const per = missed.get(agent)
      if (!per) return
      missed.delete(agent)
      await Promise.all([...per].map(([id, t]) => lane(id, async () => {
        const ch = store.get(id)
        if (!ch || !hears(ch, agent)) return
        // What still waited from before it stopped joins the same notice.
        const w = untrack(keyOf(agent, id))
        const cancelled = w !== undefined && api.delivery.cancel(w.receipt)
        if (cancelled) merge(t, w)
        const msg = noticeOf(ch, await withDigest(agent, returnNotice(ch.name, t, api.delivery.routeOf(agent), api.delivery.hasTools(agent)), t))
        // Reactions that rode on the cancelled delivery ride again on the return notice.
        const from = cancelled ? w.rideFrom : undefined
        const got = from !== undefined ? await ride(agent, msg, from, tailOnce(id)) : undefined
        const r = await send(agent, msg)
        if (r) track(agent, id, r, got?.text ? { ...t, rideFrom: from! } : t)
        if (r && got) await rode(agent, ch, got)
      })))
    },

    async renamed(agent, name) {
      for (const c of await store.renameMember(agent, name)) emitChannel(c)
    },

    dispose() {
      disposed = true
      doing.dispose()
      if (readEventTimer !== undefined) readClock.clear(readEventTimer)
      // A cursor raised and not written yet is lost with the process (at most READ_FLUSH_MS of them; any other gesture writes the index with them).
      if (readFlushTimer !== undefined) readClock.clear(readFlushTimer)
      readEventTimer = readFlushTimer = undefined
      raised.clear()
      if (clockTimer !== undefined) clock.clear(clockTimer)
      clockTimer = undefined
      clockAt = undefined
      // A round moved and not written yet is lost with the process (at most ROUND_FLUSH_MS of moves); open and close were written.
      book.dispose()
      roundReceipts.clear()
      waves.clear()
      sleepers.clear()
      heldBack.clear()
      woken.clear()
      own.dispose()
      pending.clear()
      byReceipt.clear()
      missed.clear()
      turns.clear()
      rates.clear()
    },
  }
  // A deadline that passed while the tether was down rings at once.
  arm()
  // The broadcasts' open rounds come back from their files; their deadlines join the one clock.
  void book.restore(store.channels().filter(isBroadcast).map((c) => c.id)).then(() => { arm(); resumeWaves() })
    .catch((e: unknown) => api.log(`canais: rodadas na volta: ${(e as Error).message}`))
  // A called that runs and was never asked (it came back while the tether was down) is asked now; `asked` keeps the others.
  void Promise.all(store.channels().filter((c) => openPolls(c).length).map((c) => lane(c.id, async () => {
    for (const p of openPolls(c)) await ask(c, p, p.to.map((t) => t.id))
  }))).catch((e: unknown) => api.log(`canais: pedidos de enquete na volta: ${(e as Error).message}`))
  // A tab renamed before this record heard of it (the first sight of a slot is no `changed`): each member takes its tab's
  // name now, once, over the members of the reverse index (one rename per agent, a write only when a name differs).
  const agents = new Set(store.channels().flatMap(agentsOf))
  void Promise.all([...agents].map((a) => {
    const s = slotOf(a)
    return s ? channels.renamed(a, slotTitle(s)) : undefined
  })).catch((e: unknown) => api.log(`canais: nomes das guias na volta: ${(e as Error).message}`))
  return channels
}

/** The fan-out wired into the extension: the store opens once tetherd owns its pipe; slot events reach it after that. */
export function wireChannels(
  api: ChannelsApi & Pick<TetherDaemon, 'io' | 'home' | 'onSlot' | 'onStarted'>,
  open: (api: Pick<TetherDaemon, 'io' | 'home' | 'log'>) => Promise<ChannelStore>,
): { ready: Promise<Channels>; disposables: IDisposable[] } {
  let live: Channels | undefined
  let disposed = false
  let resolve!: (c: Channels) => void
  const ready = new Promise<Channels>((r) => { resolve = r })
  const disposables: IDisposable[] = [
    api.onStarted(() => {
      open(api).then((store) => {
        if (disposed) return
        live = createChannels(api, store)
        resolve(live)
      }).catch((e: unknown) => api.log(`o registro dos canais não abriu: ${(e as Error).message}`))
    }),
    api.onSlot((ev) => {
      const id = ev.slot.slotId
      if (ev.kind === 'removed') void ready.then((c) => c.forgotten(id, slotTitle(ev.slot))).catch((e: unknown) => api.log(`canais: guia esquecida ${id}: ${(e as Error).message}`))
      else if (ev.kind === 'spawned') void ready.then((c) => c.spawned(id)).catch((e: unknown) => api.log(`canais: volta de ${id}: ${(e as Error).message}`))
      else if (ev.kind === 'changed') { const name = slotTitle(ev.slot); void ready.then((c) => c.renamed(id, name)).catch((e: unknown) => api.log(`canais: novo nome de ${id}: ${(e as Error).message}`)) }
    }),
    toDisposable(() => { disposed = true; live?.dispose() }),
  ]
  return { ready, disposables }
}
