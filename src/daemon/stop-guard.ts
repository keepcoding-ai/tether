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

/** What a kill still waits for: the minimum age, the agent's start report, or both. */
export type Missing = 'age' | 'report'

export interface KillCheck {
  /** `release`: old enough and reported; `cap`: the wait ran out (kill anyway); `wait`: keep polling. */
  verdict: 'release' | 'wait' | 'cap'
  missing: Missing[]
}

/** The guard's decision at `now`: what is still missing and whether the cap forces the kill. */
export function checkKill(c: AgeClock, o: { minAgeMs: number; now: number; reported: boolean; capAt: number }): KillCheck {
  const missing: Missing[] = []
  if (o.now < ageDeadline(c, o.minAgeMs)) missing.push('age')
  if (!o.reported) missing.push('report')
  if (missing.length === 0) return { verdict: 'release', missing }
  return { verdict: o.now >= o.capAt ? 'cap' : 'wait', missing }
}

const MISSING_TEXT: Record<Missing, string> = { age: 'a idade mínima', report: 'o relatório de início da sessão' }

/** Why a run ended `unconfirmed`, in words: what was missing, how old the process was, how long the stop waited. */
export function describeUnconfirmed(c: AgeClock, o: { minAgeMs: number; now: number; missing: Missing[]; waitedMs?: number }): string {
  const what = o.missing.length ? `faltava ${o.missing.map(m => MISSING_TEXT[m]).join(' e ')}` : 'nenhum relatório de início da sessão chegou'
  const waited = o.waitedMs !== undefined ? `; o stop esperou ${o.waitedMs} ms e matou mesmo assim` : ''
  return `${what} (${describeAge(c, o.minAgeMs, o.now)}${waited})`
}
