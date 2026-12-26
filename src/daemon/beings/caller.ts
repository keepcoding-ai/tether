// A being as the caller of a verb and of a function. The state is synthetic: there is no slot behind it, only what a verb reads of any caller
// (its id and its title).
import type { VerbCaller } from '../door/types.ts'
import type { FunctionCaller } from '../functions/registry.ts'

export function beingCaller(being: { id: string; name: string }): VerbCaller {
  return {
    slotId: being.id,
    state: { slotId: being.id, kind: 'being', name: being.name, cwd: '', status: 'running' },
    via: 'mcp',
    proven: true,
    being: { id: being.id, name: being.name },
  }
}

export function beingFunctionCaller(being: { id: string; name: string }): FunctionCaller {
  return { verb: beingCaller(being), by: { as: being.name } }
}
