// `agents interrupt`: the engine's interrupt on a pane that is in a turn. The act is the conductor's, through interrupt-act.ts
// (the same act the person's "Interromper" of a chat runs): when the conductor confirms on the screen that the agent stopped
// (`stopped: true`) the act tells the door the turn is done (`attention.signal`), because no engine reports it after an
// interrupt and the turn would stay busy for ever.
import { buildContext } from '../context.ts'
import { interruptWith } from '../interrupt-act.ts'
import { commanded, conductorFor, GUIA_PROP, ok, refuse, touch, wantString, type VerbDef } from './common.ts'

export const interruptVerb: VerbDef = {
  name: 'interrupt',
  needsProof: true,
  description: 'Interrupt what the agent in one of your panes is doing (Esc; Ctrl+C in a shell). It refuses with `not-busy` when the agent is idle and with `with-user` when the person is typing there.',
  help: 'Interrompe o que o agente de uma guia está fazendo.',
  input: { type: 'object', properties: { guia: GUIA_PROP }, required: ['guia'] },
  positional: ['guia'],
  async run(deps, caller, args) {
    const { paneId, target } = commanded(deps, caller, wantString(args, 'guia'), 'interrupt')
    const conductor = conductorFor(target, 'interrupt')
    const ctx = buildContext(deps, caller.slotId, target)
    const why = deps.gate.check(paneId, caller.slotId)
    if (why) refuse(why, 'a guia está com a pessoa agora; nada foi enviado')
    const r = await interruptWith(deps.api, conductor, target, ctx)
    if (r.state === 'not-busy') refuse('not-busy', 'o agente não está em turno')
    touch(deps, paneId, caller.slotId, 'interrupt')
    return ok(r.state === 'stopped' && r.proven ? 'Interrompido: o agente parou.' : 'Interrupção enviada; a parada não foi confirmada.', { interrupted: true, state: r.state, proven: r.proven }, r.proven)
  },
}
