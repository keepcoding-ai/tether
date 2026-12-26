// The channel commands as an agent runs them (window functions): the input names the channel and the agent by id, nothing opens
// or comes forward, and a refusal is thrown for the agent to read. The requests are the ones the boxes make once the person
// has chosen, so each act is allowed as the person's, the channel's moderator; the call they carry has it recorded as the agent's. A name is not taken for an id: it could reach another's.
import type { RunContext } from '../../../app/renderer/commands.ts'
import type { TetherUi } from '../../../app/renderer/ext-api.ts'
import { textOf, textsOf, optionalText, type AgentInput } from '../../command-input.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { CMD, channelPaneId } from '../manifest.ts'
import type { Line } from '../rules.ts'
import { createChannel, joinAgent, type Directory, type Refused } from './commands.ts'
import { validateDraft } from './poll-form-rules.ts'
import { closeDialog, muteDialog, refusalWords, removeDialog, reopenDialog, type MemberText } from './texts.ts'

export type AgentAct = (input: AgentInput, ctx?: RunContext) => Promise<unknown>

/** How far back "the last speech" is looked for, in pages of the record. */
const LAST_SPEECH_PAGES = 5
const HISTORY_PAGE = 100
const MINUTES_DEFAULT = 10

const refusal = (r: Refused): Error => new Error(`${r.code}: ${r.reason || refusalWords(r.code)}`)

async function ask<T>(ui: TetherUi, name: string, args: object, ctx?: RunContext): Promise<T> {
  try { return await ui.daemon.request<T>(name, args, { call: ctx?.call }) } catch (e) {
    const code = (e as { code?: unknown } | null)?.code
    throw refusal({ code: typeof code === 'string' ? code : 'unknown', ...(e instanceof Error ? { reason: e.message } : {}) })
  }
}

export interface AgentActDeps {
  directory: Pick<Directory, 'refresh'>
  /** Opens the channel's pane on a desk, behind; false when it already has one or the desk refuses. */
  openOn(channelId: string, deskId: string, name?: string): boolean
  /** The box's confirmation facts of a member (commands.ts). */
  memberText(channel: ChannelSummary, agent: string): Promise<MemberText | undefined>
}

const told = (c: ChannelSummary): { channel: string; name: string } => ({ channel: c.id, name: c.name })

export function agentActs(ui: TetherUi, deps: AgentActDeps): Readonly<Record<string, AgentAct>> {
  const channelOf = async (input: AgentInput): Promise<ChannelSummary> => {
    const id = textOf(input, 'channel')
    const found = (await deps.directory.refresh()).find(c => c.id === id)
    if (!found) throw new Error(`there is no channel "${id}"`)
    return found
  }
  const changed = async <T>(run: Promise<T>): Promise<T> => {
    const r = await run
    await deps.directory.refresh().catch(() => undefined)
    return r
  }

  const create = (kind?: 'broadcast'): AgentAct => async (input, ctx) => {
    const r = await changed(createChannel(ui, textOf(input, 'name'), optionalText(input, 'title'), kind, ctx?.call))
    if (!('channel' in r)) throw refusal(r)
    return told(r.channel)
  }

  const onMember = (verb: 'unmute' | 'deafen' | 'undeafen'): AgentAct => async (input, ctx) => {
    const channel = await channelOf(input)
    const agent = textOf(input, 'agent')
    await changed(ask(ui, verb, { channel: channel.id, agent }, ctx))
    return { ...told(channel), agent, done: true }
  }

  const confirmedOnMember = (verb: 'remove' | 'mute'): AgentAct => async (input, ctx) => {
    const channel = await channelOf(input)
    const agent = textOf(input, 'agent')
    if (input.confirmed !== true) {
      const text = await deps.memberText(channel, agent)
      if (!text) throw new Error(`the members of the channel "${channel.id}" could not be read`)
      const a = await ui.dialogs.ask(verb === 'remove' ? removeDialog(text) : muteDialog(text))
      if (a.choice !== verb) return { ...told(channel), agent, done: false }
    }
    await changed(ask(ui, verb, { channel: channel.id, agent }, ctx))
    return { ...told(channel), agent, done: true }
  }

  const confirmedOnChannel = (verb: 'close' | 'reopen'): AgentAct => async (input, ctx) => {
    const channel = await channelOf(input)
    if (input.confirmed !== true) {
      const text = { channel: channel.name, members: channel.members }
      const a = await ui.dialogs.ask(verb === 'close' ? closeDialog(text) : reopenDialog(text))
      if (a.choice !== verb) return { ...told(channel), done: false }
    }
    await changed(ask(ui, verb, { channel: channel.id }, ctx))
    return { ...told(channel), done: true }
  }

  const joinEach = async (channel: ChannelSummary, agents: readonly string[], ctx?: RunContext): Promise<{ joined: string[]; refused: { agent: string; why: string }[] }> => {
    const joined: string[] = []
    const refused: { agent: string; why: string }[] = []
    for (const agent of agents) {
      const r = await joinAgent(ui, channel.id, agent, ctx?.call)
      if ('ok' in r) joined.push(agent)
      else refused.push({ agent, why: refusal(r).message })
    }
    await deps.directory.refresh().catch(() => undefined)
    return { joined, refused }
  }

  return {
    [CMD.open]: async input => {
      const channel = await channelOf(input)
      const desk = textOf(input, 'desk')
      const pane = channelPaneId(channel.id)
      if (ui.panes.find(pane)) return { ...told(channel), pane, opened: false }
      if (!deps.openOn(channel.id, desk, channel.name)) throw new Error(`the desk "${desk}" does not exist or takes no channel`)
      return { ...told(channel), pane, opened: true, desk }
    },
    [CMD.create]: create(),
    [CMD.createBroadcast]: create('broadcast'),
    [CMD.join]: async (input, ctx) => {
      const channel = await channelOf(input)
      const agent = textOf(input, 'agent')
      const r = await joinEach(channel, [agent], ctx)
      if (r.refused[0]) throw new Error(r.refused[0].why)
      return { ...told(channel), agent, done: true }
    },
    [CMD.members]: async (input, ctx) => {
      const channel = await channelOf(input)
      const agents = textsOf(input, 'agents')
      if (agents.length === 0) throw new Error('"agents" names at least one agent')
      return { ...told(channel), ...await joinEach(channel, agents, ctx) }
    },
    [CMD.remove]: confirmedOnMember('remove'),
    [CMD.mute]: confirmedOnMember('mute'),
    [CMD.unmute]: onMember('unmute'),
    [CMD.deafen]: onMember('deafen'),
    [CMD.undeafen]: onMember('undeafen'),
    [CMD.close]: confirmedOnChannel('close'),
    [CMD.reopen]: confirmedOnChannel('reopen'),
    [CMD.rename]: async (input, ctx) => {
      const channel = await channelOf(input)
      const r = await changed(ask<{ channel: ChannelSummary; changed: boolean; was: string }>(ui, 'rename', { channel: channel.id, name: textOf(input, 'name') }, ctx))
      return { ...told(r.channel), was: r.was, changed: r.changed }
    },
    [CMD.give]: async (input, ctx) => {
      const channel = await channelOf(input)
      const agent = textOf(input, 'agent')
      const r = await changed(ask<{ changed: boolean }>(ui, 'give', { channel: channel.id, to: agent }, ctx))
      return { ...told(channel), agent, changed: r.changed }
    },
  }
}

/** `channels.poll`: the poll the form opens, with the form's own limits. */
export function pollAct(ui: TetherUi, channelList: () => readonly ChannelSummary[]): AgentAct {
  return async (input, ctx) => {
    const channel = textOf(input, 'channel')
    const voters = textsOf(input, 'voters')
    const broadcast = channelList().find(c => c.id === channel)?.kind === 'broadcast'
    if (broadcast && voters.length === 0) throw new Error('the poll of a broadcast names its "voters"')
    if (broadcast && input.person === true) throw new Error('the person does not vote in the poll of a broadcast')
    const options = textsOf(input, 'options')
    const checked = validateDraft({
      question: textOf(input, 'question'), kind: options.length > 0 ? 'choice' : 'ok', options, called: voters, includeYou: input.person === true,
      deadline: 'other', other: String(input.minutes ?? MINUTES_DEFAULT),
    }, broadcast)
    if (!checked.args) throw new Error(Object.values(checked.errors).join(' '))
    const r = await ask<{ seq: number; closesAt: string; deaf: { id: string }[] }>(ui, 'poll', {
      channel, ...checked.args, ...(broadcast ? { target: { plus: voters } } : {}),
    }, ctx)
    return { channel, poll: r.seq, closesAt: r.closesAt, notHearing: r.deaf.map(d => d.id) }
  }
}

/** `channels.react.last`: the reaction goes on the newest speech of the record, whatever a pane has on the screen. */
export function reactLastAct(ui: TetherUi): AgentAct {
  return async (input, ctx) => {
    const channel = textOf(input, 'channel')
    const reaction = textOf(input, 'reaction')
    let before: number | undefined
    for (let page = 0; page < LAST_SPEECH_PAGES; page++) {
      const r = await ask<{ lines: Line[]; more: boolean }>(ui, 'history', { channel, limit: HISTORY_PAGE, ...(before !== undefined ? { before } : {}) })
      const speech = r.lines.findLast(l => l.kind === 'message' && l.deletedAt === undefined)
      if (speech) {
        const done = await ask<{ changed: boolean; emoji: string }>(ui, 'react', { channel, seq: speech.seq, reaction }, ctx)
        return { channel, seq: speech.seq, emoji: done.emoji, changed: done.changed }
      }
      if (!r.more || r.lines.length === 0) break
      before = r.lines[0]!.seq
    }
    throw new Error(`the channel "${channel}" has no recent speech to react to`)
  }
}
