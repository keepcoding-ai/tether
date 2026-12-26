// What the functions of the person's own things (profiles.ts, panes.ts) share: who may run them, the confirmation of what is not
// undone, and the line of the log. They do what the pipe's requests of the same name do, over the same code (server.ts), for a
// being that has the person's power, and in its name. Each asks again whether the caller has that power (`total`): it holds even
// for a caller the catalog did not filter, and to any other the function does not exist.
import { FunctionError, unknownFunction, type FunctionCaller } from './registry.ts'

export interface PersonDeps {
  /** Whether the being has the person's power (the kind `person` of door/reach.ts). */
  total(beingId: string): boolean
  log(msg: string): void
}

export interface Me { id: string; name: string }

/** Who acts, or the answer an invented id gets. */
export function personOnly(deps: PersonDeps, caller: FunctionCaller, fn: string): Me {
  const me = caller.verb.being
  if (!me || !deps.total(me.id)) {
    const { code, message } = unknownFunction(fn)
    throw new FunctionError(code, message)
  }
  return { id: me.id, name: me.name }
}

export function confirmed(confirm: boolean | undefined, what: string): void {
  if (confirm !== true) throw new FunctionError('needs-confirm', `Nothing was done: ${what}. If that is what you want, repeat it with confirm: true.`)
}

/** The line that says who did what and on what; never what was written. */
export const note = (deps: PersonDeps, me: Me, what: string): void => { deps.log(`functions: o ser ${JSON.stringify(me.name)} (${me.id}) ${what}`) }
