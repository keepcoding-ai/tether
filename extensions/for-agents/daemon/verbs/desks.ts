// The `desks` namespace: what a being (an agent living outside the tether) does with desks of its own. It creates a desk and is
// born its owner, with no step of giving, and may own any number. The desk lives in the window, so each verb asks the app through
// the extension's bridge (hibernate.ts `askApp`, answered by renderer/sleep.ts). A pane's agent is refused: its desk is the
// person's, or its governor's, to give (`agents give-desk`).
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import { CLOSE_DESK_EVENT, CREATE_AGENT_DESK_EVENT, RENAME_DESK_EVENT, type CloseDeskEvent, type CreateAgentDeskEvent, type RenameDeskEvent } from '../../sleep-names.ts'
import { ok, optString, outside, refuse, wantString, type VerbDef, type VerbDeps } from './common.ts'
import { deskInMap, NO_MAP } from './give-desk.ts'
import { askApp, names, ownedDesk, SLEEP_ANSWER_MS, sparedOf } from './hibernate.ts'

export interface OwnDesk { id: string; name: string }

const NO_APP = 'o app não respondeu: a mesa vive na janela e sem o app aberto não há quem a mude; nada foi feito'

function beingOf(caller: VerbCaller): { id: string; name: string } {
  if (!caller.being) refuse('only-beings', 'este verbo é de um agente que vive fora do tether; a um agente de guia, quem dá uma mesa é a pessoa')
  return caller.being
}

/** The desks the being owns now. One the map lacks (the app has not said it yet) goes by its id. */
export function desksOfBeing(deps: VerbDeps, being: string): OwnDesk[] {
  const map = deps.api.desks.map()
  return deps.store.ownedDesks().filter(([, o]) => o.owner === being && !o.ended).map(([id]) => ({ id, name: map?.desks.find((d) => d.id === id)?.name ?? id }))
}

/** A new desk of the being: made by the app, waited for in the map and owned at once. Each call makes its own. */
export async function createDesk(deps: VerbDeps, caller: VerbCaller, name?: string): Promise<OwnDesk> {
  const being = beingOf(caller)
  // Until the owner is written the desk is nobody's, so the being's scope would hide it.
  return outside(deps, async () => {
    const r = await askApp(deps, CREATE_AGENT_DESK_EVENT, { agent: being.id, agentName: being.name, ...(name ? { name } : {}) } satisfies Omit<CreateAgentDeskEvent, 'ask'>, NO_APP)
    if (r.state !== 'created' || r.desk === undefined) refuse('no-app', `o app não criou a mesa (${r.state}); nada foi feito`)
    const id = r.desk
    if (!(await deskInMap(deps.api, id, SLEEP_ANSWER_MS))) refuse('no-map', NO_MAP)
    await deps.store.bornDesk(id, being.id)
    return { id, name: deps.api.desks.map()?.desks.find((d) => d.id === id)?.name ?? id }
  })
}

/** The first desks being made, by being. */
const firsts = new Map<string, Promise<OwnDesk>>()

/** The desk of a being that has none: calls that run together share it. */
export function firstDesk(deps: VerbDeps, caller: VerbCaller): Promise<OwnDesk> {
  const being = beingOf(caller).id
  const running = firsts.get(being)
  if (running) return running
  const made = createDesk(deps, caller).finally(() => { firsts.delete(being) })
  firsts.set(being, made)
  return made
}

const DESK_PROP = { type: 'string', description: 'A desk of yours (id or name).' }

const createVerb: VerbDef = {
  name: 'create',
  needsProof: true,
  description: 'Create a new empty desk in the tether and own it at once. For an agent living outside the tether, which may have any number of desks; nothing comes to the front of the person. Needs the app running. Answers the id and the name.',
  help: 'Cria uma mesa sua (de um agente que vive fora do tether).',
  input: { type: 'object', properties: { name: { type: 'string', description: 'The name of the desk. Absent: "Mesa de <you>".' } } },
  positional: ['name'],
  async run(deps, caller, args) {
    const desk = await createDesk(deps, caller, optString(args, 'name')?.trim())
    return ok(`Mesa ${JSON.stringify(desk.name)} criada (${desk.id}); ela é sua.`, { desk })
  },
}

const renameVerb: VerbDef = {
  name: 'rename',
  needsProof: true,
  description: 'Rename one of your desks. For an agent living outside the tether.',
  help: 'Muda o nome de uma mesa sua (de um agente que vive fora do tether).',
  input: { type: 'object', properties: { desk: DESK_PROP, name: { type: 'string' } }, required: ['desk', 'name'] },
  positional: ['desk', 'name'],
  async run(deps, caller, args) {
    beingOf(caller)
    const desk = ownedDesk(deps, caller, wantString(args, 'desk'))
    const name = wantString(args, 'name').trim()
    if (!name) refuse('bad-request', 'name: texto obrigatório')
    const { state } = await askApp(deps, RENAME_DESK_EVENT, { desk: desk.id, name } satisfies Omit<RenameDeskEvent, 'ask'>, NO_APP)
    if (state !== 'renamed') refuse('unknown-desk', `a mesa ${desk.name} não está no app; nada foi feito`)
    return ok(`Mesa ${desk.name} agora se chama ${JSON.stringify(name)}.`, { desk: { id: desk.id, name } })
  },
}

const CLOSE_REFUSED: Readonly<Record<string, string>> = {
  'in-view': 'a pessoa está olhando esta mesa; fechá-la a tiraria da frente dela',
  'last-desk': 'é a última mesa do app',
  unsaved: 'uma guia dela tem conteúdo que ainda não foi gravado',
}

const closeVerb: VerbDef = {
  name: 'close',
  needsProof: true,
  description: 'Close one of your desks with everything in it: the processes of its panes stop and the panes go (move out first what you want to keep, with `agents move`). For an agent living outside the tether. Refuses `with-user` when the person holds a pane there, `not-commanded` when a pane there belongs to another agent, `in-view` while she is looking at the desk and `unsaved` when what is typed in a pane cannot be saved.',
  help: 'Fecha uma mesa sua com o que há nela (de um agente que vive fora do tether).',
  input: { type: 'object', properties: { desk: DESK_PROP }, required: ['desk'] },
  positional: ['desk'],
  async run(deps, caller, args) {
    beingOf(caller)
    const desk = ownedDesk(deps, caller, wantString(args, 'desk'))
    // Every pane counts, with a process or not: closing the desk closes them all.
    const panes = deps.api.desks.map()?.desks.find((d) => d.id === desk.id)?.panes.filter((p) => p.type !== 'empty').map((p) => p.id) ?? []
    const { withUser, others } = sparedOf(deps, caller, panes)
    if (withUser.length) refuse('with-user', `a pessoa está com ${names(deps, withUser)}; nada foi feito`)
    if (others.length) refuse('not-commanded', `${names(deps, others)} não é sua para fechar; nada foi feito`)
    const { state } = await askApp(deps, CLOSE_DESK_EVENT, { desk: desk.id } satisfies Omit<CloseDeskEvent, 'ask'>, NO_APP)
    if (state === 'no-desk') refuse('unknown-desk', `a mesa ${desk.name} não está no app; nada foi feito`)
    if (state !== 'closed') refuse(CLOSE_REFUSED[state] ? state : 'cannot', `a mesa ${desk.name} não foi fechada${CLOSE_REFUSED[state] ? `: ${CLOSE_REFUSED[state]}` : ''}`)
    return ok(`Mesa ${desk.name} fechada.`, { desk: desk.id, state: 'closed' })
  },
}

export const DESK_VERBS: readonly VerbDef[] = [createVerb, renameVerb, closeVerb]
