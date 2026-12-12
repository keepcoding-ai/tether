// The boards screen must not load zod, like the issues': every file reachable at run time from extensions/boards/renderer/** and from filter-rules.ts
// (renderer.ts is only the glue that gives the screen the app's action bar, which the app loads with zod anyway; like the issues' test, it is not an entry)
// (the rules the screen shares with the daemon: filter-rules.ts, and view-rules.ts for the list and the panel) must be free of a run-time import of zod. The daemon-only code (schema.ts) cannot leak into the window.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runtimeSpecifiers, zodChain } from './arch.issues-renderer-no-zod.test.ts'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const BOARDS = join(ROOT, 'extensions', 'boards')
const sourcesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourcesUnder(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [join(dir, e.name)] : []))

test('nothing reachable at run time from the boards renderer and its rules imports zod', () => {
  const dir = join(BOARDS, 'renderer')
  const entries = [join(BOARDS, 'filter-rules.ts'), join(BOARDS, 'view-rules.ts'), ...(existsSync(dir) ? sourcesUnder(dir) : [])]
  const chain = zodChain(entries)
  assert.equal(chain, undefined, `zod reached: ${chain?.map((p) => (p.startsWith(ROOT) ? relative(ROOT, p) : p)).join(' -> ')}`)
})

test('the check does see zod in the daemon-only schema (so the test above can fail)', () => {
  const chain = zodChain([join(BOARDS, 'schema.ts')])
  assert.ok(chain && chain.at(-1) === 'zod')
  assert.deepEqual(runtimeSpecifiers("import type { A } from 'zod'"), [])
})
