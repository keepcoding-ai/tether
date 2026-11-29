// The folder of the shell an empty drawer opens. Apart from drawer-rules.ts because it reads core/desk-habits (the daemon's
// side), and drawer-rules is reached by the remote web bundle (peek-rules -> escAction), which may not hold that module.
import { suggestFolder, type HabitSet } from '../../src/core/desk-habits.ts'

/**
 * The folder for the drawer's default shell (core/desk-habits): where the user is working (the pane in focus), else the most
 * recent folder (the drawer has no desk: only the overall habit), else the shell profile's folder. Undefined when none is known
 * (the chooser opens instead).
 */
export function quickCwd(sources: { paneCwd?: string; profileCwd?: string; habits: HabitSet }): string | undefined {
  return suggestFolder({ habits: sources.habits, ...(sources.paneCwd ? { pointed: sources.paneCwd } : {}), ...(sources.profileCwd ? { profileCwd: sources.profileCwd } : {}) })
}
