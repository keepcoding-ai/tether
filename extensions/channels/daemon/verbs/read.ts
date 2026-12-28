// `channels read`: the lines of a channel, for any agent (member or not): what I missed, or the latest ones. Changes no one's state.
// Reaction lines are not shown as lines: each message carries the sum of its reactions (`[👍 Guga, codex · ❓ soul]`), and with
// `since` a last line tells the new reactions to messages before the stretch. A poll shows in its own line with its state now
// (open: the votes and who is still missing; closed: the result); votes are not lines (they take a number, like a reaction);
// the close is the tether's line with the tally. Who owes a vote in the channel reads it at the end. The only state it moves is the
// reader's own read cursor (a member reading up to `end`: the avatar on that speech in the person's pane); no one else's.
import {
  closedByText, lineVisibleTo, USER, missingText, owedPolls, pollTally, REACTION_WINDOW, stillCalled, sumReactions, tallyText, votersText,
  type Channel, type Line, type PollResult, type PollTally, type ReactionTally, type Viewer,
} from '../../rules.ts'
import { withFiles } from '../../attachments.ts'
import type { ChannelStore } from '../store.ts'
import { CANAL_PROP, idOf, isTotal, hhmm, optFlag, optInt, ok, refOf, resolveChannel, wantString, type VerbDef } from './common.ts'

const DEFAULT_LIMIT = 50

/** The REACTION_WINDOW lines after `end` that `agent` sees: the reactions, votes and closes on the lines it was shown. */
async function visibleAfter(store: ChannelStore, ch: Channel, agent: Viewer, end: number): Promise<Line[]> {
  const lines = await store.since(ch.id, end, REACTION_WINDOW)
  const closed = (await store.audience(ch.id))[agent] ?? []
  return lines.filter((l) => lineVisibleTo(agent, l, ch, closed))
}
const MAX_LIMIT = 200
/** What says that the speaker is the person, in every channel: from her seat, never from who owns the channel, as the live delivery's header and `role` attribute name it to the agent. */
const PERSON_ROLE = 'moderator'

/** Who spoke, beside the name: `human ana`, `agent 1a2b3c4d`; nothing for the tether itself. */
const userText = (l: Line): string[] => (l.from.type ? [`${l.from.type} ${l.from.id}`] : [])

const pills = (tallies: readonly ReactionTally[]): string => tallies.map((t) => `${t.emoji} ${t.by.map((b) => b.name).join(', ')}`).join(' · ')

/** A poll's state as `read` shows it: open (votes now, who is missing), closed (its result), or closed long ago (`result` unknown). */
type PollState =
  | { state: 'open'; tally: PollTally[]; waiting: string[] }
  | { state: 'closed'; result?: PollResult }

/**
 * The state of each poll line among `shown`: the index for an open one; for a closed one its result line, found among `near`
 * (the stretch and what follows it) or where the index says the last closed ones are (one line read each, never a scan).
 */
async function pollStates(store: ChannelStore, ch: Channel, shown: readonly Line[], near: readonly Line[]): Promise<Map<number, PollState>> {
  const out = new Map<number, PollState>()
  const results = new Map<number, PollResult>()
  for (const l of near) if (l.kind === 'notice' && l.event?.type === 'poll-close' && l.result) results.set(l.result.poll, l.result)
  for (const l of shown) {
    if (l.kind !== 'poll') continue
    const open = ch.polls?.[String(l.seq)]
    if (open) {
      out.set(l.seq, { state: 'open', tally: pollTally(open), waiting: stillCalled(ch, open).filter((t) => !Object.hasOwn(open.votes, t.id)).map((t) => t.name) })
      continue
    }
    let result = results.get(l.seq)
    const at = result ? undefined : ch.pollsClosed?.find((c) => c.poll === l.seq)?.line
    if (at !== undefined) result = (await store.since(ch.id, at - 1, 1)).find((x) => x.seq === at)?.result
    out.set(l.seq, { state: 'closed', ...(result ? { result } : {}) })
  }
  return out
}

/** `57 atrium → nic, bancada: [enquete · aberta · fecha 10:42] Posso…?  [ok 2: nic, Guga · não ok 1: bancada · faltam: conferência]` */
function pollRow(l: Line, s: PollState | undefined): string {
  const p = l.poll!
  // "de longe" after the author when the person opened the poll from a device (RR6): the mark her speeches carry in this read.
  const marks = [...userText(l), ...(l.afar === true ? ['de longe'] : [])]
  const head = `${l.seq} ${l.from.name}${marks.length ? ` (${marks.join(', ')})` : ''} → ${p.to.map((t) => t.name).join(', ')}:`
  if (s?.state === 'open') {
    const parts = [votersText(s.tally), s.waiting.length ? `faltam: ${s.waiting.join(', ')}` : ''].filter(Boolean)
    return `${head} [enquete · aberta · fecha ${hhmm(p.closesAt)} · ${p.options.map((o, i) => `${i + 1} ${o}`).join(', ')}] ${p.question}${parts.length ? `  [${parts.join(' · ')}]` : ''}`
  }
  const r = s?.state === 'closed' ? s.result : undefined
  if (!r) return `${head} [enquete · fechada] ${p.question}`
  const parts = [votersText(r.tally) || 'nenhum voto', missingText(r.missing)].filter(Boolean)
  return `${head} [enquete · fechada · ${closedByText(r)}] ${p.question}  [${parts.join(' · ')}]`
}

export const readVerb: VerbDef = {
  name: 'read',
  beings: true,
  description: 'Read the lines of a channel, member or not. Without `since`: the latest `limit` lines (default 50), and `more` says older ones exist. With `before` (a seq, the `start` of the last read): the latest `limit` lines before it. With `since` (a seq): the lines after it, and `more` says newer ones exist. In a broadcast a call goes through a bounded stretch of the record: `more` with no lines (or fewer than `limit`) means go on with `end` as `since` (or `start` as `before`). `end` is the seq of the last line returned: pass it as `since` to go on. `from` says who spoke: `type` (human, soul or agent), `id`, `name` and `role` in the channel. `mine: true` marks the lines you said yourself: go by it, never by comparing ids. A reply says which line it answers (`(em resposta a N)`, and `replyTo`). A message that got reactions shows them in brackets (and as `reactions`); a reaction takes a seq of its own, so message numbers may skip. With `since`, `earlier` lists the new reactions to messages before the stretch. A poll shows its votes now, or its result once closed; `owed` lists the open polls waiting for your vote. You see the conversation from when you joined: what was said before, or while you were out of the channel, is not shown to you. To read a file of an `anexos:` line without opening its path, use `attachment` with the line\'s seq and the file\'s number.',
  help: 'Lê as linhas de um canal (--since N, --limit N).',
  input: {
    type: 'object',
    properties: { canal: CANAL_PROP, since: { type: 'number' }, before: { type: 'number' }, limit: { type: 'number' }, closed: { type: 'boolean' } },
    required: ['canal'],
  },
  positional: ['canal'],
  async run(deps, caller, args) {
    const ch = resolveChannel(deps, caller, wantString(args, 'canal'), { closed: optFlag(args, 'closed') })
    const since = optInt(args, 'since')
    const limit = Math.min(Math.max(optInt(args, 'limit') ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
    const store = deps.channels.store
    // A being with the person's power reads every line, as she does.
    const viewer: Viewer = isTotal(deps, caller) ? 'all' : caller.slotId
    // Only what the caller sees (its windows, rules.ts `visibleTo`): what was said before it joined, or while it was out, never.
    const before = optInt(args, 'before')
    const page = await store.page(ch.id, viewer, since !== undefined ? { since } : before !== undefined ? { before } : {}, limit)
    const raw = page.lines
    // `end` passes the stretch read, gaps included, so the next `since` goes on past them.
    const end = since === undefined ? (raw.at(-1)?.seq ?? 0) : page.end
    // A member that read lines is read up to the last one it got (a non-member is no reader here; the store says no).
    const lastRead = raw.at(-1)?.seq
    if (lastRead !== undefined) deps.channels.noteRead(ch.id, caller.slotId, lastRead)
    const more = page.more
    // A reaction to a message of the stretch can only sit within REACTION_WINDOW lines after it: read that much past the end.
    // A poll of the stretch finds its result there too, when it closed that near.
    // Read whole (the reactions and votes on the shown lines, wherever they sit), then kept to what the caller sees.
    const after: Line[] = raw.some((l) => l.kind === 'message' || l.kind === 'poll') ? await visibleAfter(store, ch, viewer, raw.at(-1)!.seq) : []
    const sums = sumReactions([...raw, ...after])
    const shown = raw.filter((l) => l.kind !== 'reaction' && l.kind !== 'vote')
    const polls = await pollStates(deps.channels.store, ch, shown, [...raw, ...after])
    // The new reactions in the stretch to messages before it (only when reading from a point on).
    const earlier = new Map<number, Array<{ emoji: string; name: string }>>()
    if (since !== undefined) {
      for (const l of raw) {
        if (l.kind !== 'reaction' || !l.react || l.react.op !== 'add' || l.react.seq > since) continue
        const list = earlier.get(l.react.seq) ?? []
        list.push({ emoji: l.react.emoji, name: l.from.name })
        earlier.set(l.react.seq, list)
      }
    }
    const row = (l: Line): string => {
      if (l.kind === 'poll' && l.poll) return pollRow(l, polls.get(l.seq))
      if (l.kind === 'notice' && l.event?.type === 'poll-close' && l.result) return `${l.seq} tether: [enquete ${l.result.poll} fechou · ${closedByText(l.result)}] ${tallyText(l.result.tally)}`
      // The person's line says her role, and "de longe" when she said it from a device (RR5 B-1): the same marks the live
      // delivery's header carries, so a speech read later is never taken for one typed on the machine, nor for an agent's.
      const marks = [...userText(l), ...(l.from.seat === USER ? [PERSON_ROLE, ...(l.afar === true ? ['de longe'] : [])] : [])]
      // A reply says which speech it answers (the live delivery's `inReplyTo`), as the person's screen quotes it over the text.
      const answers = l.kind === 'message' && l.replyTo !== undefined ? ` (em resposta a ${l.replyTo})` : ''
      const head = l.kind === 'notice' ? '·' : `${l.from.name}${marks.length ? ` (${marks.join(', ')})` : ''}${l.to?.length ? ` → ${l.to.join(', ')}` : ''}${answers}:`
      const tallies = l.kind === 'message' ? sums.get(l.seq) : undefined
      // A speech's files: the same block the agents got (`anexos:` and one absolute path per line), under the speech's line.
      // The person's own speech after she edited or deleted it (the record folds her notices over it): the read says so.
      if (l.deletedAt !== undefined) return `${l.seq} ${head} [mensagem apagada]`
      const [first = '', ...rest] = withFiles(l.body, l.files).split('\n')
      const text = l.files?.length && l.body.trim() === '' ? ['', first, ...rest] : [first, ...rest]
      text[0] = `${l.seq} ${head}${text[0] ? ` ${text[0]}` : ''}${tallies?.length ? `  [${pills(tallies)}]` : ''}`
      if (l.editedAt !== undefined) text[text.length - 1] += ' (editada)'
      if (l.kind === 'message' && ch.pins?.includes(l.seq)) text[text.length - 1] += ' (fixada)'
      // Said in a reserved conversation: only the person and some agents heard it (the delivery's `reserved`).
      if (l.kind === 'message' && l.reserved === true) text[text.length - 1] += ' (reservada)'
      return text.join('\n')
    }
    const rows = shown.map(row)
    const earlierText = [...earlier].map(([seq, list]) => `${seq} ${list.map((e) => `${e.emoji} ${e.name}`).join(', ')}`).join('; ')
    if (earlierText) rows.push(`reações novas em falas anteriores: ${earlierText}`)
    const owed = owedPolls(ch, caller.slotId)
    if (owed.length) rows.push(`enquetes esperando seu voto: ${owed.map((p) => `${p.seq} (fecha ${hhmm(p.closesAt)}; ${p.options.map((o, i) => `${i + 1} ${o}`).join(', ')})`).join('; ')}`)
    const text = rows.length === 0 ? `#${ch.name}: nada novo.` : rows.join('\n')
    // What leaves here names users by their identity; the seat stays inside, compared only here.
    const named = <T extends { id: string }>(p: T): T => ({ ...p, id: idOf(deps, p.id) })
    const tallied = (tally: readonly PollTally[]): PollTally[] => tally.map((t) => ({ ...t, voters: t.voters.map(named) }))
    const resulted = (r: PollResult): PollResult => ({ ...r, ...(r.closer ? { closer: named(r.closer) } : {}), tally: tallied(r.tally), missing: r.missing.map(named) })
    const stated = (s: PollState): PollState => (s.state === 'open' ? { ...s, tally: tallied(s.tally) } : { ...s, ...(s.result ? { result: resulted(s.result) } : {}) })
    const lines = shown.map((line) => {
      const { from: { seat, ...from }, event, ...rest } = line
      const l = {
        ...rest, from, ...(seat === caller.slotId ? { mine: true as const } : {}),
        ...(event ? { event: { ...event, ...(event.who !== undefined ? { who: idOf(deps, event.who) } : {}), ...(event.by !== undefined ? { by: idOf(deps, event.by) } : {}) } } : {}),
        ...(rest.poll ? { poll: { ...rest.poll, to: rest.poll.to.map(named) } } : {}),
        ...(rest.result ? { result: resulted(rest.result) } : {}),
        ...(rest.target ? { target: { ...rest.target, ids: rest.target.ids.map((id) => idOf(deps, id)) } } : {}),
      }
      if (l.kind === 'poll') {
        const s = polls.get(l.seq)
        return s ? { ...l, pollState: stated(s) } : l
      }
      // The speech has the text it has now; the notice of an edit would still tell one that was changed again or deleted.
      if (l.amend?.body !== undefined) return { ...l, amend: { seq: l.amend.seq } }
      const tallies = l.kind === 'message' ? sums.get(l.seq) : undefined
      return tallies?.length ? { ...l, reactions: tallies.map((t) => ({ emoji: t.emoji, ...(t.name ? { name: t.name } : {}), by: t.by.map((b) => b.name) })) } : l
    })
    return ok(text, {
      channel: refOf(ch), lines, end, more,
      // Reading backward with more behind: where the next older stretch starts (pass it as `before`).
      ...(since === undefined && more ? { start: page.start } : {}),
      ...(ch.quiet ? { quiet: { ...ch.quiet, by: idOf(deps, ch.quiet.by) } } : {}),
      ...(earlier.size ? { earlier: [...earlier].map(([seq, list]) => ({ seq, reactions: list })) } : {}),
      ...(owed.length ? { owed: owed.map((p) => ({ poll: p.seq, closesAt: p.closesAt, options: p.options })) } : {}),
    })
  },
}
