// The young-agent guard's clock. A kill waits until the agent PROCESS is minAgentAgeMs old, so the age is
// counted from the moment the process exists (its pid is known), not from `spawnedAt`: that one is stamped
// before the spawn (plan, host round-trip, ConPTY creating the process, ~0.5-1 s) and only filters start events.
export type AgeOrigin = 'pid' | 'spawnedAt' | 'none'

export interface AgeClock {
  /** Epoch ms at which the agent process was seen to exist (pid known); unset until then and for adopted runs. */
  aliveSince?: number
  /** ISO time of the spawn request; the fallback origin (adopted runs have only this). */
  spawnedAt?: string
}

/** Where the age is counted from: the pid's arrival when known, else the spawn request, else nowhere (age 0). */
export function ageOrigin(c: AgeClock): { since: number; origin: AgeOrigin } {
  if (c.aliveSince !== undefined) return { since: c.aliveSince, origin: 'pid' }
  if (c.spawnedAt) return { since: Date.parse(c.spawnedAt), origin: 'spawnedAt' }
  return { since: 0, origin: 'none' }
}

/** The instant (epoch ms) from which the agent may be killed, as far as age goes. */
export function ageDeadline(c: AgeClock, minAgeMs: number): number {
  return ageOrigin(c).since + minAgeMs
}

/** Age measured at `now`, the minimum and the clock's origin: what the guard logs. */
export function describeAge(c: AgeClock, minAgeMs: number, now: number): string {
  const { since, origin } = ageOrigin(c)
  return `${now - since} ms old, minimum ${minAgeMs} ms, clock from ${origin}`
}
