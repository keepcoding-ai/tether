// The launch profile the hands comes with, for both sides that need it: tetherd, whose defaults have it (extensions/hands/daemon.ts),
// and the chooser, which tells it from one the person made or edited.
import { profileSays } from '../core/motor-shown.ts'
import type { Profile } from '../core/profile.ts'

/** Not a default profile; no args (the hands has no -g: its config is ~/.hands). */
export const handsFactoryProfile = (): Profile => ({ id: 'hands', name: 'hands', agent: 'hands', args: [] })

/** The hands' own profile with nothing of the person in it. */
export const isHandsFactoryProfile = (p: Profile): boolean => profileSays(p) === profileSays(handsFactoryProfile())
