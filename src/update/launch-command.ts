// How an installed tether's launcher is invoked. Today it is the app's own executable with a flag: no console window and no
// Node of the machine; main.cjs' banner (app/build.mjs) loads launcher.cjs (app/main/launcher-entry.ts) instead of the app.
// The shortcut, tether://, the relaunch and apply all ask `launcherCommand`: a standalone launcher replaces only it.
import { installedVersion } from './health.ts'
import { samePath, versionDir } from './layout.ts'
import { join } from 'node:path'

export const LAUNCHER_FLAG = '--tether-launcher='

/** The app's executable inside a version folder. */
export const appExe = (platform: NodeJS.Platform = process.platform): string => platform === 'win32' ? 'tether.exe' : 'tether'

export interface LaunchCommand { exe: string; args: string[] }

/** The launcher of the install at `root`, as carried by `version`, opening the app with `args`. */
export function launcherCommand(root: string, version: string, args: readonly string[] = []): LaunchCommand {
  return { exe: join(versionDir(root, version), appExe()), args: [LAUNCHER_FLAG + root, ...args] }
}

/**
 * What a process started with the flag is asked: the install to open and the app's arguments; undefined without the flag.
 * The root must be the install `execPath` is in: an argument slipped into a tether:// link never points it at another folder.
 */
export async function launcherRequest(argv: readonly string[], execPath: string): Promise<{ root: string; args: string[] } | { refused: string } | undefined> {
  const flag = argv.slice(1).find(a => a.startsWith(LAUNCHER_FLAG))
  if (flag === undefined) return undefined
  const root = flag.slice(LAUNCHER_FLAG.length)
  const mine = (await installedVersion(execPath))?.root
  if (mine === undefined || !samePath(mine, root)) return { refused: root }
  return { root: mine, args: argv.slice(1).filter(a => !a.startsWith(LAUNCHER_FLAG)) }
}
