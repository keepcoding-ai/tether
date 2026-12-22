// Who asks, as a connection says it: the pane a process runs in (TETHER_SLOT_ID) and the key of that pane's run
// (TETHER_SLOT_KEY). The CLI sends it in the hello; tetherd resolves it (asker-guard.ts). The key is never logged.
import { ENV_SLOT } from '../agents/types.ts'
import { ENV_SLOT_KEY } from './door/types.ts'

export interface Asker { slotId: string; key?: string }

/** The pane this environment belongs to; undefined outside every pane (the person's own terminal). */
export function askerFrom(env: NodeJS.ProcessEnv): Asker | undefined {
  const slotId = env[ENV_SLOT]?.trim()
  if (!slotId) return undefined
  const key = env[ENV_SLOT_KEY]?.trim()
  return { slotId, ...(key ? { key } : {}) }
}

/** The hello's `asker`, when it has the shape. */
export function parseAsker(raw: unknown): Asker | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { slotId, key } = raw as { slotId?: unknown; key?: unknown }
  if (typeof slotId !== 'string' || !slotId || (key !== undefined && typeof key !== 'string')) return undefined
  return { slotId, ...(key !== undefined ? { key } : {}) }
}
