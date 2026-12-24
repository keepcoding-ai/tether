// One run of the launcher (launcher.ts) with real processes: <root>/launcher.log, the version's executable started on its
// own, and the tetherd taken back on a rollback. Both entries use it: launcher-main.ts (node) and app/main/launcher-entry.ts.
import { spawn } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { tetherHome } from '../core/paths.ts'
import { appExe } from './launch-command.ts'
import { launch, type LaunchOutcome } from './launcher.ts'
import { isInside, UNWRITABLE_ENV, versionsDir } from './layout.ts'
import { handBackDaemon } from './rollback.ts'

/**
 * The environment the opened version gets. The launcher inherits it from the app of another version: the node and the hands
 * that one carries (TETHER_NODE, TETHER_HANDS_BUNDLED, PATH) must not follow, or the new one would keep running them.
 */
export function cleanLaunchEnv(env: NodeJS.ProcessEnv, root: string): NodeJS.ProcessEnv {
  const versions = versionsDir(root)
  const out: NodeJS.ProcessEnv = { ...env }
  for (const [key, value] of Object.entries(out)) {
    if (value === undefined) continue
    const name = key.toUpperCase()
    if (name === 'PATH') out[key] = value.split(delimiter).filter(dir => !dir || !isInside(versions, dir)).join(delimiter)
    else if ((name === 'TETHER_NODE' || name === 'TETHER_HANDS_BUNDLED') && isInside(versions, value)) delete out[key]
  }
  delete out.ELECTRON_RUN_AS_NODE
  delete out[UNWRITABLE_ENV] // of the open that could not write, not of this one
  return out
}

export async function runLauncher(root: string, args: readonly string[]): Promise<LaunchOutcome | undefined> {
  let writing: Promise<unknown> = Promise.resolve()
  const log = (message: string): void => {
    writing = writing.then(() => appendFile(join(root, 'launcher.log'), `${new Date().toISOString()} ${message}\n`)).catch(() => { /* nowhere to say it */ })
  }
  try {
    return await launch({
      root,
      log,
      handoff: (failed, to) => handBackDaemon({ home: tetherHome(), root, failed, to, log }),
      spawn: (folder, unwritable) => {
        const exe = join(folder, appExe())
        const child = spawn(exe, [...args], { cwd: folder, env: { ...cleanLaunchEnv(process.env, root), ...(unwritable ? { [UNWRITABLE_ENV]: '1' } : {}) }, detached: true, stdio: 'ignore' })
        const exited = new Promise<number | null>(resolve => {
          child.once('exit', code => resolve(code))
          child.once('error', e => { log(`não consegui abrir ${exe}: ${e.message}`); resolve(null) })
        })
        return { exited, kill: () => { child.kill() }, release: () => { child.unref() } }
      },
    })
  } catch (e) {
    log(`o lançador falhou: ${(e as Error).message}`)
    return undefined
  } finally {
    await writing
  }
}
