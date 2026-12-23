// The CLI path a pane keeps in TETHER_CLI. A pane outlives updates, and cleanup.ts removes old version folders, so in a
// versioned install (layout.ts) the path is <root>/bin/tether.mjs: outside versions/, it runs the CLI of the current version.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { currentPath } from './layout.ts'

const VERSIONED_CLI = /^(.+)[\\/]versions[\\/](\d+\.\d+\.\d+)[\\/]resources[\\/]app\.asar\.unpacked[\\/]bin[\\/]tether\.mjs$/

/** The version of a versioned install that `script` (its bin/tether.mjs) belongs to; undefined anywhere else. */
export function installedCodeVersion(script: string): string | undefined {
  return VERSIONED_CLI.exec(script)?.[2]
}

const SHIM = `// Written by tether (src/update/shim.ts). Runs the CLI of the current version of this install.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = join(import.meta.dirname, '..')
const { current, previous } = JSON.parse(readFileSync(join(root, 'current.json'), 'utf8'))
const cli = [current, previous]
  .map(v => join(root, 'versions', String(v), 'resources', 'app.asar.unpacked', 'bin', 'tether.mjs'))
  .find(path => existsSync(path))
if (!cli) throw new Error('tether: não achei a versão atual em ' + root)
await import(pathToFileURL(cli).href)
`

const read = (path: string): string | undefined => {
  try { return readFileSync(path, 'utf8') } catch { return undefined }
}

/**
 * `script` (this code's bin/tether.mjs), or the stable path that stands for it when it is inside a versioned install. Writes
 * that file when missing or different; if it cannot, an existing one still serves, else `script` itself.
 */
export function stableCliScript(script: string): string {
  const root = VERSIONED_CLI.exec(script)?.[1]
  if (root === undefined || !existsSync(currentPath(root))) return script
  const shim = join(root, 'bin', 'tether.mjs')
  if (read(shim) === SHIM) return shim
  try {
    mkdirSync(join(root, 'bin'), { recursive: true })
    const temp = `${shim}.${process.pid}.tmp`
    writeFileSync(temp, SHIM)
    renameSync(temp, shim)
    return shim
  } catch {
    return existsSync(shim) ? shim : script
  }
}
