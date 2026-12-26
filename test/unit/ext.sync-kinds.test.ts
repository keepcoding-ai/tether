// The "levar" of each kind of thing (#84): off with the one setting, and asked until she says it for that kind.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { manifest, TRAVEL_KEY, TRAVEL_KIND_KEYS } from '../../extensions/sync/manifest.ts'
import { kindOf } from '../../extensions/sync/travels.ts'

test('a kind travels only with the one setting on and her own yes for it', () => {
  const at = (sync: unknown): string[] => (['notes', 'boards', 'channels'] as const).map((k) => kindOf({ sync }, k))
  assert.deepEqual([undefined, null, [], {}].map((e) => kindOf(e, 'notes')), ['off', 'off', 'off', 'off'])
  assert.deepEqual(at({ travelNotes: true, travelBoards: true }), ['off', 'off', 'off'])
  assert.deepEqual(at({ travel: true }), ['ask', 'ask', 'ask'])
  assert.deepEqual(at({ travel: true, travelNotes: true, travelBoards: 'sim' }), ['on', 'ask', 'ask'])
  assert.deepEqual(at({ travel: true, travelBoards: true, travelChannels: true }), ['ask', 'on', 'on'])
})

test('what can be said yes to is a setting, off by default, that says what stays when it is turned off', () => {
  const s = manifest.contributes!.settings!
  for (const kind of ['notes', 'boards'] as const) {
    assert.equal(s[TRAVEL_KIND_KEYS[kind]]!.default, false)
    assert.match(s[TRAVEL_KIND_KEYS[kind]]!.description!, /Só vale com.*tudo o que está aqui fica/s)
  }
  for (const key of [TRAVEL_KIND_KEYS.notes, TRAVEL_KIND_KEYS.boards]) assert.match(s[key]!.description!, /vale para todas as suas máquinas/)
  assert.match(s[TRAVEL_KEY]!.description!, /Desligar em uma máquina desliga em todas.*tudo fica em cada máquina como está/)
  assert.equal(s[TRAVEL_KIND_KEYS.channels], undefined)
})
