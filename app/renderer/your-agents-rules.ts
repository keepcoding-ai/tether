// "Seus agentes" in the chooser, pure (unit-tested): what the group lists for each state of the person's account at an
// organization (src/agents/hands-account.ts), where it goes in the list, and the pane an agent opens. The account itself is main's
// (app/main/hands-account-main.ts); the controller is your-agents.ts and the sign-in screen sign-in-panel.ts.
//
// Names and addresses come from outside: they are data here and reach the screen as text only.
import type { HandsAccountState, HandsAgent } from '../../src/agents/hands-account.ts'
import type { ExtensionTurnedOn } from '../shared/api.ts'
import { LED_CLAUDE, TETHER_LICENSE } from '../../src/agents/led-by.ts'
import { matchItem, type Choice, type ChooserItem, type ChooserRow, type ItemWay } from './chooser-rules.ts'

/** The extension, and the agent it brings, that these conversations run on. */
export const ACCOUNT_ENGINE = 'hands'
/** The kind of every row of the group, and of the choice of an agent. */
export const ACCOUNT_KIND = 'account'
export const ACCOUNT_SECTION = { label: 'Seus agentes', icon: 'users' } as const

/** What can be done with an agent, the first one being Enter's; `label`: its button on the agent's row, `verb` and `name`: the main button. */
export const AGENT_ACTS = [
  { id: 'talk', label: 'Conversar', verb: 'Conversar', name: (agent: string) => `com ${agent}` },
  { id: 'code', label: 'Trabalhar com o Claude Code', verb: 'Trabalhar', name: (_agent: string) => 'com o Claude Code' },
] as const
/** The words that ask for the second one in the search, beside the agent's name. */
const CODE_WORDS = ['trabalhar', 'com', 'o', 'claude', 'code']
/** Where the person reads how to install Claude Code. */
export const CLAUDE_INSTALL_URL = 'https://code.claude.com/docs/en/setup'
export type AgentAct = (typeof AGENT_ACTS)[number]['id']

/** What a row of the group does: something of the account, or an agent. */
export type AccountPick = { do: 'sign-in' | 'retry' } | { do: AgentAct; agent: string }

const ID = `${ACCOUNT_KIND}:`

export function accountPick(itemId: string): AccountPick | undefined {
  if (!itemId.startsWith(ID)) return undefined
  const rest = itemId.slice(ID.length)
  if (rest === 'sign-in' || rest === 'retry') return { do: rest }
  const at = rest.indexOf(':')
  const act = AGENT_ACTS.find(a => a.id === rest.slice(0, at))
  const agent = rest.slice(at + 1)
  return act && agent ? { do: act.id, agent } : undefined
}

/** The choice of an agent's row, for whoever opens it; undefined for the rows that act on the account. */
export function accountChoice(itemId: string): Choice | undefined {
  const pick = accountPick(itemId)
  return pick && 'agent' in pick ? { kind: ACCOUNT_KIND, ref: itemId } : undefined
}

export interface AccountView {
  items: ChooserItem[]
  /** Lines under the heading that are not rows: what is going on, or what happened. */
  notes: string[]
  /** Signed in: the organization at the foot of the group, with what leaves it. */
  foot?: { host: string }
}

export interface AccountExtra {
  /** What the window has to say besides the state (the agents could not be turned on, the person is leaving). */
  note?: string
  /** Signing out: nothing more to press until it ends. */
  leaving?: boolean
}

/** The organization as a person reads it: the address without the scheme. */
export function hostText(address: string): string {
  try { return new URL(address).host } catch { return address }
}

const folded = (s: string): string[] => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

function row(id: string, name: string, hint: string, act: ChooserItem['act'], extra: Partial<ChooserItem> = {}): ChooserItem {
  return { id: `${ID}${id}`, kind: ACCOUNT_KIND, group: ACCOUNT_KIND, name, hint, hintNone: false, icon: 'user', keywords: ['conta', 'entrar', 'agentes', 'organizacao'], unsafe: false, default: false, section: ACCOUNT_SECTION, ...(act ? { act } : {}), ...extra }
}

const ENTER = { verb: 'Entrar', button: true }
const RETRY = { verb: 'Tentar de novo', button: true }

/** One row per agent, with every act on it; two agents with the same name tell each other apart by the id. */
function agentRows(agents: readonly HandsAgent[]): ChooserItem[] {
  const twice = (name: string): boolean => agents.filter(a => a.name === name).length > 1
  const act = AGENT_ACTS[0]
  return agents.map(a => row(`${act.id}:${a.id}`, a.name, twice(a.name) ? a.id : '', { verb: act.verb, name: act.name(a.name) }, {
    icon: 'user', initial: ([...a.name][0] ?? '').toLocaleUpperCase('pt-BR'), keywords: [...folded(a.name), ...folded(a.id)],
    ways: AGENT_ACTS.map(w => ({ id: `${ID}${w.id}:${a.id}`, label: w.label, full: w.id === 'talk' ? `Conversar com ${a.name}` : `${w.label}, com ${a.name}`, act: { verb: w.verb, name: w.name(a.name) } })),
  }))
}

/** The way of `item` in use: the one chosen on its row, else the row's own. */
export function wayOf(item: ChooserItem | undefined, chosen: string | undefined): ItemWay | undefined {
  return item?.ways?.find(w => w.id === chosen) ?? item?.ways?.find(w => w.id === item.id)
}

/** `item` as it opens by the way in use. */
export function inWay(item: ChooserItem, chosen: string | undefined): ChooserItem {
  const way = wayOf(item, chosen)
  return way ? { ...item, id: way.id, act: way.act } : item
}

/** The group's rows for a search: an agent named together with "claude code" comes as the row of that way. */
export function searchedItems(items: readonly ChooserItem[], query: string): ChooserItem[] {
  const terms = folded(query)
  return items.map(item => {
    const code = item.ways?.find(w => accountPick(w.id)?.do === 'code')
    if (!code || matchItem(item, query) || !terms.some(t => item.keywords.some(k => k.startsWith(t)))) return item
    return { ...item, id: code.id, act: code.act, hint: [code.label, item.hint].filter(Boolean).join(' · '), keywords: [...item.keywords, ...CODE_WORDS] }
  })
}

/** The group for the account as it stands; `undefined` is an account not known yet (the first instant of the window). */
export function accountView(state: HandsAccountState | undefined, extra: AccountExtra = {}): AccountView {
  const notes = extra.note ? [extra.note] : []
  if (extra.leaving) return { items: [], notes: ['Saindo da conta…'] }
  if (!state) return { items: [], notes }
  if (state.state === 'entering') return { items: [row('sign-in', 'Entrando na sua conta', `Esperando você confirmar em ${hostText(state.address)}`, { verb: 'Continuar', button: true })], notes }
  if (state.state === 'out') {
    if (state.problem) notes.push(state.problem.message)
    return { items: [row('sign-in', 'Entrar na sua conta', 'Para usar os agentes da sua organização', ENTER)], notes }
  }
  const host = hostText(state.address)
  const foot = { host }
  const agents = agentRows(state.agents ?? [])
  const kind = state.problem?.kind
  if (kind === 'expired' || kind === 'no-account') return { items: [row('sign-in', 'A sua entrada venceu', 'Entre de novo para ver os seus agentes', ENTER)], notes, foot }
  // Signing in again did not work: the account from before is still here.
  if (kind === 'denied' || kind === 'code-expired' || kind === 'other-person') return { items: [row('sign-in', 'Entrar na sua conta', 'Para usar os agentes da sua organização', ENTER)], notes: [...notes, state.problem!.message], foot }
  if (kind === 'unreachable') return { items: [row('retry', 'Não consegui falar com a sua organização', `${host} não respondeu`, RETRY, { icon: 'warning' }), ...agents], notes, foot }
  if (state.problem) {
    notes.push(state.problem.message)
    return { items: [row('retry', 'Não consegui ver os seus agentes', host, RETRY, { icon: 'warning' }), ...agents], notes, foot }
  }
  if (!state.agents) notes.push('Buscando os seus agentes…')
  else if (!agents.length) notes.push('Nenhum agente nesta conta. Peça acesso a quem cuida da sua organização.')
  return { items: agents, notes, foot }
}

/**
 * The list without a query, with the group after the agents and before the shells (with no shell group, where the profiles
 * end; Recentes counts for neither), numbered again as shown. With a query the group's rows are searched with the others instead, and this is not used.
 */
export function withAccount(rows: readonly ChooserRow[], view: AccountView): ChooserRow[] {
  if (!view.items.length && !view.notes.length && !view.foot) return [...rows]
  const shell = rows.findIndex(r => r.kind === 'item' && !r.recent && r.item.group === 'shell')
  // The heading of the shells goes with them.
  const at = shell > 0 ? shell - 1 : rows.findLastIndex(r => r.kind === 'item' && r.item.kind === 'profile') + 1
  const group: ChooserRow[] = [
    { kind: 'sep', id: ACCOUNT_KIND, ...ACCOUNT_SECTION, recent: false },
    ...view.items.map((item): ChooserRow => ({ kind: 'item', item, positions: [], recent: false, n: undefined })),
  ]
  let n = 0
  return [...rows.slice(0, at), ...group, ...rows.slice(at)].map(r => {
    if (r.kind !== 'item') return r
    n++
    return { ...r, n: n <= 9 ? n : undefined }
  })
}

// ---------- opening ----------

export interface AgentLaunch { kind: typeof ACCOUNT_ENGINE | typeof LED_CLAUDE; name: string; args: string[] }

/** The pane of the agent picked, to talk to or to work with Claude Code (with the license the person just gave): a list of arguments, never a line for a shell. Undefined when it is no longer in the account. */
export function agentLaunch(state: HandsAccountState | undefined, ref: string | undefined): AgentLaunch | undefined {
  const pick = accountPick(ref ?? '')
  if (!pick || !('agent' in pick) || state?.state !== 'in') return undefined
  const agent = state.agents?.find(a => a.id === pick.agent)
  // The id is the organization's: one that reads as an option would not be taken as the agent's.
  if (!agent || agent.id.startsWith('-')) return undefined
  const who = ['-H', state.address, '-a', agent.id]
  return pick.do === 'code' ? { kind: LED_CLAUDE, name: agent.name, args: [...who, TETHER_LICENSE] } : { kind: ACCOUNT_ENGINE, name: agent.name, args: who }
}

// ---------- turning it on ----------

const RESTART = 'No menu do app, use "Reiniciar o tetherd…": os agentes que estão rodando param e retomam a conversa.'

/** Why the agents could not be turned on now, and what to do. */
export function turnOnText(why: (ExtensionTurnedOn & { ok: false })['why'] | 'window'): string {
  switch (why) {
    case 'old-tetherd': return `Ainda não dá para usar os seus agentes: parte do tether que está rodando é de uma versão anterior. ${RESTART}`
    case 'not-saved': return 'Não consegui guardar a sua escolha: o arquivo de configurações do tether tem um erro. Corrija-o e tente de novo.'
    case 'next-start': return 'Não dá para ligar os seus agentes daqui. Ligue-os na tela Extensões.'
    case 'window': return 'Os seus agentes ligaram, mas esta janela não os reconheceu. Reinicie o app; os agentes que estão rodando continuam.'
    case 'failed': return `Não consegui ligar os seus agentes agora. Tente de novo. Se continuar: ${RESTART.charAt(0).toLowerCase()}${RESTART.slice(1)}`
  }
}
