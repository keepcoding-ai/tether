// dockview-core's stylesheet. The ESM build of dockview-core 8 ships no CSS file: the styles exist only as a string injected
// by its UMD bundle, so they are read out of it. Used by the app's build and by the web's (remote/web/afar-build.mjs).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function dockviewCss() {
  const umd = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'dockview-core', 'dist', 'dockview-core.js'), 'utf8')
  const m = /s\.textContent = ("(?:[^"\\]|\\.)*");\s*\n\s*document\.head\.appendChild\(s\)/.exec(umd)
  if (!m) throw new Error('dockview-core: CSS string not found in dist/dockview-core.js (did the package layout change?)')
  return JSON.parse(m[1])
}
