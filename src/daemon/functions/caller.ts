// Who calls the lean MCP entry. The entry never decides an identity: a CallerSource gives each caller its key and says, at
// every call, who that caller is now. Without a source the entry does not exist: nothing listens.
import type { VerbCaller } from '../door/types.ts'
import type { ProcBy } from '../procs.ts'

/** A caller as the functions see it. It is always an agent: what it starts in the background is never the person's. */
export interface FunctionCaller {
  /** As whom the contributed verbs run. */
  verb: VerbCaller
  /** As whom the acts on processes are signed. */
  by: ProcBy
}

/** What the entry gives a source to manage its callers with. */
export interface CallerRoutes {
  /** `id` may call from now on with `key` as its bearer (a previous key of it stops working). Answers its MCP address. */
  grant(id: string, key: string): string
  /** The key stops working and the caller's session ends. */
  revoke(id: string): void
}

export interface CallerSource {
  /** Once, when the entry is listening: from here on the source grants and revokes its callers. */
  open(routes: CallerRoutes): void | Promise<void>
  /** Who the granted `id` is now, asked at every call; undefined when it is nobody any more (the call is refused). Cheap. */
  callerOf(id: string): FunctionCaller | undefined
}
