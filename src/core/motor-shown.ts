// Which motors the person sees: the one rule every list of profiles and agents reads (the app's profile screen and choosers,
// `tether profiles`). A motor is an agent or the shells. The shells are always shown; an agent is shown while it is on in
// the process that asks (its extension active, or a derived agent registered), and a derived agent only while its base is
// shown too. Each process states "on" from its own registry, which only the active extensions fill (app/shared/ext-state.ts).
// Profiles of a motor not shown stay in profiles.json untouched: this only leaves them out of what the person reads.
// Pure, with no runtime import, so the renderer reads it too.
import type { Profile } from './profile.ts'

/** What a process knows of its agents. */
export interface MotorsOn {
  /** The agent is on here: its extension is active, or it is a registered derived agent. */
  isOn(agent: string): boolean
  /** The base agent of a derived agent; undefined for any other. */
  baseOf?(agent: string): string | undefined
}

/** Agents that say nothing by themselves: `led-claude` needs who conducts it, so it is opened from "Seus agentes" and never offered as an agent to start. */
const NEEDS_WHO: readonly string[] = ['led-claude']

export function isMotorShown(agent: string, on: MotorsOn): boolean {
  if (NEEDS_WHO.includes(agent)) return false
  const seen = new Set<string>()
  for (let a: string | undefined = agent; a !== undefined; a = on.baseOf?.(a)) {
    if (a === 'shell') return true
    if (seen.has(a) || !on.isOn(a)) return false
    seen.add(a)
  }
  return true
}

/** The profiles the person sees, in the file's order. */
export function shownProfiles<P extends Pick<Profile, 'agent'>>(profiles: readonly P[], on: MotorsOn): P[] {
  return profiles.filter((p) => isMotorShown(p.agent, on))
}
