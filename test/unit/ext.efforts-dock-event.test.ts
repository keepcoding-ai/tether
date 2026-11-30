import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createEffortEmbeds, type WorkbenchDock } from '../../extensions/efforts/renderer/embed.ts'

const home = (): WorkbenchDock => ({ reveal: () => true, openEffort: () => true })

test('onDidChangeDock: fires when the home is given and taken back; stops when disposed', () => {
  const embeds = createEffortEmbeds()
  let n = 0
  const sub = embeds.onDidChangeDock(() => { n++ })
  const handle = embeds.dock(home())
  assert.equal(n, 1)
  handle.dispose()
  assert.equal(n, 2)
  sub.dispose()
  embeds.dock(home())
  assert.equal(n, 2)
})

test('onDidChangeDock: silent when nothing changes (same home again, a stale handle)', () => {
  const embeds = createEffortEmbeds()
  let n = 0
  embeds.onDidChangeDock(() => { n++ })
  const a = home()
  const first = embeds.dock(a)
  embeds.dock(a)
  assert.equal(n, 1)
  const b = home()
  embeds.dock(b)
  assert.equal(n, 2, 'a new home is a change')
  first.dispose()
  assert.equal(n, 2, 'a handle of a replaced home takes nothing back')
  assert.equal(embeds.docked(), b)
})

test('onDidChange (the Regency listens to it) does not fire on dock()', () => {
  const embeds = createEffortEmbeds()
  let n = 0
  embeds.onDidChange(() => { n++ })
  embeds.dock(home()).dispose()
  assert.equal(n, 0)
})

test('a throwing dock listener does not stop the others', () => {
  const embeds = createEffortEmbeds()
  const log = console.error
  console.error = () => {}
  try {
    let n = 0
    embeds.onDidChangeDock(() => { throw new Error('x') })
    embeds.onDidChangeDock(() => { n++ })
    embeds.dock(home())
    assert.equal(n, 1)
  } finally { console.error = log }
})
