// Who asks, as a connection says it: the pane a process runs in (TETHER_SLOT_ID) and the key of that pane's run
// (TETHER_SLOT_KEY); or that it is a background process an agent registered, started or restarted (TETHER_AGENT_PROCESS), which
// has no pane to prove; one that comes from a being names it (TETHER_AGENT_BEING). The CLI sends it in the hello; tetherd resolves it (asker-guard.ts). The key is never logged.
import { samePath } from '../core/paths.ts'
import { ENV_SLOT } from '../agents/types.ts'
import { isBeingId } from './beings/id.ts'
import { ENV_SLOT_KEY } from './door/types.ts'

/** Set by tetherd on such a process, after its recipe's own variables: the tether home whose agent it was. */
export const ENV_AGENT_PROCESS = 'TETHER_AGENT_PROCESS'

/** Set with the mark on a process whose recipe comes from a being: its id. */
export const ENV_AGENT_BEING = 'TETHER_AGENT_BEING'

export interface PaneAsker { slotId: string; key?: string }
export interface ProcessAsker { agentProcess: true; being?: string }
export type Asker = PaneAsker | ProcessAsker

export const isPaneAsker = (a: Asker | undefined): a is PaneAsker => a !== undefined && 'slotId' in a

const MARKS = new Set([ENV_AGENT_PROCESS, ENV_AGENT_BEING])

/** `env` with the mark of `home` (and of the being the process comes from), or with none (undefined), whatever the spelling of a mark already in it. */
export function markAgentProcess(env: Record<string, string>, home: string | undefined, being?: string): Record<string, string> {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !MARKS.has(k.toUpperCase())))
  if (home !== undefined) out[ENV_AGENT_PROCESS] = home
  if (home !== undefined && being !== undefined) out[ENV_AGENT_BEING] = being
  return out
}

/** Who this environment is for the tether of `home`; undefined outside every pane and process of an agent (the person's own terminal). */
export function askerFrom(env: NodeJS.ProcessEnv, home: string): Asker | undefined {
  const mark = env[ENV_AGENT_PROCESS]?.trim()
  if (!mark || !samePath(mark, home)) return paneAskerFrom(env)
  const being = env[ENV_AGENT_BEING]?.trim()
  return { agentProcess: true, ...(being ? { being } : {}) }
}

/** The pane this environment belongs to. */
export function paneAskerFrom(env: NodeJS.ProcessEnv): PaneAsker | undefined {
  const slotId = env[ENV_SLOT]?.trim()
  if (!slotId) return undefined
  const key = env[ENV_SLOT_KEY]?.trim()
  return { slotId, ...(key ? { key } : {}) }
}

const IDENTITY = new Set([ENV_SLOT, ENV_SLOT_KEY, ...MARKS])

/** `env` with no pane or agent process in it, whatever the case of the names: what the app gives a CLI it runs, for the app is the person. */
export function withoutAsker(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !IDENTITY.has(k.toUpperCase())))
}

/** The hello's `asker`, when it has the shape. */
export function parseAsker(raw: unknown): Asker | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { slotId, key, agentProcess, being } = raw as { slotId?: unknown; key?: unknown; agentProcess?: unknown; being?: unknown }
  if (agentProcess === true) return being === undefined ? { agentProcess } : typeof being === 'string' && isBeingId(being) ? { agentProcess, being } : undefined
  if (typeof slotId !== 'string' || !slotId || (key !== undefined && typeof key !== 'string')) return undefined
  return { slotId, ...(key !== undefined ? { key } : {}) }
}
