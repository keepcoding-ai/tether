// Her "levar" of the notes (#84), as the screen says it: the setting is saved, and the request `travel-look` follows at once. tetherd reads
// settings.json again a moment later, by its watcher or its check of 5 s, and the first trip has to begin all the same.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SLOW, until } from './issues-homes.ts'
import { things } from './things-homes.ts'

const { home } = things()

test('"levar", and the look right after it: the notes begin to go with nothing else done', SLOW, async () => {
  const a = home('a', { kinds: 'ask' })
  a.put('uma.md', 'uma\n')
  await a.start()
  assert.equal((await a.note('travel-look')).state, 'ask')
  a.say({ travelNotes: true })
  await a.note('travel-look')
  await until('the note in what is exchanged', () => a.records('note').length === 1, 30_000)
})
