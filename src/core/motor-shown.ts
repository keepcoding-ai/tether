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

/**
 * Agents no longer offered as something to start: `claude-soul`, which `led-claude` replaced (its extension is retired, and on only
 * for who already had it on). The profiles the person made with one stay in every list; a new one starts from another agent.
 */
const RETIRED: readonly string[] = ['claude-soul']

export const isRetiredMotor = (agent: string): boolean => RETIRED.includes(agent)

/** The profile `claude-soul` came with, as it was written in profiles.json, and what it is called now. No one gets it any more. */
export const RETIRED_PROFILE = { id: 'claude-pela-soul', name: 'Claude pela Soul', agent: 'claude-soul', args: [] as string[] }
export const RETIRED_PROFILE_LABEL = 'Claude Code pelo hands'

/** A profile's fields in one order, and what says nothing (absent, false, empty) left out: one saved again with nothing changed is the same. */
export function profileSays(p: object): string {
  const said = Object.entries(p).filter(([, v]) => v !== undefined && v !== false && v !== '' && !(typeof v === 'object' && v !== null && Object.keys(v).length === 0))
  return JSON.stringify(said.sort(([a], [b]) => (a < b ? -1 : 1)))
}

/**
 * The retired agent's own profile with nothing of the person in it: it stays in the file and serves the panes that use it, and no
 * list offers it. `default` does not count: another profile made the default takes it away.
 */
export const isRetiredProfile = (p: object): boolean => profileSays({ ...p, default: undefined }) === profileSays(RETIRED_PROFILE)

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

/** The agents offered as something to start: the shown ones, and one no longer offered only with a profile the person made of it. */
export function offeredMotors(names: readonly string[], on: MotorsOn, profiles: readonly Pick<Profile, 'agent'>[]): string[] {
  return names.filter((n) => isMotorShown(n, on) && (!isRetiredMotor(n) || profiles.some((p) => p.agent === n && !isRetiredProfile(p))))
}

/** The profiles the person sees, in the file's order; the retired one that came with the tether is not among them. */
export function shownProfiles<P extends Pick<Profile, 'agent'>>(profiles: readonly P[], on: MotorsOn): P[] {
  return profiles.filter((p) => isMotorShown(p.agent, on) && !isRetiredProfile(p))
}
