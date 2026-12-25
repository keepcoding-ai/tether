// `agents give-desk`: an agent gives a new agent desk to an agent it governs, as the person's "Dar uma mesa a X…" does. Never
// to itself, only to an agent whose own pane it commands now (`effective()`: governing does not pass down a chain), and one
// agent desk per agent (the refusal names the one it has). The checks run before anything is made, and again in the store's
// `giveDesk` when the owner is written (`givenBy` = the caller). The desk lives in the window, so the verb asks the app to make
// it through the extension's bridge (`create-agent-desk`, renderer/sleep.ts), waits for the desk to reach the daemon's map,
// then writes the owner; the notice of a desk received reaches the new owner from that write (notices.ts).
import type { VerbApi } from './common.ts'
import { CREATE_AGENT_DESK_EVENT } from '../../sleep-names.ts'
import { agentNamed } from './give.ts'
import { askApp, SLEEP_ANSWER_MS } from './hibernate.ts'
import { ok, outside, paneName, refuse, wantString, type VerbDef } from './common.ts'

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

export const NO_MAP = 'a mesa nasceu na janela, mas não chegou ao tether a tempo de receber dono: ela ficou sem dono, e a pessoa pode dá-la ou fechá-la'

export const giveDeskVerb: VerbDef = {
  name: 'give-desk',
  needsProof: true,
  description: "Give a new agent desk to an agent you govern (its own pane sits in a desk of yours, or was given to you): an empty desk 'Mesa de <agent>' is born in the window, closed, and the agent owns it. Never to yourself; one agent desk per agent (`one-agent-desk` names the one it has); needs the app open. Answers the desk's id and name.",
  help: 'Dá uma mesa de agente nova a um agente que você governa (nunca a si mesmo; uma por agente).',
  input: { type: 'object', properties: { to: { type: 'string', description: 'The agent (slot id or name) that receives the desk.' } }, required: ['to'] },
  positional: ['to'],
  async run(deps, caller, args) {
    const to = wantString(args, 'to')
    const agent = to === 'self' ? caller.slotId : agentNamed(deps, to)
    if (agent === undefined) refuse('unknown-agent', `não há agente vivo chamado ${JSON.stringify(to)}`)
    const name = paneName(deps, agent)
    deps.store.refuseAgentGift(caller.slotId, agent, (id) => paneName(deps, id))
    const held = deps.store.agentDeskOf(agent)
    if (held) refuse('one-agent-desk', `${name} já tem a mesa de agente ${held.name}: uma por agente`, { desk: held })
    const r = await askApp(deps, CREATE_AGENT_DESK_EVENT, { agent }, 'o app não respondeu: a mesa nasce na janela e sem o app aberto não há quem a faça; nada foi feito')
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
