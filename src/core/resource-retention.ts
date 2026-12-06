// The shared retention of agent resources (app/shared/resource-life.ts) read synchronously from the person's settings.json,
// for the processes that hold no settings snapshot of the core: Electron main's extensions and the browser's own process
// (whose TetherMain only relays the extension's own keys). An unchanged file costs one stat (user-settings-sync.ts).
// tetherd reads its own snapshot instead (UserSettings, through `retentionDaysIn`).
import { retentionDaysIn, retentionMsOf } from '../../app/shared/resource-life.ts'
import { readUserSettings } from './user-settings-sync.ts'

/** The retention in ms, for the tether whose home is `home` and whose settings live in `userDir`. */
export function readRetentionMs(home: string, userDir: string): number {
  const tree = readUserSettings(home, { ...process.env, TETHER_HOME: home, TETHER_USER_DIR: userDir })
  return retentionMsOf(retentionDaysIn(tree))
}
