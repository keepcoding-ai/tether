// `agents revoke`: takes back the pane's own owner, from any pane of a desk the caller owns (also one the person gave to another
// agent: `givenBy` stays in sight; decision F4). The pane then falls back to the desk's owner. With `desk`, takes a desk back from its
// owner, which only the person's power does (ownership.ts `revokeDesk`).
import { ownedDeskPane } from './give.ts'
import { pointedDesk } from './give-desk.ts'
import { GUIA_PROP, ok, optString, outside, paneName, refuse, touch, wantString, type VerbDef } from './common.ts'

export const revokeVerb: VerbDef = {
  name: 'revoke',
  needsProof: true,
  description: 'Take back a pane you had given to an agent (or that the person gave to one) in one of your desks: it returns to your command. Refuses with `not-given` when the pane has no owner of its own. `desk` instead of `guia` takes a whole desk back from its owner: only for an agent outside the tether with total reach.',
  help: 'Retira a posse própria de uma guia da sua mesa.',
  input: { type: 'object', properties: { guia: GUIA_PROP, desk: { type: 'string', description: 'A desk (id or name), instead of a pane.' } } },
  positional: ['guia'],
  async run(deps, caller, args) {
    const ref = optString(args, 'desk')
    if (ref !== undefined) {
      if (args.guia !== undefined) refuse('bad-request', 'diga a guia ou a mesa (desk), uma só')
      const desk = pointedDesk(deps, ref)
      await deps.store.revokeDesk(desk.id, caller.slotId)
      return ok(`Mesa ${desk.name} sem dono: é da pessoa de novo.`, { desk: { id: desk.id, name: desk.name }, ownership: null })
    }
    const paneId = ownedDeskPane(deps, caller, wantString(args, 'guia'))
    await deps.store.revokePane(paneId, caller.slotId)
    touch(deps, paneId, caller.slotId, 'revoke')
    const heir = deps.store.effectiveOf(paneId).commander
    const back = (!caller.being && !deps.store.asPerson(caller.slotId)) || heir === caller.slotId ? 'ao seu comando' : heir === undefined ? 'à pessoa' : `a ${outside(deps, () => paneName(deps, heir))}`
    return ok(`Guia ${paneName(deps, paneId)} de volta ${back}.`, { ownership: null })
  },
}
