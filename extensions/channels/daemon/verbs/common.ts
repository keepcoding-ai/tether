// What every verb of `channels` shares: the dependencies the verbs read, the results (`ok`, `fail`, `refuse`), the arguments,
// the resolution of a channel and of an agent by id or name, and the translation of the fan-out's refusal into the verb's
// error. A refusal is a `VerbError` thrown anywhere below a verb; `verbs.ts` turns it into the verb's error result
// (`isError`, `data.error` = the code), the same for the CLI and the MCP tool because both read the same `VerbResult`.
// The verbs never act on a pane: no `not-commanded`, `with-user` or `off` here (contract 3.1).
import { slotIsLive, slotTitle } from '../../../../app/shared/agent-info.ts'
import type { VerbCaller, VerbResult } from '../../../../src/daemon/ext-api.ts'
import type { SlotState } from '../../../../src/daemon/protocol.ts'
import { agentOwnerOf, agentsOf, isMember, isNumberName, NUMBER_NAME_TEXT, ownerOf, USER, type AgentId, type Channel, type Who } from '../../rules.ts'
import { beingByRef, hasPersonsPower, identityOf, isBeingId, readableBeingId, seatById } from '../beings.ts'
import type { ActVia, Channels, ChannelsApi, Refusal } from '../fanout.ts'
import { clockText } from '../notices.ts'
import type { TetherDaemon } from '../../../../src/daemon/ext-api.ts'

export type VerbApi = ChannelsApi & Pick<TetherDaemon, 'verbs'>

export interface VerbDeps {
  api: VerbApi
  channels: Channels
}

/** One verb of the `channels` namespace, before it is registered (verbs.ts adds the namespace and the shared handling). */
export interface VerbDef {
  name: string
  description: string
  help: string
  input: Record<string, unknown>
  positional?: readonly string[]
  /** Offered to beings too: to every one, or only to one with the person's power. */
  beings?: true | 'total'
  /** What the act does beyond the caller's own panes, and the arguments that name what it is on (VerbContribution). */
  houseEffect?: string
  houseTargets?: readonly string[]
  run(deps: VerbDeps, caller: VerbCaller, args: Record<string, unknown>): Promise<VerbResult>
}

export const CANAL_PROP = { type: 'string', description: 'The channel: its id, or its name (a closed channel only by its id, or with `closed`).' }
const FROM_PROP = {
  type: 'object',
  properties: { seq: { type: 'integer' }, options: { type: 'array', items: { type: 'integer' } }, replied: { type: 'boolean' }, notReplied: { type: 'boolean' }, received: { type: 'boolean' } },
  required: ['seq'],
}
/** A broadcast's target (rules.ts `BroadcastTarget`): checked again by the fan-out (broadcast.ts `parseTarget`). */
export const TARGET_PROP = {
  type: 'object',
  description: 'Only in a broadcast you own: whom it reaches. `desks` (ids or names), `states` (live, suspended, asleep), `names` (agent ids or pane names), `from` (one or a list of { seq, options?, replied?, notReplied?, received? }: the voters of those options of an earlier poll, who replied, did not reply or received an earlier message; only `seq` is its whole target). Kinds combine with AND, entries of one kind with OR. `plus` (ids or names) adds agents to that, `except` leaves agents out and wins; `plus` with no filter reaches only those. Without `states`: `{}` or only `desks` reaches the live agents, `from` the live and suspended, `names` any state. A hibernated agent is reached, and woken, only by `names`, `plus` or `states` with asleep.',
  properties: {
    desks: { type: 'array', items: { type: 'string' } },
    states: { type: 'array', items: { type: 'string', enum: ['live', 'suspended', 'asleep'] } },
    names: { type: 'array', items: { type: 'string' } },
    from: { anyOf: [FROM_PROP, { type: 'array', items: FROM_PROP }] },
    except: { type: 'array', items: { type: 'string' } },
    plus: { type: 'array', items: { type: 'string' } },
  },
}
export const AGENT_PROP = { type: 'string', description: "The agent: its slot id, or its pane's name when it is unique among the live agent panes; a being by its id or name." }

// ---- results ----------------------------------------------------------------------------------

export class VerbError extends Error {
  readonly code: string
  extra?: Record<string, unknown>
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function ok(text: string, data: Record<string, unknown>): VerbResult {
  return { text, data }
}

export function fail(code: string, message: string, extra: Record<string, unknown> = {}): VerbResult {
  return { text: `${code}: ${message}`, data: { error: code, ...extra }, isError: true }
}

/** Any error becomes the verb's error result: one with a `code` keeps it, anything else is a bug and answers `internal`. */
export function failOf(e: unknown): VerbResult {
  const code = (e as { code?: unknown } | null)?.code
  const message = (e as Error | null)?.message ?? String(e)
  const extra = (e as { extra?: Record<string, unknown> } | null)?.extra
  return typeof code === 'string' && code ? fail(code, message, extra ?? {}) : fail('internal', message)
}

export function refuse(code: string, message: string, extra?: Record<string, unknown>): never {
  const e = new VerbError(code, message)
  if (extra) e.extra = extra
  throw e
}

// ---- arguments --------------------------------------------------------------------------------

export function wantString(args: Record<string, unknown>, key: string): string {
  const v = args[key]
  if (typeof v !== 'string' || v === '') refuse('bad-request', `${key}: texto obrigatório`)
  return v
}

export function optString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key]
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string') refuse('bad-request', `${key}: esperava texto`)
  return v
}

export function optFlag(args: Record<string, unknown>, key: string): boolean {
  const v = args[key]
  if (v === undefined || v === null) return false
  if (typeof v !== 'boolean') refuse('bad-request', `${key}: esperava true ou false`)
  return v
}

/** A whole number >= 0 (a seq, a limit); the CLI may bring it as text. */
export function optInt(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key]
  if (v === undefined || v === null || v === '') return undefined
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) refuse('bad-request', `${key}: esperava um número inteiro`)
  return n
}

/** A list of texts; a single text counts as a list of one. */
export function optStrings(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  const list = typeof v === 'string' ? [v] : v
  if (!Array.isArray(list) || list.some((x) => typeof x !== 'string' || x === '')) refuse('bad-request', `${key}: esperava uma lista de textos`)
  return list as string[]
}

// ---- agents and channels ----------------------------------------------------------------------

export function nameOfAgent(deps: VerbDeps, id: AgentId): string {
  return deps.channels.nameOf(id)
}

/**
 * The id a verb's answer gives for who sits in `seat`: the user's own (its identity). The seat is an address of the tether and leaves
 * in no answer; an argument may still be one (`resolveAgent`, `whoByRef`). A being that is gone: the readable part of its id.
 */
export const idOf = (deps: VerbDeps, seat: Who): string => identityOf(deps.api, seat)?.id ?? (isBeingId(seat) ? readableBeingId(seat) : seat)

/** Who sits in `seat`, as a verb's answer names it. */
export const whoRow = (deps: VerbDeps, seat: Who): { id: string; name: string } => ({ id: idOf(deps, seat), name: nameOfAgent(deps, seat) })

/** The caller by its seat: how the record signs an act. Never for an answer (`whoRow`). */
export const signer = (deps: VerbDeps, caller: VerbCaller): { id: AgentId; name: string } => ({ id: caller.slotId, name: nameOfAgent(deps, caller.slotId) })

/**
 * Whether the caller reaches the thing: a being, what its reach answers; a pane that comes from an isolated being, what that being
 * reaches; any other pane, what the verb's own rules say.
 */
function reached(deps: VerbDeps, caller: VerbCaller, kind: string, id: string): boolean {
  const being = caller.being?.id ?? deps.api.reach?.current()
  return being === undefined || deps.api.reach?.sees(being, { kind, id }) === true
}

/** A channel the caller itself is in or owns is always reached. */
export const reachesChannel = (deps: VerbDeps, caller: VerbCaller, ch: Channel): boolean =>
  isMember(ch, caller.slotId) || agentOwnerOf(ch) === caller.slotId || reached(deps, caller, 'channel', ch.id)

/** The folders of the panes the caller reaches. */
export const paneFolders = (deps: VerbDeps, caller: VerbCaller): string[] =>
  deps.api.slots.list().filter((s) => reached(deps, caller, 'pane', s.slotId)).flatMap((s) => (s.cwd ? [s.cwd] : []))

/** The home of the being that speaks (src/daemon/beings/home.ts). A pane has none, also one that comes from a being. */
export const homeOf = async (deps: VerbDeps, caller: VerbCaller): Promise<string | undefined> =>
  caller.being && (deps.api.reach as { beingHome?(beingId: string): Promise<string | undefined> } | undefined)?.beingHome?.(caller.being.id)

/** A being with the person's power. */
export const isTotal = (deps: VerbDeps, caller: VerbCaller): boolean => hasPersonsPower(deps.api, caller.slotId)

/**
 * Who a gesture on the channel is allowed as, and whom it is recorded as: a being with the person's power, in a channel that is
 * not its own, acts as the person (who commands every channel) and signs with its own name; anyone else acts as itself.
 */
export function actorOf(deps: VerbDeps, caller: VerbCaller, ch: Channel): { who: Who; via?: ActVia } {
  return agentOwnerOf(ch) !== caller.slotId && isTotal(deps, caller) ? { who: USER, via: { by: signer(deps, caller) } } : { who: caller.slotId }
}

const isAgentSlot = (s: SlotState): boolean => s.kind !== 'shell'

/**
 * An agent by `ref`: a slot id or the id of a user (any case), else a pane's name unique among the live agent panes. `unknown-agent` when nothing matches,
 * `ambiguous` (with the options) when a name repeats. A registered being by its id or name; a pane the caller does not reach is not there.
 */
export function resolveAgent(deps: VerbDeps, caller: VerbCaller, ref: string): AgentId {
  const byId = deps.api.slots.get(ref)
  if (byId && isAgentSlot(byId) && reached(deps, caller, 'pane', byId.slotId)) return byId.slotId
  const seat = seatById(deps.api, ref)
  if (seat !== undefined && seat !== USER && (isBeingId(seat) || reached(deps, caller, 'pane', seat))) return seat
  const named = deps.api.slots.list().filter((s) => isAgentSlot(s) && slotIsLive(s) && slotTitle(s) === ref && reached(deps, caller, 'pane', s.slotId))
  const being = beingByRef(deps.api, ref)
  if (being && named.length > 0) refuse('ambiguous', `mais de um agente se chama ${JSON.stringify(ref)}`, { options: [...named.map((s) => s.slotId), being].map((id) => whoRow(deps, id)) })
  if (being) return being
  if (named.length > 1) refuse('ambiguous', `mais de um agente se chama ${JSON.stringify(ref)}`, { options: named.map((s) => whoRow(deps, s.slotId)) })
  if (named.length === 0) refuse('unknown-agent', `nenhum agente vivo se chama ${JSON.stringify(ref)}`)
  return named[0]!.slotId
}

const isPersonsName = (deps: VerbDeps, ref: string): boolean => ref === deps.channels.nameOf(USER) || ['usuário', 'usuario'].includes(ref.toLowerCase())

/**
 * Who `ref` names, for a gesture on who is in the channel: the person by her id, or by her name when no agent has it (where it
 * may not be done to her the fan-out refuses, `person`), else an agent.
 */
export function resolveMember(deps: VerbDeps, caller: VerbCaller, ch: Channel, ref: string): Who {
  if (ref === USER || seatById(deps.api, ref) === USER) return USER
  try { return memberAgent(deps, caller, ch, ref) } catch (e) {
    if ((e as VerbError).code === 'unknown-agent' && isPersonsName(deps, ref)) return USER
    throw e
  }
}

/** An agent as `resolveAgent`; to a being that reaches the channel a member is there, its pane reached or not. */
function memberAgent(deps: VerbDeps, caller: VerbCaller, ch: Channel, ref: string): AgentId {
  if (!caller.being && deps.api.reach?.current() === undefined) return resolveAgent(deps, caller, ref)
  if (isMember(ch, ref)) return ref
  const seat = seatById(deps.api, ref)
  if (seat !== undefined && isMember(ch, seat)) return seat
  const named = agentsOf(ch).filter((id) => deps.channels.nameOf(id) === ref)
  return named.length === 1 ? named[0]! : resolveAgent(deps, caller, ref)
}

/**
 * A channel by `ref`: an id (open or closed), else the name of an open channel; with `closed`, else the name of a closed one
 * (`ambiguous` with the options when more than one has it). One the caller does not reach answers as one that does not exist.
 */
export function resolveChannel(deps: VerbDeps, caller: VerbCaller, ref: string, opts: { closed?: boolean } = {}): Channel {
  const store = deps.channels.store
  const byId = store.get(ref)
  if (byId && reachesChannel(deps, caller, byId)) return byId
  const open = store.findOpen(ref)
  if (open && reachesChannel(deps, caller, open)) return open
  if (opts.closed) {
    const shut = store.channels().filter((c) => c.closed && c.name === ref && reachesChannel(deps, caller, c))
    if (shut.length > 1) refuse('ambiguous', `mais de um canal encerrado se chama ${JSON.stringify(ref)}`, { options: shut.map((c) => ({ id: c.id, name: c.name, closed: c.closed!.at })) })
    if (shut.length === 1) return shut[0]!
  }
  refuse('unknown-channel', `nenhum canal ${opts.closed ? '' : 'aberto '}tem o id ou o nome ${JSON.stringify(ref)}`)
}

const REFUSALS: Record<Refusal, string> = {
  'unknown-channel': 'o canal não existe',
  'name-taken': 'já existe um canal aberto com esse nome',
  'bad-name': 'nome de canal: letras minúsculas, números e hífens, de 1 a 40 caracteres',
  exists: 'o canal já existe',
  'not-member': 'o agente não está no canal',
  person: 'é a pessoa: ninguém a põe fora da conversa, só o agente dono do canal a cala ou tira, e no canal de que ela é dona ninguém',
  closed: 'o canal está encerrado',
  muted: 'você está calado neste canal',
  quiet: 'o canal está calado; fale com a pessoa ou espere ela reabrir',
  deafened: 'você está fora da conversa deste canal até a pessoa chamar você de volta',
  reserved: 'a pessoa está numa conversa reservada neste canal e você não está nela: você volta a ouvir quando ela terminar',
  'already-reserved': 'já há uma conversa reservada neste canal',
  'audience-changed': 'quem ouve o canal mudou desde que a tela mostrou; confira e mande de novo',
  'not-moderator': 'só a pessoa (no app ou de longe) faz isto',
  'not-owner': 'só quem comanda o canal faz isto: o dono dele, o dono da mesa (no canal da mesa) ou a pessoa',
  removed: 'o agente foi tirado do canal; só quem comanda o canal o junta de novo',
  desk: 'o canal da mesa só segue a mesa',
  'not-closed': 'o canal não está encerrado',
  'not-own': 'cada um só edita ou apaga a própria fala',
  answered: 'outro membro já falou depois desta fala: ela não se edita mais',
  deleted: 'a fala já foi apagada',
  'already-pinned': 'a fala já está fixada',
  'not-pinned': 'a fala não está fixada',
  'too-many-pins': 'o canal já tem 10 falas fixadas: desafixe uma antes',
  'unknown-agent': 'não é um agente do tether',
  'bad-request': 'pedido inválido',
  'unknown-line': 'não há essa linha no canal',
  'not-a-message': 'só fala recebe reação (aviso do sistema e reação não)',
  'too-old': 'só as últimas 500 linhas do canal recebem reação',
  'bad-reaction': 'reação é um emoji só ou um destes nomes: seen, agree, done, disagree, question',
  limit: 'a fala já tem reações demais (3 por membro, 12 diferentes no total)',
  'slow-down': 'reações demais em pouco tempo; espere um minuto',
  'unknown-poll': 'não há enquete com esse número no canal',
  'too-long': 'texto longo demais (pergunta até 2000 caracteres, opção até 300, motivo até 1000)',
  'vote-first': 'você deve voto numa enquete aberta deste canal: vote antes de abrir outra',
  'nobody-called': 'a enquete não chamaria ninguém (quem abre não vota)',
  'poll-closed': 'a enquete já fechou',
  'not-called': 'a enquete não chama você',
  'bad-option': 'opção inválida: use o número da opção ou o texto dela',
  'not-author': 'só quem abriu a enquete (ou a pessoa, num canal dela) a encerra',
  'broadcast-not-asked': 'num broadcast só o dono fala; você responde só a uma rodada aberta que perguntou a você (reply = o número da mensagem dele)',
  'no-target': 'num broadcast cada mensagem do dono diz quem atinge: passe target ({} atinge os agentes ativos)',
  'nobody-targeted': 'o alvo não atinge nenhum agente',
  'unknown-round': 'não há rodada com esse número no broadcast',
  broadcast: 'um broadcast não tem membros fixos: cada mensagem do dono escolhe quem atinge',
  'secret-file': 'arquivo com nome de segredo (.env, chaves, certificados, credenciais) não é anexado',
  'too-large': 'arquivo grande demais: o limite é 20 MB por arquivo',
  'is-folder': 'pasta não é anexada: compacte em .zip',
  'not-found': 'o arquivo não existe',
  'too-many': 'arquivos demais: o limite é 10 por fala',
  'out-of-reach': 'o arquivo está fora do seu alcance',
  'copy-failed': 'não consegui copiar o arquivo para a pasta do canal',
}

/** The fan-out's answer as the verb's: the success, or the refusal thrown with the verb's error code (`messages` overrides the text). */
export function settle<T extends { ok: true }>(r: T | { ok: false; error: Refusal }, messages?: Partial<Record<Refusal, string>>): T {
  if (!r.ok) refuse(r.error, messages?.[r.error] ?? REFUSALS[r.error] ?? r.error)
  return r
}

/** The words of `bad-name` for this name, when the general ones would not tell why (digits alone). */
export const badNameWords = (name: string): { 'bad-name'?: string } => (isNumberName(name) ? { 'bad-name': NUMBER_NAME_TEXT } : {})

export { clockText }

/** `10:42`: a time in local hours and minutes. */
export function hhmm(iso: string): string {
  const at = new Date(iso)
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

/** Lower case, no accents: how a segment of a name is compared with what the agent wrote. */
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

/**
 * Who `ref` names in the channel: the person (`usuário`, her name or her id), or a member by id (of the user, any case), whole name, or one segment
 * of the name split on " · " (a name like `claude · bancada` is answered to as `bancada`) when a single member has it.
 * `ambiguous` when several do; `unknown-member`, with the valid names in `members`, when nothing matches.
 */
export function whoByRef(deps: VerbDeps, ch: Channel, ref: string): Who {
  if (isPersonsName(deps, ref)) return USER
  if (isMember(ch, ref)) return ref
  const seat = seatById(deps.api, ref)
  if (seat !== undefined && (seat === USER || isMember(ch, seat))) return seat
  const hits = agentsOf(ch).filter((id) => deps.channels.nameOf(id) === ref)
  if (hits.length > 1) refuse('ambiguous', `mais de um membro se chama ${JSON.stringify(ref)}`, { options: hits.map((id) => whoRow(deps, id)) })
  if (hits.length === 1) return hits[0]!
  const want = fold(ref)
  const segs = want === '' ? [] : agentsOf(ch).filter((id) => deps.channels.nameOf(id).split(' · ').some((seg) => fold(seg) === want))
  if (segs.length > 1) refuse('ambiguous', `mais de um membro tem ${JSON.stringify(ref)} no nome`, { options: segs.map((id) => whoRow(deps, id)) })
  if (segs.length === 1) return segs[0]!
  const members = agentsOf(ch).map((id) => deps.channels.nameOf(id))
  refuse('unknown-member', `${JSON.stringify(ref)} não é membro do canal nem a pessoa; nomes válidos: ${members.join(', ')}`, { members })
}

/** The channel as the results name it. */
export const refOf = (ch: Channel): { id: string; name: string } => ({ id: ch.id, name: ch.name })

/** Who commands the channel now, as the results show it. */
export function ownerRow(deps: VerbDeps, ch: Channel): { kind: 'user' | 'agent'; id: string; name: string } {
  const o = ownerOf(ch)
  return { kind: o.kind, ...whoRow(deps, o.kind === 'user' ? USER : o.id) }
}
