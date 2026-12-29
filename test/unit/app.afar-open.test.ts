// A screen afar opening a big house: how many wait for the person shows before the desks mount. What main.ts gates (it needs
// the whole page to load) is held by the order of its lines; the page itself is measured apart.
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { painted } from '../../app/renderer/afar.ts'

const g = globalThis as { requestAnimationFrame?: unknown }
afterEach(() => { delete g.requestAnimationFrame })

describe('painted', () => {
  test('resolves after the frame, and not inside it', async () => {
    const said: string[] = []
    let frame = (): void => {}
    g.requestAnimationFrame = (f: () => void) => { frame = f }
    const done = painted().then(() => { said.push('painted') })
    frame()
    await Promise.resolve()
    said.push('the frame ends')
    await done
    assert.deepEqual(said, ['the frame ends', 'painted'])
  })

  test('a page nobody sees has no frame, and goes on all the same', async () => {
    g.requestAnimationFrame = () => {}
    await painted()
  })
})

test('the number is drawn and painted between the slots and the desks, and only afar', () => {
  const main = readFileSync(new URL('../../app/renderer/main.ts', import.meta.url), 'utf8')
  const open = main.slice(main.indexOf('async function onConnection('))
  const at = ['await refreshSlots()', 'if (afar && !layoutRestored) { narrow?.refresh(); await painted() }', 'await restoreLayout()'].map((l) => open.indexOf(l))
  assert.ok(at.every((i, k) => i > (at[k - 1] ?? 0)), at.join())
})
