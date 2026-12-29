// What a pipe connection that says in which pane it runs (the hello's `asker`, asker.ts) may ask of tetherd. An agent acts on
// its own pane and on the panes it commands; what belongs to the person stays hers; a pane that does not prove itself acts on
// none. A connection with no asker (the app, the portal, the person's terminal outside the tether) never gets here.
//
// Accepted limit: this separates the agents from each other. It is no fence against a hostile process of the same OS user,
// which can clear its environment and connect as the person's terminal does. A shell of the person is hers again once she
// types in it or starts it again, with whatever an agent left running there. A program left behind by a pane already
// forgotten names a slot unknown here when it connects, as a pane of another tether does, and counts as the person's client.
// An agent run in the person's own terminal by `open --here` was given no key: its slot is unproven, and it only reads.
//
// A pane that comes from a being (beings/origin.ts), at any depth, has the sight of that being while the being lacks the person's
// power: BEING_PANE_RULES says, for every message, how it is answered then. That holds also for a pane whose key proves
// nothing and for a process it registered. While the being has the person's power, a pane of any kind that comes from it has it too,
// once its key proves it.
//
// Naming this same home by another path in a recipe or an environment is deliberate forging, as clearing it is. Launch profiles are
// free to agents: what a profile runs in a pane the person starts counts as hers.
import type { SlotCreator } from '../core/event.ts'
import type { ClientMessage, Event } from './protocol.ts'

/**
 * An agent made the pane. An extension that names no agent acted by itself for the person who installed it (the portal does);
 * the CLI without one had an agent that no longer exists.
 */
export const madeByAgent = (creator: SlotCreator | undefined): creator is SlotCreator => creator?.kind === 'agent' && (creator.slotId !== undefined || creator.ext === 'cli')

/**
 * free: reads, the handshake, and what has a check of its own (verb, most of ext-request) or signs its author (proc-*).
 * proven: anyone who proves who it is; the new pane is signed with that identity.
 * pane: acts on the pane `slotId`. pane-open-close: the same, and needs the `open-close` capability on a pane one commands.
 * person: never an agent.
 */
export type AskerClass = 'free' | 'proven' | 'pane' | 'pane-open-close' | 'person'
type Rule = AskerClass | ((msg: Record<string, unknown>) => AskerClass)

/**
 * The requests of an extension that are the person's alone: they give power over this machine to a device from afar. The
 * extension takes them only from the app, but by the hello's own word, which any pane can say. For `remote` it is every request
 * its table marks `app` (extensions/remote/rules.ts ORIGIN; test/unit/ext.remote-codes.test.ts holds the two together).
 */
const PERSON_EXT_REQUESTS: Readonly<Record<string, readonly string[]>> = {
  remote: ['remote.on', 'device.scopes', 'device.ways', 'code.new', 'code.confirm', 'code.remove', 'pair.begin', 'pair.sas', 'pair.cancel', 'pair.state'],
}
const personExtRequest = (ext: unknown, name: unknown): boolean =>
  typeof ext === 'string' && Object.hasOwn(PERSON_EXT_REQUESTS, ext) && PERSON_EXT_REQUESTS[ext]!.includes(name as string)

/** Every message type of the pipe, classified. Total: a new type of protocol.ts does not compile until it has its line here. */
export const ASKER_RULES: Readonly<Record<ClientMessage['t'], Rule>> = {
  'auth': 'free', 'hello': 'free',
  'list': 'free', 'sessions-summary': 'free', 'sessions-query': 'free', 'context': 'free', 'perf': 'free', 'agent-names': 'free',
  'read-screen': 'free', 'detach': 'free', 'object-get': 'free', 'habits': 'free', 'desks-get': 'free', 'place-for-agent': 'free', 'pause-get': 'free', 'ronda-get': 'free',
  'create': 'proven', 'verb': 'free', 'verb-list': 'free', 'ext-request': (msg) => (personExtRequest(msg.ext, msg.name) ? 'person' : 'free'),
  'profiles-list': 'free', 'profile-save': 'free', 'profile-delete': 'free', 'agents-reload': 'free',

  'attach': 'pane', 'resize': 'pane', 'input': 'pane', 'typed': 'pane',
  'rename-slot': 'pane', 'set-slot-identity': 'pane', 'set-slot-labels': 'pane', 'seen': 'pane', 'unseen': 'pane', 'ronda-set': 'pane', 'ronda-off': 'pane',
  'start': 'pane-open-close', 'stop': 'pane-open-close', 'forget': 'pane-open-close', 'restart': 'pane-open-close', 'set-want': 'pane-open-close',
  'set-profile': (msg) => (msg.restart ? 'pane-open-close' : 'pane'),

  'shutdown': 'person', 'debug-block': 'person', 'handoff': 'person',
  'probe': 'person',
  'pause-start': 'person', 'pause-remove': 'person', 'pause-cancel': 'person', 'pause-resume': 'person', 'pause-more-answer': 'person',
  'desk-map': 'person', 'object-set': 'person', 'habit': 'person', 'habits-apply': 'person', 'agent-opened': 'person',
  'decision-hold': 'person', 'decision-release': 'person',
  'functions-offer': 'person', 'function-result': 'person',
  // Who the beings are and how far each reaches: changed by whoever has the person's power, never by an isolated being
  // (beings/registry.ts). No agent in a pane sends these.
  'being-list': 'person', 'being-add': 'person', 'being-remove': 'person', 'being-renew': 'person', 'being-reach': 'person', 'being-home': 'person',
  // A user's card: she reads it and writes hers here; an agent does both through the `users card` verb.
  'user-card': 'person', 'user-card-set': 'person',

  'proc-list': 'free', 'proc-info': 'free', 'proc-start': 'free', 'proc-stop': 'free', 'proc-restart': 'free', 'proc-adopt': 'free',
  'proc-note': 'free', 'proc-forget': 'free', 'proc-resources': 'free', 'proc-reserved': 'free', 'proc-restore': 'free', 'proc-empty': 'free',
  'proc-wait': 'free', 'proc-unwait': 'free', 'proc-use': 'free', 'proc-release': 'free', 'proc-lease': 'free', 'proc-ports': 'free',
  'proc-memory': 'free', 'proc-problems': 'free', 'proc-problem': 'free', 'proc-seen': 'free', 'proc-attach': 'free', 'proc-detach': 'free',
  'proc-host': 'free',
  // Forced, it stops the processes of everyone; without force the host refuses while anything runs.
  'proc-host-stop': (msg) => (msg.force ? 'person' : 'free'),
}

/**
 * How a message is answered to a pane that has only the sight of an isolated being, once ASKER_RULES let it through:
 * guarded: it shows nothing of others, or names a pane, which the guard then refuses as it refuses one that does not exist.
 * seen: the answer holds only what the being reaches, and what is outside is as what does not exist.
 * slot: names a pane in `slotId`: one outside is an unknown slot. proc: names a process: one of others is an unknown process.
 * denied: it shows or changes something of others or of the house, with no target to ask the reach about.
 */
export type BeingPaneRule = 'guarded' | 'seen' | 'slot' | 'proc' | 'denied'

/** Total, as ASKER_RULES: a new type of protocol.ts does not compile until it has its line here too. */
export const BEING_PANE_RULES: Readonly<Record<ClientMessage['t'], BeingPaneRule>> = {
  'auth': 'guarded', 'hello': 'guarded',
  'list': 'seen', 'sessions-summary': 'seen', 'sessions-query': 'seen', 'context': 'seen', 'agent-names': 'seen', 'object-get': 'seen',
  'habits': 'seen', 'desks-get': 'seen', 'place-for-agent': 'seen', 'pause-get': 'seen', 'profiles-list': 'seen', 'verb': 'seen', 'verb-list': 'seen', 'create': 'seen',
  'read-screen': 'slot', 'detach': 'slot', 'ronda-get': 'slot',
  'perf': 'denied', 'ext-request': 'denied', 'profile-save': 'denied', 'profile-delete': 'denied', 'agents-reload': 'denied',

  'attach': 'guarded', 'resize': 'guarded', 'input': 'guarded', 'typed': 'guarded',
  'rename-slot': 'guarded', 'set-slot-identity': 'guarded', 'set-slot-labels': 'guarded', 'seen': 'guarded', 'unseen': 'guarded', 'ronda-set': 'guarded', 'ronda-off': 'guarded',
  'start': 'guarded', 'stop': 'guarded', 'forget': 'guarded', 'restart': 'guarded', 'set-want': 'guarded', 'set-profile': 'guarded',

  'shutdown': 'denied', 'debug-block': 'denied', 'handoff': 'denied', 'probe': 'denied',
  'pause-start': 'denied', 'pause-remove': 'denied', 'pause-cancel': 'denied', 'pause-resume': 'denied', 'pause-more-answer': 'denied',
  'desk-map': 'denied', 'object-set': 'denied', 'habit': 'denied', 'habits-apply': 'denied', 'agent-opened': 'denied',
  'decision-hold': 'denied', 'decision-release': 'denied', 'functions-offer': 'denied', 'function-result': 'denied',
  'being-list': 'denied', 'being-add': 'denied', 'being-remove': 'denied', 'being-renew': 'denied', 'being-reach': 'denied', 'being-home': 'denied', 'user-card': 'denied', 'user-card-set': 'denied',

  // A process is the being's when a pane or a process that comes from it gave the recipe. Names are one for the whole house: to
  // register one that is taken is refused without saying whose it is.
  'proc-list': 'seen', 'proc-start': 'seen',
  'proc-info': 'proc', 'proc-stop': 'proc', 'proc-restart': 'proc', 'proc-note': 'proc', 'proc-forget': 'proc', 'proc-wait': 'proc', 'proc-unwait': 'proc',
  'proc-use': 'proc', 'proc-release': 'proc', 'proc-lease': 'proc', 'proc-seen': 'proc', 'proc-attach': 'proc', 'proc-detach': 'proc',
  // Adopting takes hold of any process of the machine; the ports, the memory and the process host are the house's.
  'proc-adopt': 'denied', 'proc-ports': 'denied', 'proc-memory': 'denied', 'proc-host': 'denied', 'proc-host-stop': 'denied',
  'proc-resources': 'denied', 'proc-reserved': 'denied', 'proc-restore': 'denied', 'proc-empty': 'denied', 'proc-problems': 'denied', 'proc-problem': 'denied',
}

/** What each event sent to every client becomes for such a pane: only what the being reaches (`seen`), or nothing. */
export const BEING_PANE_EVENTS: Readonly<Record<Event['t'], 'seen' | 'never'>> = {
  'data': 'seen', 'resized': 'seen', 'state': 'seen', 'removed': 'seen', 'pause': 'seen', 'desks': 'seen', 'object': 'seen', 'proc': 'seen', 'proc-data': 'seen',
  // Of a process already gone nobody says whose it was; the other ones tell of the house, or name no target.
  'proc-removed': 'never', 'sessions-changed': 'never', 'profiles': 'never', 'proc-problems': 'never', 'ext-event': 'never', 'function-call': 'never',
}

/** The class of a message; undefined for a type the pipe does not know. */
export function askerClassOf(msg: Record<string, unknown>): AskerClass | undefined {
  const t = msg.t
  if (typeof t !== 'string' || !Object.hasOwn(ASKER_RULES, t)) return undefined
  const rule = ASKER_RULES[t as ClientMessage['t']]
  return typeof rule === 'function' ? rule(msg) : rule
}

/**
 * Who the connection is right now: asked again at every message, since a key can be revoked and a pane given in between.
 * `shell`: the shell pane the agent acts through (it created the shell, used it, or commands it with the hand). `why`: what an unproven one lacks, for its message.
 * `being`: a pane that comes from a being with the person's power, or a shell that acts as one. `pane` is the one that acts (the
 * agent's, for a shell an agent opened or uses) and stays the author of what it makes, with the being's name beside its own.
 */
export type AskerIdentity = { who: 'person' } | { who: 'being'; being: string; pane: string } | { who: 'agent'; slotId: string; shell?: string } | { who: 'unproven'; why?: UnprovenWhy }
export type UnprovenWhy = 'shell-ended' | 'agent-gone' | 'two-agents' | 'agent-process'

/** Whether an agent may act on a pane that is not its own: `ok`, or why not. */
export type PaneAct = 'use' | 'open-close'
export type PaneVerdict = 'ok' | 'not-commanded' | 'with-user' | 'off'

export type AskerRefusal = 'unknown-type' | 'unproven' | UnprovenWhy | 'person-only' | Exclude<PaneVerdict, 'ok'>

/** Why this identity may not send this message; undefined when it may. `isolated`: it has only the sight of an isolated being. */
export function askerRefusal(id: AskerIdentity, msg: Record<string, unknown>, actOn: (slotId: string, paneId: string, act: PaneAct) => PaneVerdict, isolated = false): AskerRefusal | undefined {
  if (!isolated && (id.who === 'person' || id.who === 'being')) return undefined
  const cls = askerClassOf(msg)
  if (cls === undefined) return 'unknown-type'
  if (isolated && BEING_PANE_RULES[msg.t as ClientMessage['t']] === 'denied') return 'person-only'
  if (cls === 'free') return undefined
  if (id.who === 'unproven') return id.why ?? 'unproven'
  if (id.who !== 'agent') return 'person-only'
  if (cls === 'proven') return undefined
  if (cls === 'person') return 'person-only'
  const pane = msg.slotId
  if (typeof pane !== 'string' || !pane) return 'not-commanded'
  if (pane === id.slotId || pane === id.shell) return undefined
  const verdict = actOn(id.slotId, pane, cls === 'pane-open-close' ? 'open-close' : 'use')
  return verdict === 'ok' ? undefined : verdict
}

const MESSAGES: Record<AskerRefusal, string> = {
  'unknown-type': 'este tetherd não conhece este pedido: nada foi feito. Se o tether foi atualizado, peça à pessoa que reinicie o tetherd',
  'unproven': 'este painel não provou quem é (a chave dele falta ou não confere): nada foi feito. Peça à pessoa que reinicie esta guia e tente de novo',
  'shell-ended': 'a sessão deste terminal acabou: nada foi feito. Abra um terminal novo e repita o comando',
  'agent-gone': 'este terminal foi aberto ou usado por um agente que não existe mais: nada foi feito. Se você é a pessoa, use um terminal aberto por você',
  'two-agents': 'este terminal passou por mais de um agente: não age por nenhum deles, e nada foi feito. Cada um use a própria guia; a pessoa, um terminal aberto por ela',
  'agent-process': 'este comando vem de um processo de fundo que um agente registrou, iniciou ou reiniciou: ele não age por ninguém, e nada foi feito. O agente faz isto da própria guia; a pessoa, de um terminal dela',
  'person-only': 'só a pessoa faz isto, porque mexe com o que é de todos: nada foi feito. Peça a ela',
  'not-commanded': 'esta guia não é a sua nem uma que você comanda: nada foi feito. Peça à pessoa que dê a guia a você, ou fale com o agente dela',
  'with-user': 'a guia está com a pessoa agora: nada foi feito. Espere ela devolver a guia a você',
  'off': 'abrir e fechar guias está desligado para você nesta mesa: nada foi feito. Peça à pessoa que ligue',
}

/** The refusal in words. In a shell pane that acts as an agent the person may be the one reading: it says where to go. */
export function askerRefusalMessage(why: AskerRefusal, id: AskerIdentity): string {
  return MESSAGES[why] + (id.who === 'agent' && id.shell ? '. Este terminal age como um agente; se você é a pessoa, use um terminal aberto por você' : '')
}
