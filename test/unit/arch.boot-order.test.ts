// The boot order of app/renderer/main.ts, read from its source (it cannot be imported here): the microtasks the extensions
// queue while they activate call ui.desks.*, so nothing may be awaited before setupDock() has made the desks.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

/** What is wrong with the boot's top-level lines, from the activation to setupDock(). */
function bootFaults(source: string): string[] {
  const lines = source.split(/\r?\n/)
  const from = lines.indexOf('activateRendererExtensions()')
  const to = lines.indexOf('setupDock()')
  if (from < 0 || to < from) return ['activation followed by setupDock() not found']
  const between = lines.slice(from + 1, to).filter(l => !l.trimStart().startsWith('//'))
  const faults = between.filter(l => /\bawait\b/.test(l)).map(l => `await before setupDock(): ${l.trim()}`)
  if (!between.some(l => l.startsWith('registerDerivedAgents('))) faults.push('derived agents not applied between the activation and setupDock()')
  return faults
}

test('the desks are born in the same turn as the activation, with the derived agents applied in between', () => {
  const main = readFileSync(fileURLToPath(new URL('../../app/renderer/main.ts', import.meta.url)), 'utf8')
  assert.deepEqual(bootFaults(main), [])
  // The order that logged three errors at every start: the check must catch it.
  const old = ['activateRendererExtensions()', 'await loadDerivedAgents()', 'setupDock()'].join('\n')
  assert.deepEqual(bootFaults(old), ['await before setupDock(): await loadDerivedAgents()', 'derived agents not applied between the activation and setupDock()'])
  // The function that stands for the apply does apply.
  assert.match(main, /function registerDerivedAgents\([^\n]*\{\r?\n[\s\S]{0,80}?applyDerivedAgents\(/)
})
