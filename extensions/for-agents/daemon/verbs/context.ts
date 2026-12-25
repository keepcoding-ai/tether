// `agents context`: the context of an agent's pane from tetherd's context service (proposta.md §2, porta a). Without `guia`, the
// caller's own pane; with it, a pane the caller commands or only sees (the rule of `agents last-answer`, P1). One pane waits for
// the refresh of stale data up to 1,5 s (P9); the loop only awaits, the read runs on the context lane. `pendingCompact` comes
// from the queue of deferred commands (PendingCommands), the one place that knows a compaction is waiting.
import { contextLine, withAge } from '../../../../src/context/view.ts'
import { GUIA_PROP, ok, ownPaneOf, paneName, poolOf, refuse, relation, resolveIn, type VerbDef } from './common.ts'

export const contextVerb: VerbDef = {
  name: 'context',
  needsProof: false,
  description: 'How full the context window of an agent is: tokens used, the window, the percent used by the tether\'s ruler (used / whole window), the engine\'s own number apart (`engineReported`, `discrepancy` when they differ: go by the larger), compactions and the age of the data. Without `guia`, your own pane; with it, a pane of yours (also one you only see).',
  help: 'Mostra o contexto do agente de uma guia (sem guia: a sua).',
  input: { type: 'object', properties: { guia: GUIA_PROP } },
  positional: ['guia'],
  async run(deps, caller, args) {
    const guia = typeof args.guia === 'string' && args.guia.trim() !== '' ? args.guia.trim() : undefined
    let paneId = guia ?? ownPaneOf(caller)
    if (paneId !== caller.slotId) {
      const found = resolveIn(deps, poolOf(deps, caller.slotId), paneId)
      if (found === undefined || relation(deps, caller.slotId, found).rel === undefined) refuse('not-mine', `nenhuma guia sua se chama ${JSON.stringify(paneId)}`)
      paneId = found
    }
    const g = await deps.api.context.fresh(paneId)
    if (!g) refuse('unsupported', `${paneName(deps, paneId)} não tem um agente cujo contexto o tether lê`)
    const answer = withAge(g, Date.now())
    // A compaction asked and not yet typed (de si, waiting for the end of the turn, or in the pane's queue) lives in the
    // extension's queue, not in the service: it is added here, so the caller does not ask for it twice.
    if (deps.pending?.has(paneId, 'compact')) return ok(`${contextLine(answer)}; compactação pendente, roda no fim do turno`, { ...answer, pendingCompact: true })
    return ok(contextLine(answer), { ...answer })
  },
}
