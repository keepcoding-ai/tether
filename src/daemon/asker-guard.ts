// What a pipe connection that says in which pane it runs (the hello's `asker`, asker.ts) may ask of tetherd. An agent acts on
// its own pane and on the panes it commands; what belongs to the person stays hers; a pane that does not prove itself acts on
// none. A connection with no asker (the app, the portal, the person's terminal outside the tether) never gets here.
//
// Accepted limit: this separates the agents from each other. It is no fence against a hostile process of the same OS user,
// which can clear its environment and connect as the person's terminal does.
import type { ClientMessage } from './protocol.ts'

/**
 * free: reads, the handshake, and what has a check of its own (create, verb, ext-request) or signs its author (proc-*).
 * pane: acts on the pane `slotId`. pane-open-close: the same, and needs the `open-close` capability on a pane one commands.
 * person: never an agent.
 */
export type AskerClass = 'free' | 'pane' | 'pane-open-close' | 'person'
type Rule = AskerClass | ((msg: Record<string, unknown>) => AskerClass)

/** Every message type of the pipe, classified. Total: a new type of protocol.ts does not compile until it has its line here. */
export const ASKER_RULES: Readonly<Record<ClientMessage['t'], Rule>> = {
  'auth': 'free', 'hello': 'free',
  'list': 'free', 'sessions-summary': 'free', 'sessions-query': 'free', 'context': 'free', 'perf': 'free', 'agent-names': 'free',
  'read-screen': 'free', 'detach': 'free', 'object-get': 'free', 'habits': 'free', 'place-for-agent': 'free', 'pause-get': 'free', 'ronda-get': 'free',
  'create': 'free', 'verb': 'free', 'verb-list': 'free', 'ext-request': 'free',
  'profiles-list': 'free', 'profile-save': 'free', 'profile-delete': 'free', 'agents-reload': 'free',

  'attach': 'pane', 'resize': 'pane', 'input': 'pane', 'typed': 'pane',
  'rename-slot': 'pane', 'set-slot-identity': 'pane', 'seen': 'pane', 'unseen': 'pane', 'ronda-set': 'pane', 'ronda-off': 'pane',
  'start': 'pane-open-close', 'stop': 'pane-open-close', 'forget': 'pane-open-close', 'restart': 'pane-open-close', 'set-want': 'pane-open-close',
  'set-profile': (msg) => (msg.restart ? 'pane-open-close' : 'pane'),

  'shutdown': 'person', 'debug-block': 'person',
  'pause-start': 'person', 'pause-remove': 'person', 'pause-cancel': 'person', 'pause-resume': 'person', 'pause-more-answer': 'person',
  'desk-map': 'person', 'object-set': 'person', 'habit': 'person', 'habits-apply': 'person', 'agent-opened': 'person',
  'decision-hold': 'person', 'decision-release': 'person',

  'proc-list': 'free', 'proc-info': 'free', 'proc-start': 'free', 'proc-stop': 'free', 'proc-restart': 'free', 'proc-adopt': 'free',
  'proc-note': 'free', 'proc-forget': 'free', 'proc-resources': 'free', 'proc-reserved': 'free', 'proc-restore': 'free', 'proc-empty': 'free',
  'proc-wait': 'free', 'proc-unwait': 'free', 'proc-use': 'free', 'proc-release': 'free', 'proc-lease': 'free', 'proc-ports': 'free',
  'proc-memory': 'free', 'proc-problems': 'free', 'proc-problem': 'free', 'proc-seen': 'free', 'proc-attach': 'free', 'proc-detach': 'free',
  'proc-host': 'free',
  // Forced, it stops the processes of everyone; without force the host refuses while anything runs.
  'proc-host-stop': (msg) => (msg.force ? 'person' : 'free'),
}

/** The class of a message; undefined for a type the pipe does not know. */
export function askerClassOf(msg: Record<string, unknown>): AskerClass | undefined {
  const t = msg.t
  if (typeof t !== 'string' || !Object.hasOwn(ASKER_RULES, t)) return undefined
  const rule = ASKER_RULES[t as ClientMessage['t']]
  return typeof rule === 'function' ? rule(msg) : rule
}

/** Who the connection is right now: asked again at every message, since a key can be revoked in between. */
export type AskerIdentity = { who: 'person' } | { who: 'agent'; slotId: string } | { who: 'unproven' }

/** Whether an agent may act on a pane that is not its own: `ok`, or why not. */
export type PaneAct = 'use' | 'open-close'
export type PaneVerdict = 'ok' | 'not-commanded' | 'with-user' | 'off'

export type AskerRefusal = 'unknown-type' | 'unproven' | 'person-only' | Exclude<PaneVerdict, 'ok'>

/** Why this identity may not send this message; undefined when it may. */
export function askerRefusal(id: AskerIdentity, msg: Record<string, unknown>, actOn: (slotId: string, paneId: string, act: PaneAct) => PaneVerdict): AskerRefusal | undefined {
  if (id.who === 'person') return undefined
  const cls = askerClassOf(msg)
  if (cls === undefined) return 'unknown-type'
  if (cls === 'free') return undefined
  if (id.who === 'unproven') return 'unproven'
  if (cls === 'person') return 'person-only'
  const pane = msg.slotId
  if (typeof pane !== 'string' || !pane) return 'not-commanded'
  if (pane === id.slotId) return undefined
  const verdict = actOn(id.slotId, pane, cls === 'pane-open-close' ? 'open-close' : 'use')
  return verdict === 'ok' ? undefined : verdict
}

const MESSAGES: Record<AskerRefusal, string> = {
  'unknown-type': 'este tetherd não conhece este pedido: nada foi feito. Se o tether foi atualizado, peça à pessoa que reinicie o tetherd',
  'unproven': 'este painel não provou quem é (a chave dele falta ou não confere): nada foi feito. Peça à pessoa que reinicie esta guia e tente de novo',
  'person-only': 'só a pessoa faz isto, porque mexe com o que é de todos: nada foi feito. Peça a ela',
  'not-commanded': 'esta guia não é a sua nem uma que você comanda: nada foi feito. Peça à pessoa que dê a guia a você, ou fale com o agente dela',
  'with-user': 'a guia está com a pessoa agora: nada foi feito. Espere ela devolver a guia a você',
  'off': 'abrir e fechar guias está desligado para você nesta mesa: nada foi feito. Peça à pessoa que ligue',
}

export function askerRefusalMessage(why: AskerRefusal): string { return MESSAGES[why] }
