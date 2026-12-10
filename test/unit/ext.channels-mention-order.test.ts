// The "@" list order, asserted through mentions.ts alone (so it loads before and after the alphabetical-order fix).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterMentionOptions } from '../../extensions/channels/renderer/mentions.ts'

test('"@" list: "todos" on top, then the members alphabetically (accent- and case-blind)', () => {
  const names = ['zé', 'Ágata', 'kai']
  const got = filterMentionOptions('', names).map(o => o.name)
  assert.deepEqual(got, ['todos', 'Ágata', 'kai', 'zé'], `expected ["todos","Ágata","kai","zé"]; got ${JSON.stringify(got)} from members ${JSON.stringify(names)}`)
})
