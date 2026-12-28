// The afar bench itself: the house starts seeded, the PC's page and a device's page connect, the PC shows the desks, a request a
// device must never send is counted, and nothing stays running. The renderer's own behaviour afar is not asserted here.
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { DESKS, desksShown, House, screenshot } from './house.ts'

let house: House | undefined
after(() => house?.close())

test('the bench: a seeded house, a PC and a device, and nothing left behind', { timeout: 180_000 }, async () => {
  house = await House.start()
  const pc = await house.open('pc')
  const afar = await house.open('afar', { width: 390, height: 844 })

  const desks = await desksShown(pc)
  for (const name of Object.values(DESKS)) assert.ok(desks.find(d => d.name === name)?.panes.length, `the PC shows "${name}" with its pane`)
  const split = desks.find(d => d.name === DESKS.split)!
  assert.equal(split.panes.length, 2)
  assert.equal(house.desksFile().desks.find((d: { id: string }) => d.id === split.id).frames.length, 2, 'two frames side by side')
  const size = await house.terminalSize(split.panes[0]!)
  assert.ok(size.cols > 20 && size.rows > 5, `the shell says ${size.cols}x${size.rows}`)

  // Every forbidden type, sent as a device's page would: each is refused and counted, and none reaches the house.
  const slot = split.panes[0]!
  const before = await house.refused()
  const codes = await afar.evaluate(async id => {
    const t = (window as any).tether
    const bodies = [{ t: 'resize', slotId: id, cols: 40, rows: 20 }, { t: 'desk-map', map: { desks: [], drawer: [] } }, { t: 'set-want', slotId: id, want: 'asleep' }, { t: 'functions-offer', host: {}, functions: [] }, { t: 'attach', slotId: id, cols: 40, rows: 20 }]
    const answers: string[] = []
    for (const b of bodies) answers.push((await t.request(b)).code)
    await t.saveLayout({}).catch(() => answers.push('refused'))
    answers.push((await t.request({ t: 'attach', slotId: id, observe: true })).t)
    return answers
  }, slot)
  assert.deepEqual(codes.slice(0, 6), Array(6).fill('refused'))
  assert.notEqual(codes[6], 'error', 'observing is allowed')
  const counted = await house.refused()
  for (const type of ['resize', 'desk-map', 'set-want', 'functions-offer', 'attach', 'saveLayout']) assert.ok((counted[type] ?? 0) > (before[type] ?? 0), `${type} counted`)
  assert.deepEqual(await house.terminalSize(slot), size, 'the refused resize never reached the house')
  assert.equal(house.desksFile().desks.length, desks.length, 'the refused desk-map never reached the house')

  await house.client.request({ t: 'object-set', ext: 'boards', kind: 'desk', objectId: split.id, key: 'probe', value: 1 })
  assert.deepEqual(await house.deskObjects('boards', split.id), { probe: 1 })
  assert.ok(statSync(await screenshot(afar, join(house.home, 'shots'), 'afar')).size > 0)

  const layout = JSON.stringify(house.layoutFile())
  const kept = await afar.evaluate(async () => { const a = (window as any).tether.afar; await a.saveArrangement({ front: 'x' }); return a.loadArrangement() })
  assert.deepEqual(kept, { front: 'x' })
  assert.equal(JSON.stringify(house.layoutFile()), layout)
  assert.equal(await pc.evaluate(() => 'afar' in (window as any).tether), false)
  console.log('refused from afar:', JSON.stringify(await house.refused()))

  await house.close()
  assert.deepEqual(house.alive(), [])
  house = undefined
})
