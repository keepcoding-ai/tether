// The launcher's entry: `launcher-main <root> [arguments for the app…]`. Node built-ins and the tether's own daemon client
// only; how it becomes the executable the shortcut points at, and how it learns its root without being told, belong to the
// packaging.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { tetherHome } from '../core/paths.ts'
import { launch } from './launcher.ts'
import { handBackDaemon } from './rollback.ts'

const [root, ...args] = process.argv.slice(2)

function log(message: string): void {
  try { appendFileSync(join(root!, 'launcher.log'), `${new Date().toISOString()} ${message}\n`) } catch { /* nowhere to say it */ }
}

if (!root) {
  process.stderr.write('uso: launcher-main <pasta da instalação> [argumentos do app]\n')
  process.exitCode = 2
} else {
  const exe = process.platform === 'win32' ? 'tether.exe' : 'tether'
  launch({
    root,
    log,
    handoff: (failed, to) => handBackDaemon({ home: tetherHome(), root, failed, to, log }),
    spawn: folder => {
      const child = spawn(join(folder, exe), args, { cwd: folder, detached: true, stdio: 'ignore' })
      const exited = new Promise<number | null>(resolve => {
        child.once('exit', code => resolve(code))
        child.once('error', e => { log(`não consegui abrir ${join(folder, exe)}: ${e.message}`); resolve(null) })
      })
      return { exited, kill: () => { child.kill() }, release: () => { child.unref() } }
    },
  }).catch((e: unknown) => {
    log(`o lançador falhou: ${(e as Error).message}`)
    process.exitCode = 1
  })
}
