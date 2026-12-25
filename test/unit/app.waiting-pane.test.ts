// What a pane says while its slot waits on this machine (app/renderer/waiting-pane.ts).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { closeWaitingSituation, waitingOverlay, waitingTip } from '../../app/renderer/waiting-pane.ts'
import type { WaitingSlot } from '../../app/shared/api.ts'

const folder: WaitingSlot = { slotId: 's1', place: 'terreno', rel: 'casa/planta' }
const locked: WaitingSlot = { slotId: 's1', locked: true }
const unexplained: WaitingSlot = { slotId: 's1' }
const ids = (o: ReturnType<typeof waitingOverlay>): string[] => o.choices.map(c => c.id)

describe('waiting pane', () => {
  test('a folder: says which one it had, and choosing one is the main action', () => {
    const o = waitingOverlay(folder)
    assert.match(o.title, /pasta desta guia ficou na outra máquina/)
    assert.match(o.text, /"terreno\/casa\/planta"/)
    assert.deepEqual(ids(o), ['give-folder', 'close'])
    assert.equal(o.choices.find(c => c.tone === 'safe')?.label, 'Escolher a pasta')
    assert.match(waitingOverlay(folder, { error: 'ela não existe' }).text, /ela não existe/)
    assert.deepEqual(ids(waitingOverlay(folder, { busy: true })), [])
  })

  test('the passphrase: says so and never asks for a folder; no reason yet: only what is known', () => {
    const o = waitingOverlay(locked)
    assert.match(o.title, /espera a senha/)
    assert.deepEqual(ids(o), ['sync-passphrase', 'close'])
    assert.doesNotMatch(JSON.stringify(o), /pasta/)
    assert.deepEqual(ids(waitingOverlay(unexplained)), ['close'])
  })

  test('closing is never called harmless: the card and the question say it leaves the other machine too', () => {
    for (const w of [folder, locked, unexplained]) {
      const close = waitingOverlay(w).choices.find(c => c.id === 'close')!
      assert.match(close.consequence, /também da outra máquina/)
      assert.notEqual(close.tone, 'safe')
      const d = closeWaitingSituation(w, 'Fora da casa')
      assert.match(`${d.title} ${d.message}`, /outra máquina/)
      assert.deepEqual(d.choices.map(c => c.tone), ['destructive'])
      assert.equal(d.remember, undefined)
      assert.notEqual(waitingTip(w), '')
    }
  })
})
