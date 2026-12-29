// The words and the rows of the channel commands (U2), as pure functions: the picker's items, the confirmation dialogs and the
// refusals in plain language. No DOM and no daemon, so a unit test reads them. Words on the screen are Portuguese (P12: dono,
// membro, moderador, calado).
import { hueOf } from '../../../app/renderer/agent-hue.ts'
import { whoIs, type UserType } from '../../../app/renderer/agent-identity-rules.ts'
import { AGENT_NAME_TEXT, agentNameMenu, goRows } from '../../../app/renderer/agent-name-menu.ts'
import type { DialogSpec } from '../../../app/shared/dialog.ts'
import { PANE_STATE_TEXT, paneStateOf, type PaneState, type PaneStateFacts } from '../../../app/shared/pane-state.ts'
import type { PaneEmblem, PickItem, PickSpec } from '../../../app/renderer/ext-api.ts'
import type { ChannelSummary, MemberInfo } from '../daemon/requests.ts'
import { GROUP_IDS, GROUP_LABELS, channelGroupFolds, createGroupFolds, groupChannels, type GroupFolds, type GroupId } from './channel-groups.ts'
import { isNumberName, isRoomName, NUMBER_NAME_TEXT } from '../rules.ts'
import { flipRows } from './flip-rules.ts'
import { compareNamed } from './names.ts'
import { canModerate, isHers, ownerNow } from './ownership.ts'
import { NOTIFY_LABEL, type NotifyLevel } from './notify-rules.ts'
import { membersCount, silent, type EmblemReader, type MembersAnswer } from './view-model.ts'

/** The picker's icon for a channel row, and the icons of the menus (names of app/renderer/icons.ts: the core's table). */
export const ICON = {
  channel: 'chats-circle', join: 'user-plus', remove: 'user-minus', mute: 'speaker-slash', unmute: 'speaker-high', deafen: 'ear-slash', undeafen: 'ear',
  close: 'prohibit', reopen: 'arrow-counter-clockwise', closed: 'lock',
} as const

/** What each command asks in its pickers. */
export const PICK = {
  open: { title: 'Abrir canal', placeholder: 'Buscar canal', empty: 'Não há canais ainda.' },
  join: { title: 'Chamar agente a que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  remove: { title: 'Tirar agente de que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  mute: { title: 'Calar agente em que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  unmute: { title: 'Devolver a voz em que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  deafen: { title: 'Ensurdecer agente em que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  undeafen: { title: 'Devolver a audição em que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  members: { title: 'Ver os membros de que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos.' },
  close: { title: 'Encerrar que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos para encerrar.' },
  reopen: { title: 'Reabrir que canal?', placeholder: 'Buscar canal', empty: 'Não há canais encerrados para reabrir.' },
  rename: { title: 'Renomear que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos para renomear.' },
  give: { title: 'Dar que canal?', placeholder: 'Buscar canal', empty: 'Não há canais abertos para dar.' },
  agentGive: (channel: string) => ({ title: `Dar #${channel} a quem?`, placeholder: 'Buscar agente ou alma', empty: 'Não há guia de agente aberta. Abra um agente numa mesa e ele aparece aqui.' }),
  agentJoin: (channel: string, noAgents = false) => ({
    title: `Chamar para #${channel}`, placeholder: 'Buscar agente ou alma',
    empty: noAgents ? 'Não há guia de agente aberta. Abra um agente numa mesa e ele aparece aqui.' : 'Nenhum agente fora do canal.',
  }),
  agentRemove: (channel: string) => ({ title: `Tirar de #${channel}`, placeholder: 'Buscar membro', empty: 'Não há ninguém para tirar.' }),
  agentMute: (channel: string) => ({ title: `Calar em #${channel}`, placeholder: 'Buscar membro', empty: 'Ninguém para calar: todos já estão calados.' }),
  agentUnmute: (channel: string) => ({ title: `Devolver a voz em #${channel}`, placeholder: 'Buscar membro', empty: 'Não há calados neste canal.' }),
  agentDeafen: (channel: string) => ({ title: `Ensurdecer em #${channel}`, placeholder: 'Buscar membro', empty: 'Ninguém para ensurdecer: todos já estão fora da conversa.' }),
  agentUndeafen: (channel: string) => ({ title: `Devolver a audição em #${channel}`, placeholder: 'Buscar membro', empty: 'Não há ensurdecidos neste canal.' }),
  agentMembers: (channel: string) => ({ title: `Membros de #${channel}`, placeholder: 'Buscar agente ou alma', empty: 'Ninguém com esses filtros.' }),
} as const

/** Which channels a command's first step lists. */
export type ChannelScope = 'all' | 'open' | 'closed' | 'common-open' | 'joinable' | 'givable'

/**
 * The channels a scope keeps: but for 'all', the ones she commands; only hers are given. The desk's channel never closes, reopens or
 * is given by hand (C17).
 */
export function inScope(every: readonly ChannelSummary[], scope: ChannelScope): ChannelSummary[] {
  if (scope === 'all') return [...every]
  const list = every.filter(canModerate)
  switch (scope) {
    case 'open': return list.filter(c => !c.closed)
    case 'closed': return list.filter(c => c.closed && c.desk === undefined)
    // The channels an agent can be called into: the daemon refuses joining a broadcast.
    case 'joinable': return list.filter(c => !c.closed && c.kind !== 'broadcast')
    case 'common-open': return list.filter(c => !c.closed && c.desk === undefined)
    case 'givable': return list.filter(c => !c.closed && c.desk === undefined && isHers(c))
  }
}

const ownerName = (c: ChannelSummary): string => { const o = ownerNow(c); return o.kind === 'agent' ? o.name : 'Você' }

/** "4 membros · dono: Atrium", with the channel's condition first. */
export function channelDetail(c: ChannelSummary): string {
  const parts: string[] = []
  if (c.closed) parts.push('encerrado · só leitura')
  else if (c.desk !== undefined) parts.push('canal da mesa')
  // A closed channel keeps no members: the count would read "0".
  if (!c.closed) parts.push(membersCount(c.members, c), `dono: ${ownerName(c)}`)
  return parts.join(' · ')
}

/** The channel as a picker row: `#name`, the members' count and the owner (P2: the count is how the person tells them apart). */
export function channelItem(c: ChannelSummary): PickItem<string> {
  return {
    value: c.id, label: `#${c.name}`, detail: channelDetail(c),
    icon: c.closed ? ICON.closed : ICON.channel,
    ...(c.owner.kind === 'agent' ? { hue: hueOf(c.owner.id) } : {}),
  }
}

/**
 * The first step: the desk's own channel on top (featured, outside the groups) when the scope keeps it and it is open, then
 * the groups (Conversas, Mesas, Efforts, Encerrados), each in the rule's order (channel-groups.ts).
 */
export function channelPick(list: readonly ChannelSummary[], scope: ChannelScope, deskId: string | undefined, active?: string): { featured?: PickItem<string>; items: PickItem<string>[] } {
  const kept = inScope(list, scope)
  // The channel of the active pane, when asked, leads; else the desk's own channel.
  const here = (active === undefined ? undefined : kept.find(c => c.id === active)) ?? (deskId === undefined ? undefined : kept.find(c => c.desk === deskId && !c.closed))
  const rest = kept.filter(c => c !== here)
  const items = groupChannels(rest).flatMap(g => g.rows.map(c => ({ ...channelItem(c), group: g.label })))
  return { ...(here ? { featured: channelItem(here) } : {}), items }
}

/** A guard of the groups that lives in memory only: every group starts open and nothing is kept (the "Reabrir" picker). */
export function openGroupFolds(): GroupFolds {
  return createGroupFolds({ storage: () => ({ getItem: () => '[]', setItem: () => {} }) })
}

/** A `GroupFolds` (default: the kept choice) as the picker's `folds`: the picker speaks the group's label, the guard its id. */
export function pickFolds(folds: GroupFolds = channelGroupFolds): NonNullable<PickSpec<string>['folds']> {
  const idOf = (label: string): GroupId | undefined => GROUP_IDS.find(id => GROUP_LABELS[id] === label)
  return {
    closed: label => { const id = idOf(label); return id !== undefined && folds.isClosed(id) },
    set: (label, closed) => { const id = idOf(label); if (id !== undefined) folds.set(id, closed) },
  }
}

/** A channel the person named (by id, or by the name with or without the `#`). */
export function findChannel(list: readonly ChannelSummary[], ref: string): ChannelSummary | undefined {
  const byId = list.find(c => c.id === ref)
  if (byId) return byId
  const name = ref.replace(/^#/, '')
  return list.find(c => c.name === name && !c.closed) ?? list.find(c => c.name === name)
}

/** The row's `emblem` field for the agent with this id: the emblem its tab wears, or nothing. */
function emblemField(id: string, emblemOf: EmblemReader | undefined): { emblem?: PaneEmblem } {
  const emblem = emblemOf?.(id)
  return emblem ? { emblem } : {}
}

/** Reads the engine (the agent's kind: 'claude', 'soul'…) of a member by its id; undefined when the app does not know it. */
export type KindReader = (id: string) => string | undefined

/** The row's `engine` field for the member with this id, or nothing (the row then has no engine icon). */
function engineField(id: string, kindOf: KindReader | undefined): { engine?: string } {
  const kind = kindOf?.(id)
  return kind ? { engine: kind } : {}
}

/** Reads the state of the pane behind a member (the app's one state of a pane); undefined when it has none or says nothing. */
export type StateReader = (id: string) => PaneState | undefined

/** The row's `state` field (the picker's right end, beside the identity on the left), or nothing. */
function stateField(id: string, stateOf: StateReader | undefined): { state?: PaneState } {
  const state = stateOf?.(id)
  return state ? { state } : {}
}

/** The agent panes the person can add: alive, not in the channel, not removed from the question (they come back by a join). */
export interface AgentChoice {
  slotId: string; kind: string; name: string; deskId?: string; deskTitle?: string; alive: boolean
  /** `false`: a live agent no pane shows (it runs outside any desk, drawer or pad). */
  placed?: false
  /** What it is, when it is not an agent. */
  type?: UserType
  /** Only of a being, which has no pane: whether it is connected now. */
  online?: boolean
}

/** An agent of a pane says its engine; a being has none. */
export function agentLabel(a: Pick<AgentChoice, 'kind' | 'name' | 'online'>): string {
  return a.online === undefined ? `${a.name} · ${a.kind}` : a.name
}

/** The heading of the beings in the boxes that choose someone, by what each says it is. */
export const beingGroup = (type: UserType | undefined): string => (type === 'soul' ? 'Almas' : 'Agentes de fora')
export const presenceMark = (online: boolean): string => (online ? 'no ar' : 'fora do ar')

/** What the join's list knows besides the agents: who the daemon says was taken out, and the desks (order and sleep). */
export interface JoinContext {
  /** Ids the channel took out (`members.removed`): they come back by a join (C18) and the row says so. */
  removed?: ReadonlySet<string>
  /** The queue's desks in order; a sleeping one marks its agents "mesa dormindo". */
  desks?: readonly { id: string; asleep: boolean }[]
  /** What the desks' tree says of each pane, by pane (= agent slot) id: attention, busy, asleep, exited. The sleep of a desk comes from `desks`. */
  panes?: ReadonlyMap<string, Omit<PaneStateFacts, 'deskAsleep'>>
}

export const JOIN_GROUP = { drawer: 'Gaveta e blocos', noDesk: 'Sem mesa', stopped: 'Parados' } as const
export const JOIN_MARK = { removed: 'tirado deste canal', stopped: 'parado', asleep: `mesa ${PANE_STATE_TEXT.asleep}`, noDesk: 'sem mesa' } as const

/**
 * The join's list (G5): every agent pane outside the channel. Groups in order: the active desk ("Nesta mesa · nome"), the
 * other desks ("Mesa · nome", in the queue's order), "Gaveta e blocos" (panes with no desk), "Sem mesa" (live agents no pane
 * shows, marked "sem mesa"), and last "Parados": a stopped
 * agent or one of a sleeping desk, still joinable (it reads what it missed when it wakes). A row says only what is worth
 * saying: "tirado deste canal", "parado", "mesa dormindo".
 */
export function joinItems(agents: readonly AgentChoice[], inside: ReadonlySet<string>, deskId: string | undefined, emblemOf?: EmblemReader, ctx: JoinContext = {}): PickItem<string>[] {
  const out = agents.filter(a => !inside.has(a.slotId))
  const asleepDesk = (a: AgentChoice): boolean => a.deskId !== undefined && ctx.desks?.find(d => d.id === a.deskId)?.asleep === true
  const stopped = (a: AgentChoice): boolean => !a.alive || asleepDesk(a)
  // A desk's rank: the active one first, then the queue's order, then first appearance among the agents.
  const seen: string[] = []
  for (const a of out) if (a.deskId !== undefined && a.deskId !== deskId && !seen.includes(a.deskId)) seen.push(a.deskId)
  const rank = (a: AgentChoice): number => {
    if (a.online !== undefined) return a.type === 'soul' ? -3 : -2
    if (a.placed === false) return Number.MAX_SAFE_INTEGER + 1
    if (a.deskId === undefined) return Number.MAX_SAFE_INTEGER
    if (a.deskId === deskId) return -1
    const q = ctx.desks?.findIndex(d => d.id === a.deskId) ?? -1
    return q >= 0 ? q : 10_000 + seen.indexOf(a.deskId)
  }
  const groupOf = (a: AgentChoice): string => {
    if (a.online !== undefined) return beingGroup(a.type)
    if (stopped(a)) return JOIN_GROUP.stopped
    if (a.placed === false) return JOIN_GROUP.noDesk
    if (a.deskId === undefined) return JOIN_GROUP.drawer
    return `${a.deskId === deskId ? 'Nesta mesa' : 'Mesa'} · ${a.deskTitle ?? a.deskId}`
  }
  const marks = (a: AgentChoice): string[] => [
    ...(ctx.removed?.has(a.slotId) ? [JOIN_MARK.removed] : []),
    ...(a.placed === false && a.alive ? [JOIN_MARK.noDesk] : []),
    ...(!a.alive ? [JOIN_MARK.stopped] : []), ...(asleepDesk(a) ? [JOIN_MARK.asleep] : []),
    ...(a.online !== undefined ? [presenceMark(a.online)] : []),
  ]
  // The state the picker shows at the row's right end: the pane's own facts and its desk's sleep. A stopped agent that is not asleep
  // says "parado" in the detail instead; an agent no pane shows has no facts, so it says nothing.
  const stateOf = (a: AgentChoice): PaneState | undefined => {
    const facts = ctx.panes?.get(a.slotId)
    if (!facts && !asleepDesk(a)) return undefined
    const v = paneStateOf({ ...facts, deskAsleep: asleepDesk(a) })
    return v.mark === 'ended' ? undefined : v.state
  }
  const row = (a: AgentChoice): PickItem<string> => {
    const m = marks(a)
    const state = stateOf(a)
    return {
      ...(state ? { state } : {}),
      value: a.slotId, label: agentLabel(a), ...(a.online === undefined ? { engine: a.kind } : {}), letter: a.name.charAt(0).toUpperCase() || '?', hue: hueOf(a.slotId),
      ...(m.length > 0 ? { detail: m.join(' · ') } : {}), group: groupOf(a), ...emblemField(a.slotId, emblemOf), ...(a.type ? { type: a.type } : {}),
    }
  }
  // Groups keep their fixed order (the desk's rank); inside each group the rows are alphabetical (stable by pane id).
  const byDesk = (x: AgentChoice, y: AgentChoice): number => rank(x) - rank(y) || compareNamed({ name: agentLabel(x), id: x.slotId }, { name: agentLabel(y), id: y.slotId })
  return [...out.filter(a => !stopped(a)).sort(byDesk), ...out.filter(stopped).sort(byDesk)].map(row)
}

/** The person's own row in the give list: taking the channel back. The value is `user`, as the daemon reads it. */
export const GIVE_SELF = 'user'

/** The give's two groups: who is in the channel (open) and everyone else (folded until the person opens it). */
export const GIVE_GROUP = { members: 'No canal', others: 'Outros agentes' } as const
const GIVE_FOLDS_KEY = 'tether.channels.giveFolds'
type FoldStore = { getItem(k: string): string | null; setItem(k: string, v: string): void }

/**
 * The give picker's own fold guard, apart from the channel list's: only "Outros agentes" folds, and starts folded; the choice is
 * kept (`open` or `closed`). Never throws; without a storage the choice lives in memory.
 */
export function giveFolds(storage: () => FoldStore | undefined = () => { try { return globalThis.localStorage } catch { return undefined } }): NonNullable<PickSpec<string>['folds']> {
  const read = (): boolean => { try { return storage()?.getItem(GIVE_FOLDS_KEY) !== 'open' } catch { return true } }
  let closed: boolean | undefined
  return {
    closed: label => label === GIVE_GROUP.others && (closed ??= read()),
    set: (label, value) => {
      if (label !== GIVE_GROUP.others) return
      closed = value
      try { storage()?.setItem(GIVE_FOLDS_KEY, value ? 'closed' : 'open') } catch { /* memory only */ }
    },
  }
}

/**
 * The give's list: "Você" first (the person takes the channel back; not offered when it is hers already), then the members
 * ("No canal", open), the beings outside it in their own groups, and every other agent pane ("Outros agentes", folded; the desk is
 * said in the row). The owner is not offered.
 */
export function giveItems(agents: readonly AgentChoice[], members: ReadonlySet<string>, ownerId: string | undefined, deskId: string | undefined, emblemOf?: EmblemReader, ctx: JoinContext = {}): PickItem<string>[] {
  const rows = joinItems(agents, new Set(ownerId === undefined ? [] : [ownerId]), deskId, emblemOf, ctx)
  const inside = rows.filter(r => members.has(r.value)).map(r => ({ ...r, group: GIVE_GROUP.members }))
  const beings = new Set(agents.filter(a => a.online !== undefined).map(a => a.slotId))
  const outside = rows.filter(r => !members.has(r.value)).map(r => {
    if (beings.has(r.value)) return r
    const where = r.group && r.group !== JOIN_GROUP.stopped ? r.group : undefined
    const detail = [...(where ? [where] : []), ...(r.detail ? [r.detail] : [])].join(' · ')
    return { ...r, group: GIVE_GROUP.others, ...(detail ? { detail } : {}) }
  })
  const self: PickItem<string> = { value: GIVE_SELF, label: 'Você', letter: 'V', hue: hueOf(GIVE_SELF), type: 'human', detail: 'a pessoa retoma o canal' }
  return [...(ownerId === undefined ? [] : [self]), ...inside, ...outside]
}

/** Which of the members a gesture offers. */
export type MemberGesture = 'remove' | 'mute' | 'unmute'

/** The second step of remove, mute and unmute: the owner first, as the pane lists them; muted ones only for "devolver a voz". */
export function memberItems(members: readonly MemberInfo[], ownerId: string | undefined, gesture: MemberGesture | 'deafen' | 'undeafen', emblemOf?: EmblemReader, kindOf?: KindReader, stateOf?: StateReader): PickItem<string>[] {
  const kept = members.filter(m => (gesture === 'unmute' ? m.muted : gesture === 'mute' ? !m.muted : gesture === 'undeafen' ? m.deafened === true : gesture === 'deafen' ? m.deafened !== true : true))
  const ordered = [...kept].sort(compareNamed)
  return ordered.map(m => memberItem(m, ownerId, emblemOf, kindOf, stateOf))
}

/** One member as a picker row: the identity (what it is, letter, hue, emblem, engine), what it is in the channel and the state of its pane. */
export function memberItem(m: Pick<MemberInfo, 'id' | 'type' | 'name' | 'muted' | 'by' | 'deafened'>, ownerId: string | undefined, emblemOf?: EmblemReader, kindOf?: KindReader, stateOf?: StateReader): PickItem<string> {
  return {
    ...stateField(m.id, stateOf),
    value: m.id, label: m.name, type: whoIs(m.id, m.type), letter: m.name.charAt(0).toUpperCase() || '?', hue: hueOf(m.id),
    detail: [...(m.id === ownerId ? ['dono'] : []), ...(m.muted ? ['calado'] : []), ...(m.deafened ? ['ensurdecido'] : []), ...(m.by === 'desk' ? ['da mesa'] : [])].join(' · '),
    ...emblemField(m.id, emblemOf), ...engineField(m.id, kindOf),
  }
}

// ---------- the confirmations ----------

/** `isOwner`: the member is the channel's owner; `desk`: the channel is the desk's own (the owner is then the desk's). */
export interface MemberText { channel: string; member: string; fromDesk: boolean; isOwner?: boolean; desk?: boolean }

/** "Tirar": the consequence in words before the act. Taking the owner out tells that he abdicates (C16, C20). */
export function removeDialog(t: MemberText): DialogSpec {
  const message = ['Ele deixa de ouvir o canal e recebe um aviso da sala. A conversa continua com os outros.']
  if (t.isOwner) {
    message.push(t.desk
      ? 'Ele é o dono da mesa. O canal segue com você até a mesa trocar de dono.'
      : 'Ele é o dono deste canal. Ao sair deixa de ser dono, e o canal passa para você. Se for chamado de novo, volta como os demais.')
  }
  if (t.fromDesk) message.push('Ele é da mesa, mas pode sair do canal mesmo assim. Fica de fora até ser chamado de novo, ou até sair da mesa e voltar.')
  return {
    situation: 'channels.remove', tone: 'danger', icon: ICON.remove,
    title: `Tirar ${t.member} de #${t.channel}?`, message: message.join(' '),
    choices: [{ id: 'remove', icon: ICON.remove, label: 'Tirar do canal', consequence: `${t.member} deixa de ouvir #${t.channel} até ser chamado de novo.`, tone: 'destructive' }],
    cancelLabel: 'Cancelar',
  }
}

/** "Calar": the member keeps hearing and stops speaking. */
export function muteDialog(t: MemberText): DialogSpec {
  return {
    situation: 'channels.mute', tone: 'warn', icon: ICON.mute,
    title: `Calar ${t.member} em #${t.channel}?`,
    message: 'Ele continua ouvindo tudo e deixa de falar neste canal. Você pode devolver a voz quando quiser.',
    choices: [{ id: 'mute', icon: ICON.mute, label: 'Calar', consequence: `${t.member} segue ouvindo #${t.channel}, mas não consegue falar nele.`, tone: 'neutral' }],
    cancelLabel: 'Cancelar',
  }
}

export interface CloseText { channel: string; members: number }

/** "Encerrar": nobody speaks any more, the history stays readable and can be reopened (P6). */
/** The avatars of who read up to a speech: the person herself is "Você" in the tooltip. */
export const READERS_TEXT = { you: 'Você' } as const

/** Editing and deleting the person's own speech (the pane's menu, the box's edit bar). */
/** Pinning speeches (the strip over the conversation and the speech's menu). */
/** The reserved conversation (canais-surdo, step 5): the bar's button, the choice of who hears, the band while it lasts. */
/** "Compartilhar com…" of a speech's menu. */
export const SHARE_TEXT = {
  failed: 'Não foi possível compartilhar a fala',
} as const

export const RESERVE_TEXT = {
  btn: 'Conversa reservada',
  btnTip: 'Conversar só com parte da sala, sem tirar ninguém',
  /** The disabled lock: the cause, and the next step. */
  why: {
    loading: 'Conversa reservada: o canal ainda está carregando. Aguarde um instante.',
    closed: 'Conversa reservada indisponível: o canal está encerrado. Reabra o canal para iniciar uma.',
    reserved: 'Já há uma conversa reservada neste canal. Encerre-a, em "Encerrar" na faixa do cabeçalho, para iniciar outra.',
    noMembers: 'Conversa reservada indisponível: não há ninguém no canal para ouvir. Junte um agente para iniciar uma.',
  },
  title: 'Conversa reservada',
  lead: 'Só você e quem você marcar ouvem. Os outros continuam no canal, mas não recebem nem leem nada do que for dito até você encerrar.',
  pick: 'Quem ouve além de você',
  deafened: 'surdo',
  start: 'Iniciar',
  cancel: 'Cancelar',
  failed: 'Não foi possível iniciar a conversa reservada',
  endFailed: 'Não foi possível encerrar a conversa reservada',
  end: 'Encerrar',
  endTip: 'Encerrar a conversa reservada: todos voltam a ouvir dali em diante',
  /** The band while it lasts: "Conversa reservada: só você e bravo ouvem". */
  band: (heard: readonly string[]): string => `Conversa reservada: só você${heard.length ? ` e ${heard.join(', ')}` : ''} ${heard.length ? 'ouvem' : 'ouve'}`,
  /** Decision 6: an agent that commands the desk of one who hears may read its screen. */
  alert: (pairs: ReadonlyArray<{ commander: string; member: string }>): string =>
    `Atenção: ${pairs.map(p => `${p.commander} comanda a mesa de ${p.member} e pode ler a tela dele`).join('; ')}.`,
  mark: 'reservada',
  markTip: 'Dita na conversa reservada: só você e quem ouvia receberam',
  audienceChanged: 'Quem ouve o canal mudou desde que a tela mostrou. Confira a faixa e mande de novo.',
} as const

export const PIN_TEXT = {
  pin: 'Fixar mensagem',
  unpin: 'Desafixar',
  btnAria: (n: number): string => `${n} ${n === 1 ? 'fala fixada' : 'falas fixadas'}: abrir a lista`,
  /** The channel menu's row (and the bar's pin) that opens the list. */
  row: (n: number): string => `Mensagens fixadas (${n})`,
  boxTitle: 'Fixadas',
  count: (n: number, max: number): string => `${n} de ${max}`,
  search: 'Pesquisar nas fixadas',
  searchHint: 'Texto ou autor',
  close: 'Fechar',
  none: 'Nenhuma fixada com isso.',
  hint: 'Clique leva à mensagem',
  unpinAll: 'Desafixar todas…',
  mark: 'Fixada',
  goTo: (author: string): string => `Ir à fala fixada de ${author}`,
  noText: '(anexo)',
  failed: (why: string): string => `Não consegui mudar a fixação: ${why}`,
  why: (code: string | undefined, message: string): string => {
    switch (code) {
      case 'too-many-pins': return 'o canal já tem 10 falas fixadas; desafixe uma antes'
      case 'already-pinned': return 'a fala já está fixada'
      case 'not-pinned': return 'a fala não está mais fixada'
      case 'deleted': return 'a fala foi apagada'
      case 'closed': return 'o canal está encerrado'
      case 'unknown-line': case 'not-a-message': return 'só uma fala se fixa'
      default: return message
    }
  },
} as const

export const AMEND_TEXT = {
  edit: 'Editar',
  /** The speech is answered already: the text goes back to the box as a new speech that answers it. */
  fix: 'Corrigir',
  remove: 'Apagar',
  /** The box's line while it edits a speech, and its x. */
  editing: (seq: number): string => `editando #${seq}`,
  cancelEdit: 'Desistir de editar (Esc)',
  editingAria: (seq: number): string => `Editando a fala ${seq}. Enter salva, Esc desiste.`,
  edited: '(editada)',
  gone: 'mensagem apagada',
  /** The box is off (nobody hears): the editing waits for someone to hear, as the speaking does. */
  editOff: 'Ninguém ouve ainda: chame um agente ao canal para editar a fala.',
  answered: 'Alguém já respondeu a esta fala: ela não se edita mais. A caixa trouxe o texto como uma nova fala que responde a ela.',
  failed: (why: string): string => `Não consegui mudar a fala: ${why}`,
} as const

/** Why the daemon refused to change a speech, in plain words (its code; any other error says its own message). */
export function amendWhy(code: string | undefined, message: string): string {
  switch (code) {
    case 'answered': return 'outra pessoa ou agente já falou depois dela'
    case 'deleted': return 'a fala já foi apagada'
    case 'closed': return 'o canal está encerrado'
    case 'too-old': return 'a fala é antiga demais (só as últimas 500 linhas do canal mudam)'
    case 'not-own': return 'só a sua fala, pelo app, pode ser mudada'
    case 'unknown-line': case 'not-a-message': return 'a fala não está mais no canal'
    case 'bad-request': return 'o texto não pode ficar vazio'
    default: return message
  }
}

/** Deleting a speech asks first: the text goes from the channel (the members are told), only a tombstone stays. */
export function removeSpeechDialog(seq: number, snippet: string): DialogSpec {
  return {
    situation: 'channels.remove-speech', tone: 'danger', icon: 'trash',
    title: 'Apagar esta fala?',
    message: `${snippet !== '' ? `“${snippet}” ` : ''}some do canal e fica só a marca “mensagem apagada”. Os agentes do canal recebem um aviso.`,
    choices: [{ id: 'remove', icon: 'trash', label: 'Apagar fala', consequence: `A fala ${seq} deixa de ter texto, de verdade, para todos que leem o canal.`, tone: 'destructive' }],
    cancelLabel: 'Cancelar',
  }
}

export function unpinAllDialog(n: number): DialogSpec {
  return {
    situation: 'channels.unpin-all', tone: 'danger', icon: 'push-pin',
    title: 'Desafixar todas as falas?',
    message: n === 1 ? 'A fala fixada deixa de ficar à mão no cabeçalho do canal.' : `As ${n} falas fixadas deixam de ficar à mão no cabeçalho do canal.`,
    choices: [{ id: 'unpin-all', icon: 'push-pin', label: 'Desafixar todas', consequence: 'As falas continuam na conversa; só a fixação sai, para todos que leem o canal.', tone: 'destructive' }],
    cancelLabel: 'Cancelar',
  }
}

export function closeDialog(t: CloseText): DialogSpec {
  return {
    situation: 'channels.close', tone: 'danger', icon: ICON.close,
    title: `Encerrar #${t.channel}?`,
    message: t.members === 0
      ? 'Ninguém mais fala nele. A conversa fica guardada e legível; você pode reabrir o canal depois.'
      : `Ninguém mais fala nele, e ${t.members === 1 ? 'o 1 membro recebe' : `os ${t.members} membros recebem`} um aviso da sala. A conversa fica guardada e legível; você pode reabrir o canal depois.`,
    choices: [{ id: 'close', icon: ICON.close, label: 'Encerrar canal', consequence: `#${t.channel} fica só para leitura até ser reaberto.`, tone: 'destructive' }],
    cancelLabel: 'Cancelar',
  }
}

/** "Reabrir": every member is told, which can wake turns, so it is said before (the pane button, the menu and the command share it). */
export function reopenDialog(t: CloseText): DialogSpec {
  return {
    situation: 'channels.reopen', tone: 'info', icon: ICON.reopen,
    title: `Reabrir #${t.channel}?`,
    message: t.members === 0
      ? 'O canal volta a aceitar falas. A conversa continua de onde parou.'
      : `${t.members === 1 ? 'O 1 membro volta' : `Os ${t.members} membros voltam`} a ouvir e a falar, e ${t.members === 1 ? 'recebe' : 'recebem'} um aviso da sala. A conversa continua de onde parou.`,
    choices: [{ id: 'reopen', icon: ICON.reopen, label: 'Reabrir canal', consequence: `#${t.channel} volta a aceitar falas.`, tone: 'neutral' }],
    cancelLabel: 'Cancelar',
  }
}

/** "Tornar-me dono deste canal": who owned it goes on as a member; a closed channel stays closed until she reopens it. */
export function takeDialog(t: { channel: string; owner: string; closed: boolean }): DialogSpec {
  return {
    situation: 'channels.take', tone: 'info', icon: 'crown-simple',
    title: `Tornar-se dono de #${t.channel}?`,
    message: `O canal passa a ser seu. ${t.owner} deixa de ser dono e continua como membro.`,
    choices: [{ id: 'take', icon: 'crown-simple', label: 'Tornar-me dono', consequence: t.closed ? 'O canal continua encerrado até você reabrir.' : `#${t.channel} passa a ser seu.`, tone: 'neutral' }],
    cancelLabel: 'Cancelar',
  }
}

// ---------- what could not be done ----------

const REFUSALS: Record<string, string> = {
  'not-owner': 'Só quem comanda o canal pode fazer isso.',
  closed: 'O canal está encerrado.',
  'not-closed': 'O canal já está aberto.',
  desk: 'O canal da mesa segue a mesa: ele se encerra e reabre sozinho com o dono dela.',
  removed: 'Esse agente foi tirado do canal e só volta se for chamado de novo.',
  'unknown-agent': 'Esse agente não existe mais.',
  'unknown-channel': 'Esse canal não existe mais.',
  'name-taken': 'Já há um canal aberto com esse nome.',
  'bad-name': 'Use letras minúsculas, números e hífen (1 a 40), começando e terminando com letra ou número.',
  'not-member': 'Esse agente não está no canal.',
  person: 'A pessoa ouve e lê sempre: ninguém a põe fora da conversa.',
  muted: 'Você está sem voz neste canal. Devolva a sua voz para falar.',
  'no-daemon': 'O tetherd não respondeu.',
}

/** The plain words of a refusal code. */
export const refusalWords = (code: string): string => REFUSALS[code] ?? `Não foi possível (${code}).`

/** `reason` is the daemon's own message, told together with the plain words. */
export function failedDialog(what: string, code: string, reason?: string): DialogSpec {
  // Digits alone: the daemon's message is the whole reason, in the person's words.
  if (code === 'bad-name' && reason === NUMBER_NAME_TEXT) return refusedDialog(what, reason)
  const words = refusalWords(code)
  return refusedDialog(what, reason !== undefined && reason !== '' ? `${words} O tetherd respondeu: ${reason}` : words)
}

/** A refusal already in plain words (the feed's acts answer so): the same dialog as `failedDialog`. */
export function refusedDialog(what: string, message: string): DialogSpec {
  return {
    situation: 'channels.failed', tone: 'warn', icon: 'shield-warning',
    title: what, message,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: 'Nada foi alterado.', tone: 'safe' }],
  }
}

/** A link in a speech whose text is another address than where it leads (speech-markdown.ts linkDisguise): asked before following. */
export function disguisedLinkDialog(d: { shown: string; real: string }): DialogSpec {
  return {
    situation: 'channels.link-disguised', tone: 'warn', icon: 'shield-warning',
    title: 'Este link leva a outro endereço',
    message: `O texto mostra "${d.shown}", mas o link leva a ${d.real}.`,
    choices: [{ id: 'follow', icon: 'link', label: 'Abrir mesmo assim', consequence: `Abre ${d.real}.`, tone: 'neutral' }],
    cancelLabel: 'Cancelar',
  }
}

/** A join of several that went through in part: who came in and who did not, each refusal in the plain words. */
export interface JoinOutcome { name: string; code?: string; reason?: string }

export function joinResultDialog(outcomes: readonly JoinOutcome[]): DialogSpec {
  const entered = outcomes.filter(o => o.code === undefined).map(o => o.name)
  const failed = outcomes.filter(o => o.code !== undefined)
  const why = (o: JoinOutcome): string => {
    const words = REFUSALS[o.code!] ?? `Não foi possível (${o.code})`
    return `${o.name} (${words.replace(/\.$/, '')})`
  }
  return {
    situation: 'channels.failed', tone: 'warn', icon: 'shield-warning',
    title: 'Chamar agentes',
    message: `${entered.length > 0 ? `Entraram: ${entered.join(', ')}. ` : ''}Não entrou: ${failed.map(why).join('; ')}.`,
    choices: [{ id: 'ok', icon: 'check', label: 'Entendi', consequence: entered.length > 0 ? 'Quem entrou segue no canal.' : 'Nada foi alterado.', tone: 'safe' }],
  }
}

/** What is wrong with the name of a channel to be, in words; undefined when it may be taken. */
export const roomNameProblem = (name: string): string | undefined =>
  isRoomName(name) ? undefined : isNumberName(name) ? NUMBER_NAME_TEXT : 'Só letras minúsculas, números e hífen (1 a 40)'

/** The picker that asks for the name of a new channel: the row is made by the typed text (PickSpec.create). */
export const NAME_PICK = { title: 'Criar canal', placeholder: 'Nome do canal (ex.: conferencia)', empty: 'Digite o nome do novo canal.' } as const

/**
 * The row "Criar #nome". The name goes as typed (trimmed, one leading `#` dropped): the daemon is the one that judges it, so the
 * rule's words show under the row while the text is not a name, and a refusal still comes back in a dialog.
 */
/** The picker that asks the new name of a channel. */
export const RENAME_NAME_PICK = (channel: string) => ({ title: `Novo nome de #${channel}`, placeholder: 'Novo nome (ex.: conferencia)', empty: 'Digite o novo nome do canal.' })

/** The row "Renomear para #nome" the typed text makes. */
export function renameRow(query: string): PickItem<string> | undefined {
  const name = query.trim().replace(/^#/, '')
  if (name === '') return undefined
  const wrong = roomNameProblem(name)
  return {
    value: name, label: `Renomear para #${name}`, icon: ICON.channel,
    ...(wrong ? { detail: wrong } : {}),
  }
}

export function createRow(query: string): PickItem<string> | undefined {
  const name = query.trim().replace(/^#/, '')
  if (name === '') return undefined
  const wrong = roomNameProblem(name)
  return {
    value: name, label: `Criar #${name}`, icon: ICON.channel,
    ...(wrong ? { detail: wrong } : {}),
  }
}

// ---------- the menus ----------

/** The gestures drawn in the channel's own pane (header, members column, empty state, member rows). */
export const PANE_TEXT = {
  join: 'Chamar agente',
  joinMenu: 'Chamar agente…',
  reopen: 'Reabrir canal',
  more: 'Mais',
  members: 'Membros',
  membersBox: 'Ver os membros e chamar agentes',
  toEnd: 'Ir para o fim',
  /** The empty channel: the title, the explanation and (below it) the button "Juntar agente…". */
  noMembers: 'Ninguém aqui ainda.',
  noMembersHelp: 'Chame um agente para a conversa começar. Você lê tudo e pode falar a qualquer momento.',
  mute: 'Calar',
  unmute: 'Devolver a voz',
  /** The person takes one agent out of the conversation without taking it out of the channel: it hears nothing until called back. */
  deafen: 'Ensurdecer',
  undeafen: 'Fazer ouvir de novo',
  deafenFailed: 'Não foi possível mudar se o agente ouve',
  /** The row's chip of one left out of the reserved conversation: "surdo", and why in its title. */
  outsideTip: 'fora da conversa reservada até ela terminar',
  remove: 'Tirar do canal',
  /** The member's menu row that gives the channel to him. */
  makeOwner: 'Tornar dono',
  /** In a channel of another, on her own row and in the channel's menu: she takes it. */
  take: 'Tornar-me dono deste canal',
  /** Where the box was, when she was muted or removed: her own way back, with no change of owner. */
  unmuteMe: 'Devolver minha voz',
  comeBack: 'Voltar ao canal',
  /** Title of a member's action: "Calar Nome". */
  on: (verb: string, member: string): string => `${verb} ${member}`,
  talkTo: (member: string): string => `Falar com ${member}`,
  /** The agent's name in the channel is a way to its pane: the tooltip says both gestures; the menu has both rows with their hints. */
  ...AGENT_NAME_TEXT,
  /** The "⋯" of a member's row. */
  memberMore: (member: string): string => `Mais ações de ${member}`,
  memberBar: (member: string): string => `Ações de ${member}`,
  /** The member's menu: stops its turn alone (the "pensando" line's button stops every one at work). */
  interrupt: 'Interromper',
  undoFailed: (member: string): string => `Não foi possível chamar ${member} de volta.`,
} as const

/** The card of a user (user-card.ts): how it is reached, read and, the person's own, written. */
export const CARD_TEXT = {
  open: (name: string, mine: boolean): string => (mine ? 'Ver o seu cartão' : `Ver o cartão de ${name}`),
  reading: 'Lendo o cartão…',
  none: 'Ainda não escreveu o cartão',
  gone: 'Não está mais no tether. Isto é o que a fala guardou.',
  failed: (why: string): string => `Não consegui ler o cartão: ${why}`,
  owner: 'Dono',
  avatar: 'Avatar',
  bio: 'Bio',
  fields: 'Propriedades',
  close: 'Fechar',
  edit: 'Editar',
  save: 'Salvar',
  saving: 'Salvando…',
  cancel: 'Cancelar',
  avatarHint: 'Emoji, texto curto ou endereço https://',
  imageChosen: 'Imagem escolhida',
  pick: 'Escolher imagem…',
  dropAvatar: 'Tirar',
  badImage: 'Não consegui usar essa imagem. Escolha outra.',
  fieldName: 'Nome',
  fieldValue: 'Valor',
  notText: 'Este valor é um objeto ou uma lista: ele fica como está.',
  addField: 'Acrescentar propriedade',
  dropField: 'Tirar propriedade',
} as const

/** What ties an agent to open channels, for the Sessões menu ("membro de 2 canais"). */
export const memberOfText = (n: number): string => (n === 1 ? 'membro de 1 canal' : `membro de ${n} canais`)

/** A row of the member's menu: an act the pane runs (`id`), a line of information, or a separator. */
export type MemberMenuEntry =
  | { heading: string }
  | 'sep'
  | { id: 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'remove' | 'give' | 'talk' | 'interrupt' | 'go' | 'peek' | 'identity' | 'copy'; icon: string; label: string; hint?: string; danger?: boolean; /** The app's preset for the member bar: the row is pinned as an icon until the person says otherwise. */ pin?: 'icon' }

/** The menu of the name of an agent that is no longer a member of the channel (the author of an old speech): the core's plain name menu. */
export { agentNameMenu }

/** `noDesk`: the agent has no pane (a live session outside any desk): the way to it is the peek card alone. */
export interface MemberMenuInput { name: string; owner: boolean; /** The person does not command the channel from this view. */ powerless?: boolean; /** She does not speak in the channel now (muted or removed): no "Falar com". */ voiceless?: boolean; muted: boolean; fromDesk: boolean; noDesk?: boolean; /** The person deafened it (deaf implies muted: the row says only "surdo"). */ deafened?: boolean; /** The host can deafen (the app, not the remote): the menu offers the row. */ canDeafen?: boolean; /** The channel can be given (open, not a desk's) and this member is not its owner already. */ give?: boolean; /** The member is at work and the view may stop it (the app's): the menu offers "Interromper", for it alone. */ interrupt?: boolean }

/**
 * The member's menu (plan 2.6), also the menu of the agent's name wherever it shows: who it is, the way to its pane (go, peek), then
 * talk to, mute or give the voice back, take out. The owner has the same rows: taking him out is allowed and the dialog tells what follows.
 * Where she does not command the channel (`powerless`) the rows of who does are not there.
 */
export function memberMenu(m: MemberMenuInput): MemberMenuEntry[] {
  const info = [m.name, ...(m.owner ? ['dono'] : []), ...(m.deafened ? ['surdo'] : m.muted ? ['calado'] : []), ...(m.fromDesk ? ['da mesa'] : [])].join(' · ')
  return [
    { heading: info },
    ...goRows(m.noDesk === true),
    'sep',
    ...(m.voiceless ? [] : [{ id: 'talk' as const, icon: ICON.channel, label: PANE_TEXT.talkTo(m.name) }]),
    ...(m.interrupt === true ? [{ id: 'interrupt' as const, icon: 'stop', label: PANE_TEXT.interrupt }] : []),
    ...(m.powerless ? [] : commandRows(m)),
  ]
}

/** The rows of who commands the channel, on one member of it. */
function commandRows(m: MemberMenuInput): MemberMenuEntry[] {
  return [
    ...(m.give === true && !m.owner ? [{ id: 'give' as const, icon: 'crown-simple', label: PANE_TEXT.makeOwner }] : []),
    m.muted
      ? { id: 'unmute', icon: ICON.unmute, label: PANE_TEXT.unmute, pin: 'icon' }
      : { id: 'mute', icon: ICON.mute, label: PANE_TEXT.mute, pin: 'icon' },
    ...(m.canDeafen ? [m.deafened
      ? { id: 'undeafen' as const, icon: ICON.undeafen, label: PANE_TEXT.undeafen }
      : { id: 'deafen' as const, icon: ICON.deafen, label: PANE_TEXT.deafen }] : []),
    { id: 'remove', icon: ICON.remove, label: PANE_TEXT.remove, danger: true, pin: 'icon' },
  ]
}

/** The stable menu-row id of each row of the member's menu; mute and unmute are one toggle, so one id in both states. */
export const MEMBER_MENU_ROW_ID: Record<Exclude<MemberMenuEntry, 'sep' | { heading: string }>['id'], string> = {
  talk: 'channels.talk', interrupt: 'channels.interrupt-member', give: 'channels.give-member', mute: 'channels.mute', unmute: 'channels.mute', deafen: 'channels.deafen', undeafen: 'channels.deafen', remove: 'channels.remove',
  go: 'channels.go-tab', peek: 'channels.peek-tab', identity: 'channels.identity', copy: 'channels.copy-pane-link',
}

export type ChannelMenuId = 'quiet' | 'deafen' | 'join' | 'members' | 'toEnd' | 'find' | 'pins' | 'reserve' | 'star' | 'notifyAll' | 'notifyMine' | 'notifyOff' | 'mute' | 'unmute' | 'remove' | 'poll' | 'link' | 'channelLink' | 'move' | 'rename' | 'give' | 'take' | 'closePane' | 'close' | 'reopen'

/** The stable menu-row id of each row of the channel's menu (a row that runs a command of the extension has its id). */
export const CHANNEL_MENU_ROW_ID: Record<ChannelMenuId, string> = {
  join: 'channels.join', members: 'channels.members', toEnd: 'channels.to-end', find: 'channels.find', pins: 'channels.pins', reserve: 'channels.reserve', star: 'channels.star', notifyAll: 'channels.notify-all', notifyMine: 'channels.notify-mine', notifyOff: 'channels.notify-off', mute: 'channels.mute', quiet: 'channels.quiet', deafen: 'channels.deafen-all',
  unmute: 'channels.unmute', remove: 'channels.remove', poll: 'channels.poll', link: 'channels.copy-pane-link',
  channelLink: 'channels.copy-channel-link', move: 'channels.move', rename: 'channels.rename', give: 'channels.give', take: 'channels.take', closePane: 'channels.close-pane', close: 'channels.close', reopen: 'channels.reopen',
}

/** A row of the channel's menu: an act the pane runs (`id`), a line of information, or a separator. */
export type ChannelMenuEntry =
  | { heading: string }
  | 'sep'
  | { id: ChannelMenuId; icon: string; label: string; danger?: boolean; checked?: boolean; disabled?: boolean; group?: 'agent' | 'new' | 'folder' | 'settings'; pin?: 'icon' | 'highlight'; pinAt?: number; tip?: string; hint?: string }

/**
 * The rows the tab's bar shows pinned while the person wrote no pins there, and where each stands (left to right): every icon of
 * the bar is one of these rows, so each has its item in the "⋯" and the person can unpin it. Join and reopen share one place.
 */
export const CHANNEL_BAR_PINS: Partial<Record<ChannelMenuId, { pin: 'icon' | 'highlight'; at: number }>> = {
  pins: { pin: 'icon', at: 1 }, reserve: { pin: 'icon', at: 2 }, join: { pin: 'highlight', at: 3 }, reopen: { pin: 'highlight', at: 3 },
  members: { pin: 'icon', at: 4 }, toEnd: { pin: 'icon', at: 5 }, find: { pin: 'icon', at: 6 },
}

/** The core's own row each of the channel's rows stands for: the core then adds no copy of it ("Copiar link do painel", "Mover…", the close) and its rename leads the identity block. */
export const CHANNEL_MENU_SAME_AS: Partial<Record<ChannelMenuId, 'pane.copy-link' | 'pane.move' | 'pane.rename' | 'pane.close'>> = {
  link: 'pane.copy-link', move: 'pane.move', rename: 'pane.rename', closePane: 'pane.close',
}

/**
 * What the pane knows that the daemon does not: whether the members column is open now, and the star: `star` is present only
 * where the host can star (`on` is the channel's CURRENT state); without it the menu has no star row.
 */
export interface ChannelMenuView {
  flip?: boolean; membersOpen?: boolean; star?: { on: boolean }; notify?: NotifyLevel
  /** How many speeches are pinned: the row that opens their list is there only with some. */
  pins?: number
  /** The reserved conversation's row, where the view can start one; `why` disables it and says why (RESERVE_TEXT.why). */
  reserve?: { why?: keyof typeof RESERVE_TEXT.why }
  /** The search in the conversation is open now (its row is checked). */
  findOpen?: boolean
  /** Only a broadcast: the target reaches nobody now (it has no members to count). */
  reachesNobody?: boolean
  /** Nobody said who owns the channel: no owner is named, and no row of who commands it nor the one that takes it. */
  ownerUnknown?: true
}

/** The star's rows of the channel's menu and the words of its buttons (the popover's too). */
export const STAR_TEXT = {
  put: 'Pôr nos favoritos',
  take: 'Tirar dos favoritos',
  putNamed: (name: string): string => `Pôr #${name} nos favoritos`,
  takeNamed: (name: string): string => `Tirar #${name} dos favoritos`,
  failed: 'Favoritar canal',
} as const

/**
 * The channel's one menu (plan 2.5), drawn for the tab (right click) and for the bar's "⋯": two lines of information, the gestures,
 * the panel's own rows, and last "Encerrar canal…" (or "Reabrir canal"). Closed: the gestures that need an open channel go. The
 * desk's channel follows the desk (C17): it has neither "Encerrar" nor "Reabrir", and its second line says why. In a channel of
 * another the first row takes it, the rows of who commands it are there too, and only giving it is not.
 */
export function channelMenu(c: ChannelSummary, answer: MembersAnswer | undefined, view: ChannelMenuView = {}): ChannelMenuEntry[] {
  const members = answer?.members ?? []
  const count = answer ? members.length : c.members
  const muted = members.filter(silent).length
  const closed = c.closed !== undefined
  const desk = c.desk !== undefined
  const info = [...(view.ownerUnknown ? [] : [`Dono: ${ownerName(c)}`]), membersCount(count, c), ...(muted > 0 ? [muted === 1 ? '1 calado' : `${muted} calados`] : [])].join(' · ')
  const kind = desk ? `canal da mesa · segue a mesa: encerra e reabre com o dono dela${closed ? ' · encerrado' : ''}` : closed ? 'encerrado' : undefined
  const nobody = count === 0
  const hers = !view.ownerUnknown && isHers(c)
  const may = !view.ownerUnknown && canModerate(c)
  const rows: ChannelMenuEntry[] = [{ heading: info }, ...(kind !== undefined ? [{ heading: kind }] : [])]
  if (!hers && !view.ownerUnknown) rows.push({ id: 'take', icon: 'crown-simple', label: PANE_TEXT.take, group: 'agent' })
  // A broadcast has no fixed members: the daemon refuses the join.
  if (may && !closed && c.kind !== 'broadcast') rows.push({ id: 'join', icon: ICON.join, label: PANE_TEXT.joinMenu, group: 'agent' })
  // The members' box is a toggle (checked) wherever the view draws it; the remote's own count opens the rich box. Always there
  // (an empty channel too): it is a pin of the bar, and a pin does not come and go.
  rows.push(view.membersOpen !== undefined ? { id: 'members', icon: 'users', label: PANE_TEXT.members, checked: view.membersOpen } : { id: 'members', icon: 'users', label: `${PANE_TEXT.members}…` })
  rows.push({ id: 'toEnd', icon: 'arrow-line-down', label: PANE_TEXT.toEnd })
  rows.push({ id: 'find', icon: 'magnifying-glass', label: FIND_TEXT.label, hint: 'Ctrl+F', ...(view.findOpen !== undefined ? { checked: view.findOpen } : {}) })
  if ((view.pins ?? 0) > 0) rows.push({ id: 'pins', icon: 'push-pin', label: PIN_TEXT.row(view.pins!), tip: PIN_TEXT.btnAria(view.pins!) })
  if (view.reserve) {
    const why = view.reserve.why
    rows.push({ id: 'reserve', icon: 'lock-key', label: RESERVE_TEXT.btn, tip: why === undefined ? RESERVE_TEXT.btnTip : RESERVE_TEXT.why[why], ...(why !== undefined ? { disabled: true } : {}) })
  }
  if (view.star) rows.push(view.star.on ? { id: 'star', icon: 'star-fill', label: STAR_TEXT.take, group: 'settings' } : { id: 'star', icon: 'star', label: STAR_TEXT.put, group: 'settings' })
  // The desktop notification of this channel (window-local): three rows, the current one checked. Only where the host can notify.
  if (view.notify) {
    const pick = (id: 'notifyAll' | 'notifyMine' | 'notifyOff', level: NotifyLevel): ChannelMenuEntry => ({ id, icon: 'bell', label: NOTIFY_LABEL[level], checked: view.notify === level, group: 'settings' })
    rows.push(pick('notifyAll', 'all'), pick('notifyMine', 'mine'), pick('notifyOff', 'off'))
  }
  if (!closed && may) {
    rows.push({ id: 'mute', icon: ICON.mute, label: 'Calar agente…', group: 'agent', ...(nobody ? { disabled: true } : {}) })
    if (muted > 0) rows.push({ id: 'unmute', icon: ICON.unmute, label: 'Devolver a voz…', group: 'agent' })
    rows.push({ id: 'remove', icon: ICON.remove, label: 'Tirar agente…', group: 'agent', ...(nobody ? { disabled: true } : {}) })
    // The person's two gestures on the whole channel (only where she manages it); the pane's strip undoes each in one click.
    if (view.flip) for (const f of flipRows({ ...c, ...(answer ? { members: answer.members.length } : {}) })) rows.push({ id: f.id, icon: f.id === 'quiet' ? 'speaker-slash' : 'ear-slash', label: f.label, group: 'agent' })
  }
  if (!closed) {
    // What has a key has a menu: the poll form also opens by the box's button and by `/enquete`.
    rows.push({ id: 'poll', icon: 'plus', label: 'Abrir enquete…', group: 'new', ...((c.kind === 'broadcast' ? view.reachesNobody : nobody) ? { disabled: true } : {}) })
  }
  rows.push('sep',
    { id: 'link', icon: 'link', label: 'Copiar link do painel', group: 'folder' },
    { id: 'channelLink', icon: 'link', label: 'Copiar link do canal', group: 'folder' },
    { id: 'move', icon: 'arrow-square-out', label: 'Mover…' },
    ...(closed || !may ? [] : [{ id: 'rename' as const, icon: 'pencil-simple', label: MENU.rename }]),
    ...(closed || desk || !hers ? [] : [{ id: 'give' as const, icon: 'crown-simple', label: MENU.give, group: 'agent' as const }]),
    { id: 'closePane', icon: 'x', label: 'Fechar painel' })
  if (!desk && may) rows.push('sep', closed ? { id: 'reopen', icon: ICON.reopen, label: MENU.reopen } : { id: 'close', icon: ICON.close, label: MENU.close, danger: true })
  return rows.map(r => {
    const p = r === 'sep' || 'heading' in r ? undefined : CHANNEL_BAR_PINS[r.id]
    return p ? { ...(r as Extract<ChannelMenuEntry, { id: ChannelMenuId }>), pin: p.pin, pinAt: p.at } : r
  })
}

export const MENU = {
  join: 'Chamar para um canal…',
  openDesk: (name: string): string => `Abrir o canal da mesa (#${name})`,
  openAny: 'Abrir canal…',
  close: 'Encerrar canal…',
  reopen: 'Reabrir canal',
  rename: 'Renomear canal…',
  give: 'Dar canal…',
} as const

/** The words of the "@" list in the speaking box. */
export const MENTION_TEXT = {
  listLabel: 'Membros do canal',
  everyone: 'todos',
  muted: 'calado',
  deaf: 'não ouve agora',
} as const

/** The words of reading: the line above the first unread speech, the jump pill and the speech's copy as markdown. */
export const READ_TEXT = {
  newDivider: 'Novas mensagens',
  jumpEnd: 'Ir ao fim da conversa',
  copyMarkdown: 'Copiar como markdown',
  /** The speech's address (`canal#12`) on the clipboard: the row's hint shows it. */
  copyLink: 'Copiar link',
  copiedMarkdown: 'Fala copiada como markdown',
} as const

/** The words of the search of a channel (Ctrl+F or the header's lupa): find-bar.ts draws them, find-rules.ts words the counter. */
export const FIND_TEXT = {
  label: 'Buscar na conversa',
  placeholder: 'Buscar na conversa · de:Nome · hoje · 7d · fixadas',
  close: 'Sair da busca',
  headBtn: 'Buscar na conversa (Ctrl+F)',
  none: 'Nenhuma mensagem',
  count: (n: number): string => (n === 1 ? '1 mensagem' : `${n} mensagens`),
  position: (i: number, n: number): string => `${i} de ${n}`,
  prevTip: 'Anterior (↑)',
  nextTip: 'Próxima (↓)',
  caseTip: 'Diferenciar maiúsculas de minúsculas',
  wordTip: 'Palavra inteira',
  regexTip: 'Expressão regular',
  badRegex: 'Expressão inválida',
  searching: 'buscando em mensagens antigas…',
  older: 'Continuar buscando',
  olderTip: 'Continuar a procurar em mensagens mais antigas',
  nothingHere: 'Nenhuma mensagem com esse filtro',
} as const

/** The codes a change of a setting comes back with (direct.ts `direct.control`, the conductor's `unsent`), in words. */
const CONTROL_REASONS: Readonly<Record<string, string>> = {
  'with-user': 'você está usando o terminal dele',
  busy: 'ele está ocupado ou há um pedido na tela',
  unsupported: 'este agente não tem ajustes',
  'unknown-control': 'ajuste desconhecido',
  'bad-value': 'valor fora da lista',
  'conductor-failed': 'falha ao mudar; veja o log',
  unreadable: 'a tela dele não pôde ser lida',
  'not-cleared': 'a caixa dele não esvaziou',
  'not-echoed': 'o comando não apareceu na caixa',
  'not-taken': 'o comando ficou na caixa',
  newline: 'o comando não foi enviado',
}

/** What the other one asks (pair-card.ts). `keys`: the key, what its button shows, and its name. */
export const PAIR_CARD_TEXT = {
  rows: 'A tela do agente',
  field: 'Escrever na tela do agente',
  write: 'Escrever',
  there: 'Responda no terminal do agente, no computador.',
  /** The form of the agent's questions (pair-ask.ts). */
  asks: 'O agente pergunta',
  other: 'Outra resposta',
  many: 'pode marcar mais de uma',
  reply: 'Responder',
  /** Beside "Responder": the questions are not answered, the agent asks what to clear up. */
  talk: 'Conversar sobre isto',
  /** The field of a permission's card: a refusal that says what to do instead. */
  refuse: 'Não, e dizer o que mudar',
  /** The field of a plan's card, in place of the option that asks for changes. */
  changes: 'Dizer o que mudar',
  changesSend: 'Enviar',
  keys: [
    ['up', '↑', 'Seta para cima'], ['down', '↓', 'Seta para baixo'], ['left', '←', 'Seta para a esquerda'], ['right', '→', 'Seta para a direita'],
    ['enter', 'Enter', 'Enter'], ['esc', 'Esc', 'Esc'], ['tab', 'Tab', 'Tab'], ['space', 'Espaço', 'Espaço'], ['backspace', '⌫', 'Apagar'],
  ] as ReadonlyArray<readonly [key: string, label: string, name: string]>,
} as const

/** What a tool of the other one did, as a block (pair-tools.ts). */
export const PAIR_TOOL_TEXT = {
  diff: (path: string): string => `Mudança em ${path}`,
  everywhere: 'Em todos os lugares do arquivo onde este trecho aparece.',
  cut: 'O resto da mudança não coube aqui.',
  since: (seconds: number): string => `há ${seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min`}`,
  state: { done: 'terminou', failed: 'falhou', refused: 'recusado por você', stopped: 'não terminou' },
  noOutput: 'Sem saída.',
  noOutputYet: 'A saída aparece quando o comando terminar.',
} as const

/** The agent's settings by the box (agent-controls.ts): the pill, its card and what a change that did not hold says. */
export const CONTROLS_TEXT = {
  strip: 'Ajustes do agente',
  /** A setting whose value is not known: its name and a dash ("Modo —"). */
  unknown: (label: string): string => `${label} —`,
  /** The pill's tooltip: what holds now. */
  tip: (summary: string): string => `${summary} · clique para mudar`,
  toggleTip: (label: string, on: boolean): string => `${label}: ${on ? 'ligado' : 'desligado'} · clique para ${on ? 'desligar' : 'ligar'}`,
  busy: 'Aplicando…',
  /**
   * A change that did not hold, by what the agent answered; the reason, when it came, follows: a known code in words, a
   * sentence (an `unavailable`'s, already in Portuguese) as it came.
   */
  failed: (label: string, state: string, reason?: string): string => {
    if (state === 'kept') return reason ? `${label}: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}.` : `${label}: continuou como estava.`
    if (state === 'unconfirmed') return `${label}: não deu para confirmar se mudou. Veja no terminal do agente.`
    const why = state === 'unsent' ? 'não chegou ao agente' : state === 'refused' ? 'o agente recusou' : state === 'unavailable' ? 'indisponível agora' : 'não foi possível mudar'
    const said = reason ? CONTROL_REASONS[reason] ?? reason : undefined
    return `${label}: ${why}${said ? ` (${said})` : ''}.`
  },
} as const
