// The channel commands in the app (U2). Each one with an argument acts at once (no picker); without it, it asks: a picker of
// channels (the desk's own on top, with the members' count) and, for the gestures on an agent, a second step (join: agents
// outside the channel; remove, mute, unmute: its members). Remove, mute and close say their consequence in a dialog first.
// Every act is a request of the moderator to tetherd (`join`, `remove`...); a refusal comes back as a dialog in plain words.
import type { Disposable, PickSpec, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { CHANNEL_PANE_PREFIX, CMD, channelIdOfPane } from '../manifest.ts'
import { paneStateOf, type PaneStateFacts } from '../../../app/shared/pane-state.ts'
import {
  NAME_PICK, PICK, GIVE_SELF, giveFolds, giveItems, RENAME_NAME_PICK, renameRow, agentLabel, channelPick, closeDialog, createRow, failedDialog, findChannel, joinItems, joinResultDialog, memberItems, muteDialog, openGroupFolds, pickFolds, removeDialog, reopenDialog,
  type JoinOutcome, type MemberText,
  type AgentChoice, type ChannelScope, type MemberGesture,
} from './texts.ts'
import type { MembersAnswer } from './view-model.ts'

/** What a command takes as its argument: a channel (id or name) and an agent (slot id or name); `confirmed` skips the dialog. */
export interface ChannelArg {
  channel?: string
  agent?: string
  name?: string
  title?: string
  confirmed?: boolean
}

/** The arguments as given by whoever runs the command: a bare text is the channel. */
export function argOf(raw: unknown): ChannelArg {
  if (typeof raw === 'string') return raw === '' ? {} : { channel: raw }
  if (raw === null || typeof raw !== 'object') return {}
  const o = raw as Record<string, unknown>
  const text = (k: string): string | undefined => (typeof o[k] === 'string' && o[k] !== '' ? (o[k] as string) : undefined)
  const channel = text('channel'), agent = text('agent'), name = text('name'), title = text('title')
  return {
    ...(channel !== undefined ? { channel } : {}), ...(agent !== undefined ? { agent } : {}),
    ...(name !== undefined ? { name } : {}), ...(title !== undefined ? { title } : {}), ...(o.confirmed === true ? { confirmed: true } : {}),
  }
}

/** The channels the app knows, kept from the daemon's `list` (closed ones too) and refreshed when a channel changes. */
export interface Directory {
  /** What is held now (menus read it at once). */
  list(): readonly ChannelSummary[]
  /** Asks the daemon again. */
  refresh(): Promise<readonly ChannelSummary[]>
  /** The member ids of each open channel, as of the last refresh (what the Sessões menu's hold reads). */
  memberIds(): ReadonlyMap<string, readonly string[]>
  disposables: Disposable[]
}

const REFRESH_DELAY_MS = 200
const START_RETRIES = 10
const START_RETRY_MS = 500

export function createDirectory(ui: TetherUi): Directory {
  let held: readonly ChannelSummary[] = []
  let ids: ReadonlyMap<string, readonly string[]> = new Map()
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = async (): Promise<readonly ChannelSummary[]> => {
    const r = await ui.daemon.request<{ channels: ChannelSummary[] }>('list', { closed: true })
    held = r.channels
    await readMembers(held)
    return held
  }
  // One `members` read per open channel with members, per refresh (a refresh follows a channel change, never a line).
  const readMembers = async (list: readonly ChannelSummary[]): Promise<void> => {
    const open = list.filter(c => c.closed === undefined && c.members > 0)
    const reads = await Promise.all(open.map(async (c): Promise<[string, readonly string[]] | undefined> => {
      try { return [c.id, (await ui.daemon.request<MembersAnswer>('members', { channel: c.id })).members.map(m => m.id)] } catch { return undefined }
    }))
    ids = new Map(reads.filter((x): x is [string, readonly string[]] => x !== undefined))
  }
  const soon = (): void => {
    if (timer) return
    timer = setTimeout(() => { timer = undefined; void refresh().catch(() => {}) }, REFRESH_DELAY_MS)
  }
  // The first read may come before tetherd is connected (tried again by itself until it answers) or before it answers extension
  // requests (tried again a few times, then the next channel event does it).
  const retry = ui.daemon.retrier(() => first(START_RETRIES))
  const first = (left: number): void => {
    void refresh().then(() => retry.succeeded(), (e: unknown) => {
      if (retry.failed(e)) return
      if (left > 0) startTimer = setTimeout(() => { startTimer = undefined; first(left - 1) }, START_RETRY_MS)
    })
  }
  let startTimer: ReturnType<typeof setTimeout> | undefined
  first(START_RETRIES)
  return {
    list: () => held,
    refresh,
    memberIds: () => ids,
    disposables: [
      ui.daemon.onEvent('channel', soon),
      { dispose: () => { retry.dispose(); if (timer) { clearTimeout(timer); timer = undefined } if (startTimer) { clearTimeout(startTimer); startTimer = undefined } } },
    ],
  }
}

const codeOf = (e: unknown): string => (e !== null && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : 'unknown')

/** A request that was refused: the daemon's code and, when it gave one, its own message. */
export interface Refused { code: string; reason?: string }
const refusedOf = (e: unknown): Refused => ({ code: codeOf(e), ...(e instanceof Error ? { reason: e.message } : {}) })

/** The one place a channel is created from the app: the commands and the feed both ask here. */
export async function createChannel(ui: TetherUi, name: string, title?: string): Promise<{ channel: ChannelSummary } | Refused> {
  try { return await ui.daemon.request<{ channel: ChannelSummary }>('create', { name, ...(title !== undefined ? { title } : {}) }) } catch (e) { return refusedOf(e) }
}

/** The one place an agent is joined to a channel from the app. */
export async function joinAgent(ui: TetherUi, channelId: string, agent: string): Promise<{ ok: true } | Refused> {
  try { await ui.daemon.request('join', { channel: channelId, agent }); return { ok: true } } catch (e) { return refusedOf(e) }
}

/** The one place the person's star is put on a channel or taken off it (the daemon answers the state it ended in). */
export async function starChannel(ui: TetherUi, channelId: string, on: boolean): Promise<{ starred: boolean } | Refused> {
  try {
    const r = await ui.daemon.request<{ starred: boolean }>('star', { channel: channelId, on })
    return { starred: r.starred === true }
  } catch (e) { return refusedOf(e) }
}

export interface CommandDeps {
  /** Opens the channel's pane or brings the one that exists forward (P3). */
  open(channelId: string, name?: string): void
  directory: Directory
}

export function createCommands(ui: TetherUi, deps: CommandDeps): Disposable[] {
  const dir = deps.directory

  /** A request of the moderator; a refusal is told to the person and the answer is undefined. */
  const act = async <T>(what: string, name: string, args: object): Promise<T | undefined> => {
    try { return await ui.daemon.request<T>(name, args) } catch (e) {
      await ui.dialogs.ask(failedDialog(what, codeOf(e), e instanceof Error ? e.message : undefined)).catch(() => undefined)
      return undefined
    }
  }
  const membersOf = (channel: string): Promise<MembersAnswer> => ui.daemon.request<MembersAnswer>('members', { channel })

  const agents = (): AgentChoice[] => ui.agents.list().map(a => ({
    slotId: a.slotId, kind: a.kind, name: a.name, alive: a.alive, ...(a.placed === false ? { placed: false as const } : {}),
    ...(a.deskId !== undefined ? { deskId: a.deskId } : {}), ...(a.deskTitle !== undefined ? { deskTitle: a.deskTitle } : {}),
  }))
  /** An agent the person named: the slot id, or the name its tab shows. */
  const agentId = (ref: string): string => {
    const all = agents()
    return all.find(a => a.slotId === ref)?.slotId ?? all.find(a => a.name === ref || agentLabel(a) === ref)?.slotId ?? ref
  }

  const channelSpec = (list: readonly ChannelSummary[], scope: ChannelScope, text: { title: string; placeholder: string; empty: string }, active?: string): PickSpec<string> => {
    const p = channelPick(list, scope, ui.desks.activeId(), active)
    // "Reabrir" lists only Encerrados: the group starts open there and the choice is not kept (a guard of its own, per opening).
    const folds = pickFolds(scope === 'closed' ? openGroupFolds() : undefined)
    return { title: text.title, placeholder: text.placeholder, emptyText: text.empty, ...(p.featured ? { featured: p.featured } : {}), items: p.items, folds }
  }

  /** The channel of the argument, or the person's pick; undefined when she closed the picker (or the channel is not there). */
  async function channelFor(arg: ChannelArg, scope: ChannelScope, text: { title: string; placeholder: string; empty: string }, what: string, active?: string): Promise<ChannelSummary | undefined> {
    const list = await dir.refresh().catch(() => dir.list())
    if (arg.channel !== undefined) {
      const found = findChannel(list, arg.channel)
      if (!found) await ui.dialogs.ask(failedDialog(what, 'unknown-channel')).catch(() => undefined)
      return found
    }
    const id = await ui.pick.list(channelSpec(list, scope, text, active))
    return id === undefined ? undefined : list.find(c => c.id === id)
  }

  // ---------- open and create ----------

  const open = async (arg: ChannelArg): Promise<void> => {
    const ch = await channelFor(arg, 'all', PICK.open, 'Abrir canal')
    if (ch) deps.open(ch.id, ch.name)
  }

  const create = async (arg: ChannelArg): Promise<void> => {
    // Without a name the picker asks for it: the typed text makes the row "Criar #nome".
    const name = arg.name ?? await ui.pick.list<string>({ title: NAME_PICK.title, placeholder: NAME_PICK.placeholder, emptyText: NAME_PICK.empty, items: [], create: createRow })
    if (name === undefined) return
    const r = await createChannel(ui, name, arg.title)
    if ('channel' in r) { await dir.refresh().catch(() => {}); deps.open(r.channel.id, r.channel.name) }
    else await ui.dialogs.ask(failedDialog('Criar canal', r.code, r.reason)).catch(() => undefined)
  }

  // ---------- the gestures on an agent: channel, then agent ----------

  const SCOPE_TEXT = { join: PICK.join, remove: PICK.remove, mute: PICK.mute, unmute: PICK.unmute } as const
  const AGENT_TEXT = { join: PICK.agentJoin, remove: PICK.agentRemove, mute: PICK.agentMute, unmute: PICK.agentUnmute } as const
  const WHAT = { join: 'Chamar agente', remove: 'Tirar agente', mute: 'Calar agente', unmute: 'Devolver a voz' } as const

  const agentSpec = (kind: keyof typeof AGENT_TEXT, channel: ChannelSummary): PickSpec<string> => {
    const text = kind === 'join' ? PICK.agentJoin(channel.name, ui.agents.list().length === 0) : AGENT_TEXT[kind](channel.name)
    return {
      title: text.title, placeholder: text.placeholder, emptyText: text.empty,
      items: async () => {
        const a = await membersOf(channel.id)
        const emblemOf = (id: string) => ui.panes.personEmblem(id)
        if (kind === 'join') {
          const desks = ui.desks.list().map(d => ({ id: d.id, asleep: d.asleep }))
          // The tree says what each pane is doing (busy, waiting, hibernated); read once per opening, not per row.
          const panes = new Map<string, PaneStateFacts>()
          for (const d of ui.desks.tree().desks) for (const p of d.panes) panes.set(p.id, { attention: p.attention, busy: p.busy, asleep: p.asleep, suspended: p.suspended, exited: p.exited })
          return joinItems(agents(), new Set(a.members.map(m => m.id)), ui.desks.activeId(), emblemOf, { removed: new Set(a.removed), desks, panes })
        }
        const ownerId = a.channel.owner.kind === 'agent' ? a.channel.owner.id : undefined
        // The same state the join's list shows at the row's right end: the pane's facts and its desk's sleep, read once per opening.
        const asleepDesks = new Set(ui.desks.list().filter(d => d.asleep).map(d => d.id))
        const facts = new Map<string, PaneStateFacts>()
        for (const d of ui.desks.tree().desks) for (const p of d.panes) facts.set(p.id, { attention: p.attention, busy: p.busy, asleep: p.asleep, suspended: p.suspended, exited: p.exited, deskAsleep: asleepDesks.has(d.id) })
        const stateOf = (id: string) => {
          const f = facts.get(id)
          if (!f) return undefined
          const v = paneStateOf(f)
          return v.mark === 'ended' ? undefined : v.state
        }
        return memberItems(a.members, ownerId, kind as MemberGesture, emblemOf, id => ui.agents.get(id)?.kind, stateOf)
      },
    }
  }

  async function gesture(kind: keyof typeof AGENT_TEXT, arg: ChannelArg): Promise<void> {
    const what = WHAT[kind]
    const list = await dir.refresh().catch(() => dir.list())
    let channel = arg.channel !== undefined ? findChannel(list, arg.channel) : undefined
    if (arg.channel !== undefined && !channel) { await ui.dialogs.ask(failedDialog(what, 'unknown-channel')).catch(() => undefined); return }
    let agent = arg.agent !== undefined ? agentId(arg.agent) : undefined
    if (kind === 'join' && agent === undefined) {
      // Channel (when not given), then the agents to mark; Esc in the second step goes back to the first.
      const asked = channel === undefined
      for (;;) {
        if (!channel) {
          const id = await ui.pick.list(channelSpec(list, 'open', SCOPE_TEXT.join))
          if (id === undefined) return
          channel = list.find(c => c.id === id)
          if (!channel) return
        }
        const chosen = await ui.pick.many({ ...agentSpec('join', channel), confirmLabel: 'Chamar', confirmHint: 'chama' })
        if (chosen) { await joinAll(channel, chosen); return }
        if (!asked) return
        channel = undefined
      }
    }
    if (!channel && agent === undefined) {
      const spec = channelSpec(list, 'open', SCOPE_TEXT[kind])
      const r = await ui.pick.steps(spec, id => agentSpec(kind, list.find(c => c.id === id)!))
      if (!r) return
      channel = list.find(c => c.id === r.first)
      agent = r.second
    } else if (!channel) {
      const id = await ui.pick.list(channelSpec(list, 'open', SCOPE_TEXT[kind]))
      if (id === undefined) return
      channel = list.find(c => c.id === id)
    } else if (agent === undefined) {
      agent = await ui.pick.list(agentSpec(kind, channel))
    }
    if (!channel || agent === undefined) return

    if ((kind === 'remove' || kind === 'mute') && arg.confirmed !== true) {
      const answer = await memberText(channel, agent)
      if (!answer) return
      const dialog = kind === 'remove' ? removeDialog(answer) : muteDialog(answer)
      const a = await ui.dialogs.ask(dialog).catch(() => undefined)
      if (a?.choice !== kind) return
    }
    await act(what, kind, { channel: channel.id, agent })
    await dir.refresh().catch(() => {})
  }

  /** One `join` request per agent, in order. All in: no dialog. One alone that fails: the usual dialog. Some fail: one result dialog. */
  async function joinAll(channel: ChannelSummary, agentIds: readonly string[]): Promise<void> {
    const outcomes: JoinOutcome[] = []
    for (const id of agentIds) {
      const name = ui.agents.nameOf(id)
      const r = await joinAgent(ui, channel.id, id)
      outcomes.push('ok' in r ? { name } : { name, code: r.code, ...(r.reason !== undefined ? { reason: r.reason } : {}) })
    }
    const failed = outcomes.filter(o => o.code !== undefined)
    if (failed.length === 1 && outcomes.length === 1) {
      await ui.dialogs.ask(failedDialog('Chamar agente', failed[0]!.code!, failed[0]!.reason)).catch(() => undefined)
    } else if (failed.length > 0) {
      await ui.dialogs.ask(joinResultDialog(outcomes)).catch(() => undefined)
    }
    await dir.refresh().catch(() => {})
  }

  /** The words of the confirmation: the member's name and whether it came by the desk. */
  async function memberText(channel: ChannelSummary, agent: string): Promise<MemberText | undefined> {
    try {
      const a = await membersOf(channel.id)
      const m = a.members.find(x => x.id === agent)
      return {
        channel: channel.name, member: m?.name ?? ui.agents.nameOf(agent), fromDesk: m?.by === 'desk',
        isOwner: a.channel.owner.kind === 'agent' && a.channel.owner.id === agent, desk: a.channel.desk !== undefined,
      }
    } catch (e) {
      await ui.dialogs.ask(failedDialog('Não foi possível ler o canal', codeOf(e))).catch(() => undefined)
      return undefined
    }
  }

  // ---------- close and reopen ----------

  async function close(arg: ChannelArg): Promise<void> {
    const ch = await channelFor(arg, 'common-open', PICK.close, 'Encerrar canal')
    if (!ch) return
    if (arg.confirmed !== true) {
      const a = await ui.dialogs.ask(closeDialog({ channel: ch.name, members: ch.members })).catch(() => undefined)
      if (a?.choice !== 'close') return
    }
    await act('Encerrar canal', 'close', { channel: ch.id })
    await dir.refresh().catch(() => {})
  }

  async function reopen(arg: ChannelArg): Promise<void> {
    const ch = await channelFor(arg, 'closed', PICK.reopen, 'Reabrir canal')
    if (!ch) return
    if (arg.confirmed !== true) {
      const a = await ui.dialogs.ask(reopenDialog({ channel: ch.name, members: ch.members })).catch(() => undefined)
      if (a?.choice !== 'reopen') return
    }
    await act('Reabrir canal', 'reopen', { channel: ch.id })
    await dir.refresh().catch(() => {})
  }

  // ---------- give ----------

  async function give(arg: ChannelArg): Promise<void> {
    const ch = await channelFor(arg, 'common-open', PICK.give, 'Dar canal', activeChannel())
    if (!ch) return
    let to = arg.agent !== undefined ? (arg.agent === GIVE_SELF ? GIVE_SELF : agentId(arg.agent)) : undefined
    if (to === undefined) {
      const text = PICK.agentGive(ch.name)
      to = await ui.pick.list<string>({
        title: text.title, placeholder: text.placeholder, emptyText: text.empty, folds: giveFolds(),
        items: async () => {
          const a = await membersOf(ch.id)
          const desks = ui.desks.list().map(d => ({ id: d.id, asleep: d.asleep }))
          const panes = new Map<string, PaneStateFacts>()
          for (const d of ui.desks.tree().desks) for (const p of d.panes) panes.set(p.id, { attention: p.attention, busy: p.busy, asleep: p.asleep, suspended: p.suspended, exited: p.exited })
          const ownerId = a.channel.owner.kind === 'agent' ? a.channel.owner.id : undefined
          return giveItems(agents(), new Set(a.members.map(m => m.id)), ownerId, ui.desks.activeId(), id => ui.panes.personEmblem(id), { desks, panes })
        },
      })
    }
    if (to === undefined) return
    await act('Dar canal', 'give', { channel: ch.id, to })
    await dir.refresh().catch(() => {})
  }

  // ---------- rename ----------

  async function rename(arg: ChannelArg): Promise<void> {
    // From the palette, inside a channel's pane: the list opens with that channel featured (one Enter more); the pane's own menu names it.
    const ch = await channelFor(arg, 'open', PICK.rename, 'Renomear canal', activeChannel())
    if (!ch) return
    const text = RENAME_NAME_PICK(ch.name)
    const name = arg.name ?? await ui.pick.list<string>({ title: text.title, placeholder: text.placeholder, emptyText: text.empty, items: [], create: renameRow })
    if (name === undefined) return
    await act('Renomear canal', 'rename', { channel: ch.id, name })
    await dir.refresh().catch(() => {})
  }

  const handlers: Array<[string, (arg: ChannelArg) => Promise<void>]> = [
    [CMD.open, open], [CMD.create, create],
    [CMD.join, a => gesture('join', a)], [CMD.remove, a => gesture('remove', a)],
    [CMD.mute, a => gesture('mute', a)], [CMD.unmute, a => gesture('unmute', a)],
    [CMD.close, close], [CMD.reopen, reopen], [CMD.rename, rename], [CMD.give, give],
  ]
  // Run inside a channel's pane, a command without `channel` acts on that channel (no "which channel?" step).
  const activeChannel = (): string | undefined => {
    const id = ui.panes.activeId()
    return id !== undefined && id.startsWith(CHANNEL_PANE_PREFIX) ? channelIdOfPane(id) : undefined
  }
  const ASKS_CHANNEL = new Set<string>([CMD.join, CMD.remove, CMD.mute, CMD.unmute, CMD.close, CMD.reopen])
  const disposables: Disposable[] = handlers.map(([id, fn]) =>
    ui.commands.registerCommand(id, (_source, raw) => {
      const arg = argOf(raw)
      const here = arg.channel === undefined && ASKS_CHANNEL.has(id) ? activeChannel() : undefined
      void fn(here !== undefined ? { ...arg, channel: here } : arg).catch(e => console.error(id, e))
    }))

  // Test hook: fires a command as a menu does (a picker waits for the person, so it never resolves with the flow).
  ui.test.expose('run', (id: string, raw?: unknown): void => { void ui.commands.run(id, raw) })
  return disposables
}
