// The portal dies and comes back, and the person unlocks again (door-rig.ts: the real page, relay, House and Chrome; the app is
// not built). A prompt of the device left open by the session that went, or that nobody answers, never holds the next one.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { DoorRig } from './door-rig.ts'

let rig: DoorRig
before(async () => { rig = await DoorRig.start() })
after(async () => { await rig?.close() })

test('the device\'s prompt is open when the portal dies: back, one tap unlocks; and "Tentar de novo" asks again at once', { timeout: 90_000 }, async () => {
  const d = await rig.device({ mobile: true })
  // The page that pairs leaves both its sessions behind; the front door opens its own.
  const ends = rig.notes.filter(n => n.note.note === 'audit' && n.note.act === 'session.end').map(n => n.note.note === 'audit' && n.note.result)
  assert.deepEqual(ends, ['closed by the peer', 'closed by the peer'])

  rig.kill()
  await rig.up()
  await d.lockReady()
  await d.finger(false)
  await d.tapLock()
  await d.page.waitForSelector('#afar-cover [data-uv="retry"]')
  await d.page.waitForFunction(() => (window as any).ceremonies.length === 1)
  rig.kill()
  await rig.up()
  await d.lockReady()
  assert.equal(await d.page.locator('#afar-cover [data-uv="retry"]').count(), 0, 'nothing of the session before is busy')

  // Nobody answers the new one either: asked again on the spot, with the finger there, it opens.
  await d.tapLock()
  await d.page.waitForFunction(() => (window as any).ceremonies.length === 2)
  await d.finger(true)
  await d.tapRetry()
  const ms = await d.mode('open', 5_000)
  const all = await d.ceremonies()
  assert.deepEqual(all.map(c => [c.kind, c.end]), [['get', 'AbortError'], ['get', 'AbortError'], ['get', 'ok']])
  console.log(`unlocked ${ms} ms after "Tentar de novo"`)
})
