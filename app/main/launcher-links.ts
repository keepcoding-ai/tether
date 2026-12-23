// What of an installed tether (versions/<v>/, src/update/layout.ts) goes through the launcher instead of the executable: the
// relaunch, the shortcuts and tether://. Anywhere else (a dev run, a direct install) everything stays on the executable.
import { dirname } from 'node:path'
import { installedVersion } from '../../src/update/health.ts'
import { LAUNCHER_FLAG, launcherCommand, type LaunchCommand } from '../../src/update/launch-command.ts'
import { isDir, isInside, readCurrent, samePath, versionDir } from '../../src/update/layout.ts'

/** How the app at `execPath` is started again with `args`, carried by the version that is running. */
export async function startCommand(execPath: string, args: readonly string[]): Promise<LaunchCommand> {
  const at = await installedVersion(execPath)
  return at ? launcherCommand(at.root, at.version, args) : { exe: execPath, args: [...args] }
}

/**
 * The launcher for what outlives this run (shortcuts, tether://): the one of the last version seen healthy, so a version on
 * probation is never the way in. Undefined outside an installed tether.
 */
export async function lastingCommand(execPath: string): Promise<(LaunchCommand & { root: string }) | undefined> {
  const at = await installedVersion(execPath)
  if (!at) return undefined
  const state = await readCurrent(at.root).catch(() => undefined)
  const healthy = state?.confirmed ?? state?.current
  const version = healthy !== undefined && await isDir(versionDir(at.root, healthy)) ? healthy : at.version
  return { root: at.root, ...launcherCommand(at.root, version) }
}

export interface ShortcutLink { target: string; args?: string; cwd?: string }

const FLAG_ARGUMENT = new RegExp(`"${LAUNCHER_FLAG}[^"]*"|${LAUNCHER_FLAG}\\S+`, 'g')

/** The change that routes a shortcut of this install through the launcher; undefined when it already does, or is not of it. */
export function planShortcut(link: ShortcutLink, root: string, command: LaunchCommand): Required<ShortcutLink> | undefined {
  if (!isInside(root, link.target)) return undefined
  const kept = (link.args ?? '').replace(FLAG_ARGUMENT, '').trim()
  const args = [...command.args.map(a => `"${a}"`), kept].filter(Boolean).join(' ')
  if (samePath(link.target, command.exe) && link.args === args) return undefined
  return { target: command.exe, args, cwd: dirname(command.exe) }
}

/** Electron's `shell`, as far as the shortcuts go. */
export interface ShortcutShell {
  readShortcutLink(path: string): ShortcutLink
  writeShortcutLink(path: string, operation: 'update', options: Required<ShortcutLink> & { appUserModelId: string }): boolean
}

/** Routes the shortcuts that exist among `paths`; none is created. */
export function routeShortcuts(paths: readonly string[], shell: ShortcutShell, root: string, command: LaunchCommand, aumid: string, log: (message: string) => void): void {
  for (const path of paths) {
    let link: ShortcutLink
    try { link = shell.readShortcutLink(path) } catch { continue /* no such shortcut */ }
    const change = planShortcut(link, root, command)
    if (!change) continue
    const written = shell.writeShortcutLink(path, 'update', { ...change, appUserModelId: aumid })
    log(`atalho: ${path} ${written ? 'passa pelo lançador' : 'não pôde ser regravado'}`)
  }
}

/** Whether a tether:// command line runs an executable of this install. */
export function commandInside(commandLine: string, root: string): boolean {
  const exe = /^\s*"([^"]+)"/.exec(commandLine)?.[1]
  return exe !== undefined && isInside(root, exe)
}
