// `agents controls`: the model, the effort, the mode and whatever else the agent of an open pane lets one change, over the service of
// the Direto (direct.ts `controls` / `control`), whose answers go out as they are. Who may: whoever may `command` the pane. What is
// typed goes through the gate in the caller's name, so it stops when the person takes the pane. The mode of its own pane is a limit of
// the caller's: the store's `modeRefusal`, asked before anything of the `set` is applied.
import { checkAct } from '../guard.ts'
import { buildContext } from '../context.ts'
import type { DirectControlResult } from '../direct.ts'
import { commanded, GUIA_PROP, ok, paneName, refuse, refuseNoConductor, refuseWhileOpening, touch, wantString, type VerbDef, type VerbDeps } from './common.ts'
import { optSet } from './inventory.ts'

/** How long a change waits for the one before it to settle (the door's settle after something typed is 2 s), and how often it looks. */
const SETTLED_MS = 3_000
const LOOK_MS = 100

/** The control that holds the agent's permission level: the conductors name it so, with no other mark. */
const MODE = 'mode'

async function settled(deps: VerbDeps, paneId: string): Promise<void> {
  const end = Date.now() + SETTLED_MS
  while (!deps.api.delivery.quiet(paneId, { ignoreDirty: true }) && Date.now() < end) await new Promise((r) => setTimeout(r, LOOK_MS))
}

export const controlsVerb: VerbDef = {
  name: 'controls',
  needsProof: true,
  description: "Read the controls of the agent open in one of your panes (its model, effort, permission mode...) with their values and options, or change them with `set`, with no restart. Each change answers what came of it: applied, asks (the agent's question is on its screen), unconfirmed, unavailable, refused...",
  help: 'Mostra ou muda o modelo, o esforço e o modo do agente aberto numa guia.',
  input: { type: 'object', properties: { guia: GUIA_PROP, set: { type: 'object', additionalProperties: { type: ['string', 'boolean'] }, description: 'For example { "model": "opus" }.' } }, required: ['guia'] },
  positional: ['guia'],
  async run(deps, caller, args) {
    const direct = deps.direct
    if (!direct) refuse('unsupported', 'os controles do agente não estão disponíveis aqui')
    const set = optSet(args)
    const { paneId, target } = commanded(deps, caller, wantString(args, 'guia'), 'command')
    if (!deps.api.slots.get(paneId)) refuseNoConductor(target, caller, 'só uma guia de agente tem controles')
    const limit = set && Object.hasOwn(set, MODE) ? deps.store.modeRefusal(caller.slotId, paneId) : undefined
    if (limit) throw limit
    const name = paneName(deps, paneId)
    const pane = { id: paneId, name }
    if (!set) {
      const { controls } = await direct.controls(paneId)
      const lines = controls.map((c) => `- ${c.id} (${c.label}): ${c.display ?? c.value ?? 'não se sabe'}${c.options ? `; opções: ${c.options.map((o) => o.value).join(', ')}` : ''}`)
      return ok(controls.length > 0 ? [`Guia ${name}:`, ...lines].join('\n') : `O agente da guia ${name} não tem controles.`, { pane, controls })
    }
    const why = checkAct({ gate: deps.gate, store: deps.store }, paneId, caller.slotId)
    if (why) refuse(why, 'a guia está com a pessoa agora; nada foi mudado')
    refuseWhileOpening(deps, paneId)
    const results: Record<string, DirectControlResult> = {}
    for (const [i, [id, value]] of Object.entries(set).entries()) {
      if (i > 0) await settled(deps, paneId)
      results[id] = await direct.control(paneId, id, value, (target) => buildContext(deps, caller.slotId, target))
    }
    touch(deps, paneId, caller.slotId, 'controls')
    return ok(`Guia ${name}: ${Object.entries(results).map(([id, r]) => `${id} ${r.state}${r.reason ? ` (${r.reason})` : ''}`).join('; ')}.`, { pane, results })
  },
}
