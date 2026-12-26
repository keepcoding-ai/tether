// Her "levar", said on one machine (#84), on the other one: settings.json changes on its disk by the sync, no screen asks tetherd for
// anything, and what is there begins to go and what was sent comes. Everything is looked at on the disk.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { SLOW, until } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { things } from './things-homes.ts'

const { root, home } = things()

test('the answer arrives by the sync, and the notes and the boards of the second machine begin with no request', SLOW, async () => {
  const [a, b] = [home('a', { kinds: 'ask' }), home('b', { kinds: 'ask' })]
  a.put('de-a.md', 'a\n')
  b.put('de-b.md', 'b\n')
  await Promise.all([a.start(), b.start()])
  await a.board('create', { name: 'De A' })
  await b.board('create', { name: 'De B' })
  const remote = bareRemote(root())
  await a.connect(remote)
  await b.connect(remote)
  assert.deepEqual([b.records('note'), b.records('boards')], [[], []])

  a.say({ travelNotes: true, travelBoards: true })
  await a.settle()
  await a.sync()
  assert.equal((await b.sync()).applied?.settings, true, 'her answer came')
  await until('the notes of both on the second machine', () => b.records('note').length === 2 && existsSync(join(b.notes, 'de-a.md')), 30_000)
  await until('the boards of both on the second machine', () => b.records('boards').length === 2, 30_000)
})
