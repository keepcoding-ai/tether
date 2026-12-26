// `agents move`: a pane of yours goes to another desk of yours, whatever it holds and with or without a process. Both desks are
// the caller's, with `open-close` on. The move is the app's (the layout lives there), asked through the bridge of hibernate.ts;
// nothing here starts, stops or wakes a slot: a running pane keeps its process, a hibernated or suspended one stays so.
import type { VerbCaller } from '../../../../src/daemon/ext-api.ts'
import type { CapabilityId } from '../../rules.ts'
import { MOVE_PANE_EVENT, type MoveAnswer, type MovePaneEvent } from '../../sleep-names.ts'
import { checkAct } from '../guard.ts'
import { commanded, GUIA_PROP, ok, paneName, poolOf, refuse, resolveIn, touch, wantString, type VerbDef, type VerbDeps } from './common.ts'
import { askApp, ownedDesk } from './hibernate.ts'

/**
 * The caller's own pane: in its own desk nobody commands it (rules.ts `effective`), so the gate does not apply as it is.
 * Refused when it was given to another agent, or while the person has it (its hand, its desk's, the owner paused, her typing).
 */
function ownPane(deps: VerbDeps, paneId: string): void {
  const { commander } = deps.store.effectiveOf(paneId)
  if (commander !== undefined && commander !== paneId) refuse('not-commanded', `a guia ${paneName(deps, paneId)} foi dada a outro agente`)
  const hand = deps.store.paneFacts(paneId).hand ?? deps.store.deskOfPane(paneId)?.hand
  if (hand || deps.store.frozen().has(paneId) || !deps.api.slots.userFree(paneId)) refuse('with-user', 'a guia está com a pessoa agora; nada foi feito')
}

/** The pane to move (or to label, `label.ts`), once the caller may act on it. */
export function movable(deps: VerbDeps, caller: VerbCaller, guia: string, cap: CapabilityId | null = 'open-close'): string {
  if (resolveIn(deps, poolOf(deps, caller.slotId), guia) === caller.slotId) {
    ownPane(deps, caller.slotId)
    return caller.slotId
  }
  const { paneId } = commanded(deps, caller, guia, cap ?? undefined)
  const why = checkAct(deps, paneId, caller.slotId)
  if (why) refuse(why, 'a guia está com a pessoa agora; nada foi feito')
  return paneId
}

export const moveVerb: VerbDef = {
  name: 'move',
  needsProof: true,
  description: "Move one of your panes to another desk of yours (`desk`, id or name), whatever it holds (agent, terminal, note, preview, channel…). Both desks must be yours. A running process keeps running; a hibernated pane stays hibernated (from then on only waking that pane wakes it, not waking a desk) and a suspended one stays suspended. The pane's own pad goes with it; a pane in the desk's pad goes to the same pad of the new desk; a pane in another pane's pad is refused (`in-pad`: it goes with that pane). Nothing comes to the front. Already there answers `already: true`. Refuses a hibernated destination (`desk-asleep`), `with-user` when the person holds the pane and `unsaved` when what is typed in it cannot be saved.",
  help: 'Muda uma guia sua para outra mesa sua, sem reiniciar nem acordar nada.',
  input: { type: 'object', properties: { guia: GUIA_PROP, desk: { type: 'string', description: 'The destination: a desk of yours (id or name).' } }, required: ['guia', 'desk'] },
  positional: ['guia', 'desk'],
  async run(deps, caller, args) {
    const guia = wantString(args, 'guia')
    const ref = wantString(args, 'desk')
    const paneId = movable(deps, caller, guia)
    const name = paneName(deps, paneId)
    const at = deps.api.desks.deskOf(paneId)
    if (!at) refuse('unknown-desk', `a guia ${name} não está em nenhuma mesa`)
    const from = ownedDesk(deps, caller, at.id)
    const to = ownedDesk(deps, caller, ref)
    const already = () => ok(`Guia ${name} já estava na mesa ${to.name}.`, { desk: to.id, already: true })
    const sleeps = `a mesa ${to.name} está hibernada; acorde-a antes (agents wake) ou escolha outra; nada foi feito`
    if (from.id === to.id) return already()
    if (to.asleep) refuse('desk-asleep', sleeps)
    const answer = (await askApp(deps, caller, MOVE_PANE_EVENT, { pane: paneId, from: from.id, desk: to.id } satisfies Omit<MovePaneEvent, 'ask'>)).state as MoveAnswer
    if (answer === 'already') return already()
    if (answer === 'no-pane') refuse('no-pane', `a guia ${name} não está na mesa ${from.name} no app; nada foi feito`)
    if (answer === 'no-desk') refuse('unknown-desk', `a mesa ${to.name} não está no app; nada foi feito`)
    if (answer === 'desk-asleep') refuse('desk-asleep', sleeps)
    if (answer === 'in-pad') refuse('in-pad', `a guia ${name} mora na prancheta de outra guia e muda junto com ela; mova a guia dona`)
    if (answer === 'unsaved') refuse('unsaved', `a guia ${name} tem conteúdo que ainda não foi gravado; ela continua na mesa ${from.name}`)
    if (answer !== 'moved') refuse('cannot', `não foi possível mover a guia ${name}; ela continua na mesa ${from.name}`)
    touch(deps, paneId, caller.slotId, 'move')
    return ok(`Guia ${name} movida para a mesa ${to.name}.`, { desk: to.id, already: false })
  },
}
