// The launch profile the hands comes with, for both sides that need it: tetherd, whose defaults have it (extensions/hands/daemon.ts),
// and the chooser, which tells it from one the person made or edited.
import type { Profile } from '../core/profile.ts'

/** Not a default profile; no args (the hands has no -g: its config is ~/.hands). */
export const handsFactoryProfile = (): Profile => ({ id: 'hands', name: 'hands', agent: 'hands', args: [] })

/** Keys in one order, and what says nothing (absent, false, empty) left out: a profile saved again with nothing changed is the same. */
function plain(p: Profile): string {
  const said = Object.entries(p).filter(([, v]) => v !== undefined && v !== false && v !== '' && !(typeof v === 'object' && v !== null && Object.keys(v).length === 0))
  return JSON.stringify(said.sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** The hands' own profile with nothing of the person in it. */
export const isHandsFactoryProfile = (p: Profile): boolean => plain(p) === plain(handsFactoryProfile())
