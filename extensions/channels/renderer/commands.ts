// The channel commands in the app (U2). Each one with an argument acts at once (no picker); without it, it asks: a picker of
// channels (the desk's own on top, with the members' count) and, for the gestures on an agent, a second step (join: agents
// outside the channel; remove, mute, unmute: its members). Remove, mute and close say their consequence in a dialog first.
// Every act is a request of the moderator to tetherd (`join`, `remove`...); a refusal comes back as a dialog in plain words.
import type { ContextMenuRow, Disposable, PickItem, PickPageQuery, PickSpec, TetherUi } from '../../../app/renderer/ext-api.ts'
import type { BeingChoice, ChannelSummary, MemberInfo, MembersPageAnswer } from '../daemon/requests.ts'
import type { LineEvent } from '../daemon/fanout.ts'
import type { MemberFacts } from '../daemon/members-page.ts'
import { affects, doneText, failureText, OWNER_BLOCKS_REMOVE, removeBatchDialog, undoPlan, type BatchAct, type BatchFailure } from './batch-rules.ts'
import { MEMBER_IN_PLACE, memberSurface } from './member-menu.ts'
import type { MemberMenuSource } from './local-panes.ts'
import { BROADCAST_NAME_PICK, broadcastCreateRow } from './broadcast-rules.ts'
import { agentBoxItem, agentsPage, boxTags, chipsOf, MEMBERS_PACK, membersArgs, membersDesks, noDeskRow, outsideAgents, type BoxAgent } from './members-box.ts'
import { CHANNEL_PANE_PREFIX, CMD, channelIdOfPane } from '../manifest.ts'
import { withInput } from '../../command-input.ts'
import { agentActs } from './agent-acts.ts'
import { paneStateOf, type PaneStateFacts } from '../../../app/shared/pane-state.ts'
import {
  NAME_PICK, PICK, GIVE_SELF, giveFolds, giveItems, RENAME_NAME_PICK, renameRow, agentLabel, channelPick, closeDialog, createRow, failedDialog, findChannel, joinItems, joinResultDialog, memberItem, memberItems, muteDialog, openGroupFolds, PANE_TEXT, pickFolds, removeDialog, reopenDialog,
  type JoinOutcome, type MemberText,
  type AgentChoice, type ChannelScope, type MemberGesture,
} from './texts.ts'
import { canModerate } from './ownership.ts'
import { USER } from '../rules.ts'
import { tellPersonName } from './person-name.ts'
import { agentMembers } from './members-ask.ts'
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
/** How long "Desfazer" stays after a gesture on several members, and the notice of one that failed in part (as the members' column). */
const MANY_UNDO_MS = 10_000
const MANY_FAIL_MS = 14_000
/** The verb of the members' box button for each gesture on several. */
const BOX_VERB = { mute: 'Calar', deafen: 'Ensurdecer', remove: 'Tirar' } as const
const START_RETRIES = 10
const START_RETRY_MS = 500

export function createDirectory(ui: TetherUi): Directory {
  let held: readonly ChannelSummary[] = []
  let ids: ReadonlyMap<string, readonly string[]> = new Map()
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = async (): Promise<readonly ChannelSummary[]> => {
    const r = await ui.daemon.request<{ channels: ChannelSummary[]; moderator?: { name: string } }>('list', { closed: true })
    tellPersonName(r)
    held = r.channels
    await readMembers(held)
    return held
  }
  // One `members` read per open channel with members, per refresh (a refresh follows a channel change, never a line).
  const readMembers = async (list: readonly ChannelSummary[]): Promise<void> => {
    const open = list.filter(c => c.closed === undefined && c.members > 0)
    const reads = await Promise.all(open.map(async (c): Promise<[string, readonly string[]] | undefined> => {
      if (c.memberIds) return [c.id, c.memberIds]
      try { return [c.id, (await ui.daemon.request<MembersAnswer>('members', agentMembers({ channel: c.id }))).members.map(m => m.id)] } catch { return undefined }
    }))
    ids = new Map(reads.filter((x): x is [string, readonly string[]] => x !== undefined))
  }
  const soon = (): void => {
    if (timer) return
    timer = setTimeout(() => { timer = undefined; void refresh().catch(() => {}) }, REFRESH_DELAY_MS)
  }
  /** A message moves its channel's `lastAt` here, for a line asks for no refresh. */
  const heard = ({ channelId, line }: LineEvent): void => {
    if (line.kind !== 'message' && line.kind !== 'poll') return
    held = held.map(c => (c.id === channelId && c.lastAt !== undefined && line.at > c.lastAt ? { ...c, lastAt: line.at } : c))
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
      ui.daemon.onEvent<LineEvent>('line', heard),
      { dispose: () => { retry.dispose(); if (timer) { clearTimeout(timer); timer = undefined } if (startTimer) { clearTimeout(startTimer); startTimer = undefined } } },
    ],
  }
}

const codeOf = (e: unknown): string => (e !== null && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : 'unknown')

/** A request that was refused: the daemon's code and, when it gave one, its own message. */
export interface Refused { code: string; reason?: string }
const refusedOf = (e: unknown): Refused => ({ code: codeOf(e), ...(e instanceof Error ? { reason: e.message } : {}) })

/** The one place a channel is created from the app: the commands and the feed both ask here. `call`: of the command an agent ran (RunContext). */
export async function createChannel(ui: TetherUi, name: string, title?: string, kind?: 'broadcast', call?: string): Promise<{ channel: ChannelSummary } | Refused> {
  try { return await ui.daemon.request<{ channel: ChannelSummary }>('create', { name, ...(title !== undefined ? { title } : {}), ...(kind ? { kind } : {}) }, { call }) } catch (e) { return refusedOf(e) }
}

/** The one place an agent is joined to a channel from the app. */
export async function joinAgent(ui: TetherUi, channelId: string, agent: string, call?: string): Promise<{ ok: true } | Refused> {
  try { await ui.daemon.request('join', { channel: channelId, agent }, { call }); return { ok: true } } catch (e) { return refusedOf(e) }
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
  /** Opens it on a desk, behind, the person staying where she is; false when it has a pane already or the desk refuses. */
  openOn(channelId: string, deskId: string, name?: string): boolean
  directory: Directory
  /** The member's menu of the channel's view (local-panes.ts `memberMenu`): the rows of the members' box take it for their bar and menu. */
  memberMenu?(channelId: string): MemberMenuSource | undefined
}

export function createCommands(ui: TetherUi, deps: CommandDeps): Disposable[] {
  const dir = deps.directory

  // `call`, all through: of the command an agent ran (RunContext), for the acts its box ends in.

  /** A request of the moderator; a refusal is told to the person and the answer is undefined. */
  const act = async <T>(what: string, name: string, args: object, call?: string): Promise<T | undefined> => {
    try { return await ui.daemon.request<T>(name, args, { call }) } catch (e) {
      await ui.dialogs.ask(failedDialog(what, codeOf(e), e instanceof Error ? e.message : undefined)).catch(() => undefined)
      return undefined
    }
  }
  const membersOf = (channel: string): Promise<MembersAnswer> => ui.daemon.request<MembersAnswer>('members', agentMembers({ channel }))

  const agents = (): AgentChoice[] => ui.agents.list().map(a => ({
    slotId: a.slotId, kind: a.kind, name: a.name, alive: a.alive, ...(a.placed === false ? { placed: false as const } : {}),
    ...(a.deskId !== undefined ? { deskId: a.deskId } : {}), ...(a.deskTitle !== undefined ? { deskTitle: a.deskTitle } : {}),
  }))
  /** The beings, read when a box opens; none when the daemon does not know the request. */
  const beings = async (): Promise<BeingChoice[]> => {
    const all = await ui.daemon.request<{ beings: BeingChoice[] }>('beings', {}).then(r => r.beings, () => [])
    for (const b of all) beingNames.set(b.id, b.name)
    return all
  }
  /** What the last read said of each being: `ui.agents` knows only the panes. */
  const beingNames = new Map<string, string>()
  /** An agent the person named: the slot id, or the name its tab shows. */
  const agentId = (ref: string): string => {
    // The person's own seat: she gives herself her voice back and joins again, and an agent of that name is not taken for her.
    if (ref === USER) return USER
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

  const create = async (arg: ChannelArg, call?: string): Promise<void> => {
    // Without a name the picker asks for it: the typed text makes the row "Criar #nome".
    const name = arg.name ?? await ui.pick.list<string>({ title: NAME_PICK.title, placeholder: NAME_PICK.placeholder, emptyText: NAME_PICK.empty, items: [], create: createRow })
    if (name === undefined) return
    const r = await createChannel(ui, name, arg.title, undefined, call)
    if ('channel' in r) { await dir.refresh().catch(() => {}); deps.open(r.channel.id, r.channel.name) }
    else await ui.dialogs.ask(failedDialog('Criar canal', r.code, r.reason)).catch(() => undefined)
  }

  /** "Criar broadcast…": the name with the `!` and the room's rules under the field; then the room opens. */
  const createBroadcast = async (arg: ChannelArg, call?: string): Promise<void> => {
    const name = arg.name ?? await ui.pick.list<string>({ title: BROADCAST_NAME_PICK.title, placeholder: BROADCAST_NAME_PICK.placeholder, emptyText: BROADCAST_NAME_PICK.empty, items: [], create: broadcastCreateRow })
    if (name === undefined) return
    const r = await createChannel(ui, name, arg.title, 'broadcast', call)
    if ('channel' in r) { await dir.refresh().catch(() => {}); deps.open(r.channel.id, r.channel.name) }
    else await ui.dialogs.ask(failedDialog('Criar broadcast', r.code, r.reason)).catch(() => undefined)
  }

  // ---------- the gestures on an agent: channel, then agent ----------

  const SCOPE_TEXT = { join: PICK.join, remove: PICK.remove, mute: PICK.mute, unmute: PICK.unmute, deafen: PICK.deafen, undeafen: PICK.undeafen } as const
  const AGENT_TEXT = { join: PICK.agentJoin, remove: PICK.agentRemove, mute: PICK.agentMute, unmute: PICK.agentUnmute, deafen: PICK.agentDeafen, undeafen: PICK.agentUndeafen } as const
  const WHAT = { join: 'Chamar agente', remove: 'Tirar agente', mute: 'Calar agente', unmute: 'Devolver a voz', deafen: 'Ensurdecer agente', undeafen: 'Devolver a audição' } as const

  // ---------- the members' box (the core's rich picker, in pages) ----------

  /** The member ids of a channel: the directory's, read at its last refresh; asked when it has none (a channel just made). */
  const memberIdsOf = async (channel: ChannelSummary): Promise<string[]> =>
    [...(dir.memberIds().get(channel.id) ?? (channel.members > 0 ? (await membersOf(channel.id)).members.map(m => m.id) : []))]

  /** The state of each pane and its desk, read once per opening from the tree (not per row). */
  const paneFacts = (): Map<string, { desk: string; facts: PaneStateFacts }> => {
    const out = new Map<string, { desk: string; facts: PaneStateFacts }>()
    for (const d of ui.desks.tree().desks) for (const p of d.panes) out.set(p.id, { desk: d.id, facts: { attention: p.attention, busy: p.busy, asleep: p.asleep, suspended: p.suspended, exited: p.exited, deskAsleep: d.asleep } })
    return out
  }

  /**
   * The rich box of a channel's members. `pack` (the box of the count and of "Juntar agente…"): a chip "membros · N" that, on, lists
   * the members in pages from the daemon and, off, every agent of the tether (the members marked, never answered); `packOn` says
   * whether it starts on. Without `pack`, only the members (the gestures on them). `seen` keeps what the pages said of each member.
   */
  async function membersBox(channel: ChannelSummary, o: { title: string; placeholder: string; empty: string; confirmLabel: string; confirmHint: string; pack?: { on: boolean }; seen?: Map<string, MemberInfo & MemberFacts> }): Promise<string[] | undefined> {
    const ids = await memberIdsOf(channel)
    const inside = new Set(ids)
    const tree = ui.desks.tree().desks
    const facts = paneFacts()
    const ownerId = channel.owner.kind === 'agent' ? channel.owner.id : undefined
    const emblemOf = (id: string) => ui.panes.personEmblem(id)
    const kindOf = (id: string) => ui.agents.get(id)?.kind
    // The members with no desk (live sessions no pane shows), read once per opening: the daemon lists them last, under "Sem mesa".
    const loose = ids.filter(id => ui.agents.get(id)?.placed === false)
    const looseSet = new Set(loose)
    const memberPage = async (q: PickPageQuery): Promise<{ items: PickItem<string>[]; next?: string }> => {
      const r = await ui.daemon.request<MembersPageAnswer>('members', membersArgs(channel.id, q, undefined, loose))
      for (const m of r.items) o.seen?.set(m.id, m)
      const items = r.items.map(m => noDeskRow(memberItem(m, ownerId, emblemOf, kindOf, () => (m.ended ? undefined : m.state)), looseSet.has(m.id)))
      return { items, ...(r.next !== undefined ? { next: r.next } : {}) }
    }
    // The beings and agents outside the channel, grouped as the join's list was (the active desk, the other desks, the drawer, "Sem mesa", "Parados"), and who the
    // channel took out marked: read once per opening (the removed ids are one `members` request, asked at the first page).
    let everyone: BoxAgent[] | undefined
    const deskList = ui.desks.list()
    const order = { active: ui.desks.activeId(), desks: deskList.map(d => d.id) }
    const asleepDesks = new Set(deskList.filter(d => d.asleep).map(d => d.id))
    const deskTitles = new Map(tree.map(d => [d.id, d.name]))
    const agentPage = async (q: PickPageQuery): Promise<{ items: PickItem<string>[]; next?: string }> => {
      if (!everyone) {
        const [out, there] = await Promise.all([membersOf(channel.id).then(r => r.removed ?? [], () => [] as string[]), beings()])
        const removed = new Set(out)
        const called = there.map((b): BoxAgent => ({ id: b.id, name: b.name, kind: '', type: b.type, online: b.online, ...(removed.has(b.id) ? { removed: true } : {}) }))
        everyone = [...called, ...ui.agents.list().map((a): BoxAgent => {
          const f = facts.get(a.slotId)
          const v = f ? paneStateOf(f.facts) : undefined
          const desk = f ? f.desk : a.deskId
          const title = desk !== undefined ? (a.deskTitle ?? deskTitles.get(desk)) : undefined
          return {
            id: a.slotId, name: a.name, kind: a.kind, ...(desk !== undefined ? { desk } : {}), ...(title !== undefined ? { deskTitle: title } : {}),
            ...(v ? { state: v.state } : {}), ...(!a.alive || v?.mark === 'ended' ? { ended: true } : {}), ...(a.placed === false && a.alive ? { noDesk: true } : {}),
            ...(f?.facts.deskAsleep || (desk !== undefined && asleepDesks.has(desk)) ? { deskAsleep: true } : {}), ...(removed.has(a.slotId) ? { removed: true } : {}),
          }
        })]
      }
      const r = agentsPage(outsideAgents(everyone, inside), q, undefined, order)
      return { items: r.items.map(a => agentBoxItem(a, emblemOf, order)), ...(r.next !== undefined ? { next: r.next } : {}) }
    }
    // The box of the members (the count's, "Juntar agente…"): each member's row has the bar and the menu of the channel's view.
    const menu = o.pack ? deps.memberMenu?.(channel.id) : undefined
    const chosen = await ui.pick.many<string>({
      title: o.title, placeholder: o.placeholder, emptyText: o.empty, items: [],
      ...(menu ? {
        rowMenu: (item: PickItem<string>, at?: { x: number; y: number }) => menu.rows(item.value, at) ?? [], rowMenuSurface: memberSurface(true),
        rowInPlace: (id: string) => MEMBER_IN_PLACE.has(id), onDidChange: menu.onDidChange,
      } : {}),
      confirmLabel: o.confirmLabel, confirmHint: o.confirmHint,
      tags: boxTags(membersDesks(tree, inside), o.pack ? ids.length : undefined),
      ...(o.pack ? { held: ids, ...(o.pack.on ? { tagsOn: [MEMBERS_PACK] } : {}) } : {}),
      page: q => (!o.pack || chipsOf(q.tags).pack ? memberPage(q) : agentPage(q)),
    })
    return chosen
  }

  /** "Membros de #canal": the box over the conversation with the members' pack on; marking agents outside and confirming calls them. */
  async function members(arg: ChannelArg, call?: string): Promise<void> {
    const ch = await channelFor(arg, 'joinable', PICK.members, 'Membros do canal', activeChannel())
    if (!ch) return
    await dir.refresh().catch(() => {})
    // The box's empty words show only with no chip on, that is, on the list of the agents outside.
    const text = { ...PICK.agentMembers(ch.name), empty: PICK.agentJoin(ch.name, ui.agents.list().length === 0).empty }
    const chosen = await membersBox(ch, { ...text, confirmLabel: 'Chamar', confirmHint: 'chama', pack: { on: true } })
    if (chosen && chosen.length > 0) await joinAll(ch, chosen, call)
  }

  /**
   * A gesture on several members at once (Calar, Ensurdecer, Tirar): the box of the members, then one request per member, in order,
   * each the same request as for one (no new protocol). Tirar asks first, as for one; the notice offers "Desfazer" (batch-rules).
   */
  async function manyAct(kind: 'mute' | 'deafen' | 'remove', channel: ChannelSummary, call?: string): Promise<'done' | 'back'> {
    const text = AGENT_TEXT[kind](channel.name)
    const seen = new Map<string, MemberInfo & MemberFacts>()
    const chosen = await membersBox(channel, { ...text, confirmLabel: BOX_VERB[kind], confirmHint: BOX_VERB[kind].toLowerCase(), seen })
    if (!chosen) return 'back'
    const ownerId = channel.owner.kind === 'agent' ? channel.owner.id : undefined
    const nameOf = (id: string): string => seen.get(id)?.name ?? ui.agents.nameOf(id)
    const member = (id: string) => { const m = seen.get(id); return { id, name: nameOf(id), owner: id === ownerId, muted: m?.muted === true, deafened: m?.deafened === true } }
    let ids = chosen.filter(id => affects(kind, member(id)))
    let note = ''
    if (kind === 'remove') {
      if (ids.length === 1) {
        const answer = await memberText(channel, ids[0]!)
        if (!answer) return 'done'
        const a = await ui.dialogs.ask(removeDialog(answer)).catch(() => undefined)
        if (a?.choice !== 'remove') return 'done'
      } else if (ids.length > 1) {
        // The owner never goes in a batch (as in the members' column): he leaves alone, with the dialog that says he gives the channel up.
        if (ownerId !== undefined && ids.includes(ownerId)) { ids = ids.filter(id => id !== ownerId); note = ` ${OWNER_BLOCKS_REMOVE}.` }
        const a = await ui.dialogs.ask(removeBatchDialog(ids.map(nameOf), channel.name)).catch(() => undefined)
        if (a?.choice !== 'remove') return 'done'
      }
    }
    if (ids.length === 0) return 'done'
    const res = await askEach(channel.id, kind, ids, nameOf, call)
    await dir.refresh().catch(() => {})
    if (ids.length === 1 && res.failed.length === 1) {
      await ui.dialogs.ask(failedDialog(WHAT[kind], res.failed[0]!.code, res.failed[0]!.reason)).catch(() => undefined)
      return 'done'
    }
    const undo = res.ok.length > 0 ? undoPlan(kind, res.ok) : undefined
    const words = (res.failed.length > 0 ? failureText(kind, res.failed, res.ok.length) : doneText(kind, res.ok.map(nameOf))) + note
    ui.toast.show({
      text: words, ms: res.failed.length > 0 ? MANY_FAIL_MS : MANY_UNDO_MS,
      ...(undo ? { action: { label: 'Desfazer', run: () => { void askEach(channel.id, undo.kind === 'join' ? 'join' : undo.act, undo.ids, nameOf).then(back => {
        if (back.failed.length > 0) ui.toast.show({ text: failureText(kind, back.failed, back.ok.length, 'desfazer'), ms: MANY_FAIL_MS })
        void dir.refresh().catch(() => {})
      }) } } } : {}),
    })
    return 'done'
  }

  /** One request per member, in order; the refusals are told one by one by the caller. */
  async function askEach(channel: string, act: BatchAct | 'join', ids: readonly string[], nameOf: (id: string) => string, call?: string): Promise<{ ok: string[]; failed: BatchFailure[] }> {
    const ok: string[] = []
    const failed: BatchFailure[] = []
    for (const agent of ids) {
      try { await ui.daemon.request(act, { channel, agent }, { call }); ok.push(agent) } catch (e) {
        failed.push({ name: nameOf(agent), code: codeOf(e), ...(e instanceof Error && e.message ? { reason: e.message } : {}) })
      }
    }
    return { ok, failed }
  }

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
        return memberItems(a.members, ownerId, kind as MemberGesture | 'deafen' | 'undeafen', emblemOf, id => ui.agents.get(id)?.kind, stateOf)
      },
    }
  }

  async function gesture(kind: keyof typeof AGENT_TEXT, arg: ChannelArg, call?: string): Promise<void> {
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
          const id = await ui.pick.list(channelSpec(list, 'joinable', SCOPE_TEXT.join))
          if (id === undefined) return
          channel = list.find(c => c.id === id)
          if (!channel) return
        }
        await dir.refresh().catch(() => {})
        const chosen = await membersBox(channel, { ...PICK.agentJoin(channel.name, ui.agents.list().length === 0), confirmLabel: 'Chamar', confirmHint: 'chama', pack: { on: false } })
        if (chosen) { if (chosen.length > 0) await joinAll(channel, chosen, call); return }
        if (!asked) return
        channel = undefined
      }
    }
    if ((kind === 'remove' || kind === 'mute' || kind === 'deafen') && agent === undefined) {
      // Channel (when not given), then the members to mark; Esc in the box goes back to the channels when they were asked.
      const asked = channel === undefined
      for (;;) {
        if (!channel) {
          const id = await ui.pick.list(channelSpec(list, 'open', SCOPE_TEXT[kind]))
          if (id === undefined) return
          channel = list.find(c => c.id === id)
          if (!channel) return
        }
        if (await manyAct(kind, channel, call) === 'done' || !asked) return
        channel = undefined
      }
    }
    if (!channel && agent === undefined) {
      const spec = channelSpec(list, kind === 'join' ? 'joinable' : 'open', SCOPE_TEXT[kind])
      const r = await ui.pick.steps(spec, id => agentSpec(kind, list.find(c => c.id === id)!))
      if (!r) return
      channel = list.find(c => c.id === r.first)
      agent = r.second
    } else if (!channel) {
      const id = await ui.pick.list(channelSpec(list, kind === 'join' ? 'joinable' : 'open', SCOPE_TEXT[kind]))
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
    await act(agent !== USER ? what : kind === 'join' ? PANE_TEXT.comeBack : kind === 'unmute' ? PANE_TEXT.unmuteMe : what, kind, { channel: channel.id, agent }, call)
    await dir.refresh().catch(() => {})
  }

  /** One `join` request per agent, in order. All in: no dialog. One alone that fails: the usual dialog. Some fail: one result dialog. */
  async function joinAll(channel: ChannelSummary, agentIds: readonly string[], call?: string): Promise<void> {
    const outcomes: JoinOutcome[] = []
    for (const id of agentIds) {
      const name = beingNames.get(id) ?? ui.agents.nameOf(id)
      const r = await joinAgent(ui, channel.id, id, call)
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

  async function close(arg: ChannelArg, call?: string): Promise<void> {
    const ch = await channelFor(arg, 'common-open', PICK.close, 'Encerrar canal')
    if (!ch) return
    if (arg.confirmed !== true) {
      const a = await ui.dialogs.ask(closeDialog({ channel: ch.name, members: ch.members })).catch(() => undefined)
      if (a?.choice !== 'close') return
    }
    await act('Encerrar canal', 'close', { channel: ch.id }, call)
    await dir.refresh().catch(() => {})
  }

  async function reopen(arg: ChannelArg, call?: string): Promise<void> {
    const ch = await channelFor(arg, 'closed', PICK.reopen, 'Reabrir canal')
    if (!ch) return
    if (arg.confirmed !== true) {
      const a = await ui.dialogs.ask(reopenDialog({ channel: ch.name, members: ch.members })).catch(() => undefined)
      if (a?.choice !== 'reopen') return
    }
    await act('Reabrir canal', 'reopen', { channel: ch.id }, call)
    await dir.refresh().catch(() => {})
  }

  // ---------- give ----------

  async function give(arg: ChannelArg, call?: string): Promise<void> {
    const ch = await channelFor(arg, 'givable', PICK.give, 'Dar canal', activeChannel())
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
          const called = (await beings()).map((b): AgentChoice => ({ slotId: b.id, kind: '', name: b.name, alive: true, type: b.type, online: b.online }))
          return giveItems([...called, ...agents()], new Set(a.members.map(m => m.id)), ownerId, ui.desks.activeId(), id => ui.panes.personEmblem(id), { desks, panes })
        },
      })
    }
    if (to === undefined) return
    await act(to === GIVE_SELF ? 'Tornar-se dono do canal' : 'Dar canal', 'give', { channel: ch.id, to }, call)
    await dir.refresh().catch(() => {})
  }

  // ---------- rename ----------

  async function rename(arg: ChannelArg, call?: string): Promise<void> {
    // From the palette, inside a channel's pane: the list opens with that channel featured (one Enter more); the pane's own menu names it.
    const ch = await channelFor(arg, 'open', PICK.rename, 'Renomear canal', activeChannel())
    if (!ch) return
    const text = RENAME_NAME_PICK(ch.name)
    const name = arg.name ?? await ui.pick.list<string>({ title: text.title, placeholder: text.placeholder, emptyText: text.empty, items: [], create: renameRow })
    if (name === undefined) return
    await act('Renomear canal', 'rename', { channel: ch.id, name }, call)
    await dir.refresh().catch(() => {})
  }

  const handlers: Array<[string, (arg: ChannelArg, call?: string) => Promise<void>]> = [
    [CMD.open, open], [CMD.create, create], [CMD.createBroadcast, createBroadcast],
    [CMD.join, (a, call) => gesture('join', a, call)], [CMD.remove, (a, call) => gesture('remove', a, call)],
    [CMD.mute, (a, call) => gesture('mute', a, call)], [CMD.unmute, (a, call) => gesture('unmute', a, call)],
    [CMD.deafen, (a, call) => gesture('deafen', a, call)], [CMD.undeafen, (a, call) => gesture('undeafen', a, call)], [CMD.members, members],
    [CMD.close, close], [CMD.reopen, reopen], [CMD.rename, rename], [CMD.give, give],
  ]
  // Run inside a channel's pane, a command without `channel` acts on that channel (no "which channel?" step), where she commands it.
  const activeChannel = (): string | undefined => {
    const id = ui.panes.activeId()
    return id !== undefined && id.startsWith(CHANNEL_PANE_PREFIX) ? channelIdOfPane(id) : undefined
  }
  const ASKS_CHANNEL = new Set<string>([CMD.join, CMD.remove, CMD.mute, CMD.unmute, CMD.deafen, CMD.undeafen, CMD.members, CMD.close, CMD.reopen])
  const acts = agentActs(ui, { directory: dir, openOn: deps.openOn, memberText })
  const disposables: Disposable[] = handlers.map(([id, fn]) =>
    ui.commands.registerCommand(id, withInput(acts[id]!, (_source, raw, ctx) => {
      const arg = argOf(raw)
      const here = arg.channel === undefined && ASKS_CHANNEL.has(id) ? activeChannel() : undefined
      const refused = here !== undefined && dir.list().some(c => c.id === here && !canModerate(c))
      return fn(here !== undefined && !refused ? { ...arg, channel: here } : arg, ctx?.call)
    })))

  // Test hook: fires a command as a menu does (a picker waits for the person, so it never resolves with the flow).
  ui.test.expose('run', (id: string, raw?: unknown): void => { void ui.commands.run(id, raw) })
  return disposables
}
