// `agents close`: the end of a pane or of its process; the `open-close` line of the desk's inventory. An owner does not close
// its own pane (that would end the very call): the person does that.
// A pane with no process (a note, a preview, a channel's tab) lives only in the app: `forget` asks the app to close it, through
// the same bridge as hibernate (hibernate.ts). Only the pane goes: the note's file and the channel stay.
import { CLOSE_PANE_EVENT, type CloseAnswer, type ClosePaneEvent } from '../../sleep-names.ts'
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import { checkAct } from '../guard.ts'
import { commanded, GUIA_PROP, mustBeSlot, ok, optString, paneName, refuse, refuseNoConductor, targetOf, touch, wantString, type VerbDef, type VerbDeps } from './common.ts'
import { askApp } from './hibernate.ts'

async function closeSlotless(deps: VerbDeps, caller: VerbCaller, paneId: string, mode: 'forget' | 'stop') {
  if (paneId === caller.slotId) refuse('bad-request', 'você não fecha a sua própria guia')
  if (mode === 'stop') refuseNoConductor(targetOf(deps, paneId), caller, 'esta guia não tem processo para parar; para fechá-la, use mode: forget')
  const why = checkAct(deps, paneId, caller.slotId)
  if (why) refuse(why, 'a guia está com a pessoa agora; nada foi feito')
  const answer = (await askApp(deps, caller, CLOSE_PANE_EVENT, { pane: paneId } satisfies Omit<ClosePaneEvent, 'ask'>)).state as CloseAnswer
  if (answer === 'no-pane') refuse('no-pane', `a guia ${paneId} não está no app`)
  if (answer === 'unsaved') refuse('unsaved', `a guia ${paneId} tem conteúdo que ainda não foi gravado; ela continua aberta`)
  return ok(`Guia ${paneId} fechada.`, { state: 'forgotten' })
}

export const closeVerb: VerbDef = {
  name: 'close',
  needsProof: true,
  description: "Close one of your panes. `mode: forget` (default) removes the pane, whatever it holds (agent, terminal, note, preview, channel…), stopping its process if it has one; a note's text is saved first and its file stays, and a channel stays open with its members. `stop` only stops the process and leaves the pane to be reused (refused when there is no process). Refuses your own pane; a pane with no process also refuses `with-user` when the person holds it and `unsaved` when what is typed in it cannot be saved.",
  help: 'Fecha uma guia: forget (padrão) tira a guia, com ou sem processo (o arquivo da nota e o canal ficam); stop só para o processo.',
  input: { type: 'object', properties: { guia: GUIA_PROP, mode: { type: 'string', enum: ['forget', 'stop'] } }, required: ['guia'] },
  positional: ['guia'],
  async run(deps, caller, args) {
    const mode = optString(args, 'mode') ?? 'forget'
    if (mode !== 'forget' && mode !== 'stop') refuse('bad-request', 'mode: forget ou stop')
    const { paneId } = commanded(deps, caller, wantString(args, 'guia'), 'open-close')
    if (!deps.api.slots.get(paneId)) return closeSlotless(deps, caller, paneId, mode)
    mustBeSlot(deps, paneId, caller)
    const name = paneName(deps, paneId)
    if (mode === 'forget') {
      await deps.api.slots.forget(paneId)
      return ok(`Guia ${name} fechada.`, { state: 'forgotten' })
    }
    const s = await deps.api.slots.stop(paneId)
    touch(deps, paneId, caller.slotId, 'close')
    return ok(`Guia ${name} parada.`, { state: s.status })
  },
}
