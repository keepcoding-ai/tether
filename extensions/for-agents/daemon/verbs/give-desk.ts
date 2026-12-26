// `agents give-desk`: an agent gives a new agent desk to an agent it governs, as the person's "Dar uma mesa a X…" does. Never
// to itself, only to an agent whose own pane it commands now (`effective()`: governing does not pass down a chain), and one
// agent desk per agent (the refusal names the one it has). The checks run before anything is made, and again in the store's
// `giveDesk` when the owner is written (`givenBy` = the caller). The desk lives in the window, so the verb asks the app to make
// it through the extension's bridge (`create-agent-desk`, renderer/sleep.ts), waits for the desk to reach the daemon's map,
// then writes the owner. With `desk`, an existing desk of anyone is given instead, which only the person's power does; the notice of a desk received reaches the new owner from that write (notices.ts).
import type { DeskMapDesk } from '../../../../src/daemon/protocol.ts'
import type { VerbApi, VerbDeps } from './common.ts'
import { isBeingId } from '../../../../src/daemon/beings/id.ts'
import { CREATE_AGENT_DESK_EVENT } from '../../sleep-names.ts'
import { agentNamed } from './give.ts'
import { askApp, SLEEP_ANSWER_MS } from './hibernate.ts'
import { ok, optString, outside, paneName, refuse, wantString, type VerbDef } from './common.ts'

/** Resolves true once `deskId` is in the desk map (now, or on a later map), false after `ms`. */
export function deskInMap(api: Pick<VerbApi, 'desks'>, deskId: string, ms: number): Promise<boolean> {
  const has = (): boolean => api.desks.map()?.desks.some((d) => d.id === deskId) === true
  if (has()) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = (v: boolean): void => { clearTimeout(timer); sub.dispose(); resolve(v) }
    const timer = setTimeout(() => done(false), ms)
    const sub = api.desks.onDidChange(() => { if (has()) done(true) })
  })
}

/** The desk named (id or unique name) as the caller sees it. */
export function pointedDesk(deps: VerbDeps, ref: string): DeskMapDesk {
  try { return deps.api.desks.pointed(ref) } catch (e) { refuse('unknown-desk', (e as Error).message) }
}

export const NO_MAP = 'a mesa nasceu na janela, mas não chegou ao tether a tempo de receber dono: ela ficou sem dono, e a pessoa pode dá-la ou fechá-la'

export const giveDeskVerb: VerbDef = {
  name: 'give-desk',
  needsProof: true,
  description: "Give a new agent desk to an agent you govern (its own pane sits in a desk of yours, or was given to you): an empty desk 'Mesa de <agent>' is born in the window, closed, and the agent owns it. Never to yourself; one agent desk per agent (`one-agent-desk` names the one it has); needs the app open. Answers the desk's id and name. `desk` gives that existing desk instead of a new one, whoever has it: only for an agent outside the tether with total reach, to any agent or to another such agent (its id).",
  help: 'Dá uma mesa de agente nova a um agente que você governa (nunca a si mesmo; uma por agente).',
  input: { type: 'object', properties: { to: { type: 'string', description: 'The agent (slot id or name) that receives the desk.' }, desk: { type: 'string', description: 'An existing desk (id or name) to give, instead of a new one.' } }, required: ['to'] },
  positional: ['to'],
  async run(deps, caller, args) {
    const to = wantString(args, 'to')
    const ref = optString(args, 'desk')
    const given = ref === undefined ? undefined : pointedDesk(deps, ref)
    if (given && !deps.store.asPerson(caller.slotId)) refuse('not-owner', 'uma mesa que já existe só a pessoa dá')
    const agent = to === 'self' ? caller.slotId : agentNamed(deps, caller, to)
    if (agent === undefined) refuse('unknown-agent', `não há agente vivo chamado ${JSON.stringify(to)}`)
    const name = outside(deps, () => paneName(deps, agent))
    if (given) {
      const ownership = await deps.store.giveDesk(given.id, agent, caller.slotId)
      return ok(`Mesa ${JSON.stringify(given.name)} dada a ${name}.`, { desk: { id: given.id, name: given.name }, ownership })
    }
    deps.store.refuseAgentGift(caller.slotId, agent, (id) => paneName(deps, id))
    const held = isBeingId(agent) ? undefined : deps.store.agentDeskOf(agent) // a being owns any number
    if (held) refuse('one-agent-desk', `${name} já tem a mesa de agente ${held.name}: uma por agente`, { desk: held })
    const r = await askApp(deps, CREATE_AGENT_DESK_EVENT, { agent, ...(isBeingId(agent) ? { agentName: name } : {}) }, 'o app não respondeu: a mesa nasce na janela e sem o app aberto não há quem a faça; nada foi feito')
    if (r.state !== 'created' || r.desk === undefined) refuse('no-app', `o app não criou a mesa (${r.state}); nada foi feito`)
    const deskId = r.desk
    // The new desk is never the giver's: a being would not see it.
    const { ownership, deskName } = await outside(deps, async () => {
      if (!(await deskInMap(deps.api, deskId, SLEEP_ANSWER_MS))) refuse('no-map', NO_MAP)
      const ownership = await deps.store.giveDesk(deskId, agent, caller.slotId)
      return { ownership, deskName: deps.api.desks.map()?.desks.find((d) => d.id === deskId)?.name ?? deskId }
    })
    return ok(`Mesa de agente ${JSON.stringify(deskName)} dada a ${name}.`, { desk: { id: deskId, name: deskName }, ownership })
  },
}
