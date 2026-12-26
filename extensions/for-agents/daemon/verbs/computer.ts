// `agents computer`: turns computer use on or off for a pane of yours (the slot's own `ext.computer.serve`, which wins over the
// profile's choice). The launch middleware of the computer extension reads it at every start, so it applies at the next start.
import { EXT_ID as COMPUTER_EXT } from '../../../computer/manifest.ts'
import { PROFILE_OPTION as COMPUTER_OPTION } from '../../../computer/rules.ts'
import { commanded, GUIA_PROP, ok, paneName, refuse, refuseNoConductor, touch, wantString, type VerbDef } from './common.ts'

export const computerVerb: VerbDef = {
  name: 'computer',
  needsProof: true,
  description: "Turn computer use (the screen, the mouse and the keyboard of the person's computer) on or off for one of your agent panes. It takes effect at the pane's next start; `agents restart` applies it now (it resumes the session).",
  help: 'Liga ou desliga o computer use de uma guia (vale no próximo início).',
  input: { type: 'object', properties: { guia: GUIA_PROP, on: { type: 'boolean', description: 'true: on; false: off.' } }, required: ['guia', 'on'] },
  positional: ['guia'],
  async run(deps, caller, args) {
    const on = args.on
    if (typeof on !== 'boolean') refuse('bad-request', 'on: esperava verdadeiro ou falso')
    const { paneId, target } = commanded(deps, caller, wantString(args, 'guia'), 'open-close')
    const kind = deps.api.slots.get(paneId)?.kind
    if (!kind || kind === 'shell') refuseNoConductor(target, caller, 'só uma guia de agente tem computer use')
    const slot = await deps.api.slots.setExt(paneId, { [COMPUTER_EXT]: { [COMPUTER_OPTION]: on } })
    touch(deps, paneId, caller.slotId, 'computer')
    const name = paneName(deps, paneId)
    return ok(`Computer use ${on ? 'ligado' : 'desligado'} na guia ${name}. Vale no próximo início; \`agents restart\` aplica agora.`, { computer: on, state: slot.status })
  },
}
