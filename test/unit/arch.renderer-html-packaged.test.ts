// The packaged app ships no devDependency of node_modules: a page of app/renderer that links a file there opens without it
// (the installed terminal came up blank). Such a file is copied into app/dist by app/build.mjs and linked from there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RENDERER = fileURLToPath(new URL('../../app/renderer', import.meta.url))

test('no page of app/renderer links into node_modules', () => {
  const pages = readdirSync(RENDERER, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.html'))
  assert.ok(pages.includes('index.html'), 'the pages were found')
  const bad = pages.flatMap(page => [...readFileSync(join(RENDERER, page), 'utf8').matchAll(/\b(?:href|src)\s*=\s*["']([^"']*node_modules[^"']*)["']/g)].map(m => `${page}: ${m[1]}`))
  assert.deepEqual(bad, [])
})
