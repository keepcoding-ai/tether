// Shared test hook: the renderer's icons.ts imports .svg files, which the bundler turns into strings and node cannot load.
// Run a single file with: node --import ./test/svg-hook.mjs --test <file>   (test/run-unit.mjs passes it to the whole battery).
import { register } from 'node:module'

register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs'
export async function load(url, context, next) {
  if (url.endsWith('.svg')) return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')) }
  return next(url, context)
}`))
