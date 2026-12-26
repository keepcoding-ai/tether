// `agents give-desk`: an agent gives a new agent desk to an agent it governs, as the person's "Dar uma mesa a X…" does. Never
// to itself, only to an agent whose own pane it commands now (`effective()`: governing does not pass down a chain), and one
// agent desk per agent (the refusal names the one it has). The checks run before anything is made, and again in the store's
// `giveDesk` when the owner is written (`givenBy` = the caller). The desk lives in the window, so the verb asks the app to make
// it through the extension's bridge (`create-agent-desk`, renderer/sleep.ts), waits for the desk to reach the daemon's map,
// then writes the owner. With `desk`, an existing desk of anyone is given instead, which only the person's power does; the notice of a desk received reaches the new owner from that write (notices.ts).
import type { DeskMapDesk } from '../../../../src/daemon/protocol.ts'
import type { VerbDeps } from './common.ts'
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import { isBeingId } from '../../../../src/daemon/beings/id.ts'
import { CREATE_AGENT_DESK_EVENT } from '../../sleep-names.ts'
import { agentNamed } from './give.ts'
import { askApp, type SleepReply } from './hibernate.ts'
import { ok, optString, outside, paneName, refuse, wantString, type VerbDef } from './common.ts'

/**
 * Resolves once the desk the app made is in the desk map, whatever it takes. Refuses `no-map`, naming the desk, when that will
 * not come: the app went first, or a map without it arrived. The app reads each map off the layout as it is when it sends it,
 * so one that comes after the desk was made and lacks it says the desk is closed.
 */
export async function deskInMap(deps: VerbDeps, caller: VerbCaller, deskId: string, made: SleepReply): Promise<void> {
  const { desks } = deps.api
  const has = (): boolean => desks.map()?.desks.some((d) => d.id === deskId) === true
  if (has()) return
  const end = await deps.sleep.until<'there' | 'closed'>(`the desk ${deskId} in the map`, caller.slotId, made.conn, (done) => desks.onDidChange(() => done(has() ? 'there' : 'closed')))
  if (end === 'there') return
  const why = end === 'closed' ? 'mas foi fechada antes de receber dono; se ainda a quer, peça outra' : 'mas o app saiu antes de o tether saber dela: ela ficou sem dono, e a pessoa pode dá-la ou fechá-la; não peça outra sem conferir com ela'
  refuse('no-map', `a mesa ${deskId} nasceu na janela, ${why}`, { desk: { id: deskId } })
}

/** The desk named (id or unique name) as the caller sees it. */
export function pointedDesk(deps: VerbDeps, ref: string): DeskMapDesk {
  try { return deps.api.desks.pointed(ref) } catch (e) { refuse('unknown-desk', (e as Error).message) }
}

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
    const r = await askApp(deps, caller, CREATE_AGENT_DESK_EVENT, { agent, ...(isBeingId(agent) ? { agentName: name } : {}) }, 'a mesa nasce na janela e sem o app aberto não há quem a faça; nada foi feito')
    if (r.state !== 'created' || r.desk === undefined) refuse('no-app', `o app não criou a mesa (${r.state}); nada foi feito`)
    const deskId = r.desk
    // The new desk is never the giver's: a being would not see it.
    const { ownership, deskName } = await outside(deps, async () => {
      await deskInMap(deps, caller, deskId, r)
      const ownership = await deps.store.giveDesk(deskId, agent, caller.slotId)
      return { ownership, deskName: deps.api.desks.map()?.desks.find((d) => d.id === deskId)?.name ?? deskId }
    })
    return ok(`Mesa de agente ${JSON.stringify(deskName)} dada a ${name}.`, { desk: { id: deskId, name: deskName }, ownership })
  },
}
