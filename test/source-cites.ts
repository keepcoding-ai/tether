// What ties a text of the skills library to the source of the tether, which whoever has only the installed app does not have:
// a folder of the repository, a source file by its name, one of its scripts or tests.
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

/** Files an extension made by a person has, by name, and the one TypeScript file the skill itself carries. */
const THEIRS = new Set(['renderer.js', 'main.js', 'daemon.js', 'style.css', 'tether-ext.d.ts'])

/** The names of the scripts and styles of the repository, which a text could cite without the folder. */
const OURS = new Set((function names(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return ['node_modules', 'vendor', 'library', 'dist', 'dist-node', 'dist-hands'].includes(e.name) ? [] : names(join(dir, e.name))
    return /\.(?:js|css)$/.test(e.name) ? [e.name] : []
  })
})(ROOT + '/app').concat(readdirSync(join(ROOT, 'extensions'), { recursive: true, encoding: 'utf8' })
  .filter(f => /\.(?:js|css)$/.test(f) && !/(?:^|[\\/])(?:vendor|library|node_modules)[\\/]/.test(f)).map(f => f.split(/[\\/]/).at(-1)!)))

const FOLDER = /(?<![\w/.-])(?:app|src|extensions|test|docs|scripts)\/[^\s`'")\]]*/g
const FILE = /(?<![\w.-])[\w*][\w.*-]*\.(?:ts|tsx|mts|cts|mjs|cjs|js|css)(?![\w-])/g
const COMMAND = /\bnpm run\b[^\n`]*|\barch\.[a-z][\w-]*/g

/** Every citation of the tether's source in `text`, as it is written. */
export function sourceCites(text: string): string[] {
  const files = [...text.matchAll(FILE)].map(m => m[0]).filter(f => !THEIRS.has(f) && (!/\.(?:js|css)$/.test(f) || OURS.has(f)))
  return [...[...text.matchAll(FOLDER)].map(m => m[0]), ...files, ...[...text.matchAll(COMMAND)].map(m => m[0])]
}
