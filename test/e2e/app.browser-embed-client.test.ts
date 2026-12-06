// E2E: a tab's window, embedded as a child window of the app's (app/main/win32-embed.ts, extensions/browser/process-child.ts),
// has its client area exactly at the window's rectangle. The page view fills the client area at the size the core placed the
// window at; any non-client border cuts the page (the person saw the right edge of a page cut: the Google "Fazer login" button).
// The fixture creates the carrier with the tether's EMBEDDED_WINDOW_OPTIONS, embeds it in a never-shown parent and measures.
// What it counts: pixels of non-client border on each side, for three sizes. Windows only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { EMBEDDED_WINDOW_OPTIONS } from '../../app/main/win32-embed.ts'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const fixture = join(root, 'test', 'e2e', 'fixtures', 'embed-client', 'main.cjs')

interface Measure { window: { width: number; height: number }; client: { x: number; y: number; width: number; height: number } }

function measure(options: object): Measure[] {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.startsWith('TETHER')) env[k] = v
  const r = spawnSync(electronPath, [fixture, JSON.stringify(options)], { cwd: root, env, encoding: 'utf8', timeout: 60_000 })
  const line = (r.stdout ?? '').split(/\r?\n/).find(l => l.startsWith('EMBED '))
  assert.ok(line, `the fixture answered (status ${r.status}): ${r.stderr?.slice(-500)}`)
  return JSON.parse(line.slice(6)) as Measure[]
}

test('embedded tab window: the client area is the whole window (no border cuts the page)', { skip: process.platform !== 'win32', timeout: 120_000 }, () => {
  const got = measure(EMBEDDED_WINDOW_OPTIONS)
  console.log('tether options', JSON.stringify(got))
  for (const m of got) {
    assert.deepEqual(m.client, { x: 0, y: 0, width: m.window.width, height: m.window.height }, `client = window at ${m.window.width}×${m.window.height}`)
  }
  // The cause, kept visible: Electron's default thick frame leaves the invisible resize borders in the non-client area.
  const { thickFrame: _drop, ...withFrame } = EMBEDDED_WINDOW_OPTIONS
  const before = measure(withFrame)
  console.log('default thick frame', JSON.stringify(before))
  assert.ok(before.some(m => m.client.width < m.window.width), 'with the default thick frame the client is narrower than the window (the cut)')
})
