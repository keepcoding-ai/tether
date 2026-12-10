// The one alphabetical order of names (extensions/channels/renderer/names.ts) and the lists that use it ("@", members).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareNames, compareNamed } from '../../extensions/channels/renderer/names.ts'
import { filterMentionOptions } from '../../extensions/channels/renderer/mentions.ts'

test('compareNames: accents and case do not tell apart, and 2 comes before 10', () => {
  const got = ['zé', 'Kai-central', 'Ágata', 'kai'].sort(compareNames)
  assert.deepEqual(got, ['Ágata', 'kai', 'Kai-central', 'zé'], `expected Ágata, kai, Kai-central, zé; got ${JSON.stringify(got)}`)
  const nums = ['agente 10', 'agente 2'].sort(compareNames)
  assert.deepEqual(nums, ['agente 2', 'agente 10'], `expected 2 before 10; got ${JSON.stringify(nums)}`)
})

test('compareNamed: equal names keep a stable place by id', () => {
  const rows = [{ name: 'Kai', id: 'b' }, { name: 'kai', id: 'a' }, { name: 'Ágata', id: 'z' }]
  const got = [...rows].sort(compareNamed).map(r => r.id)
  assert.deepEqual(got, ['z', 'a', 'b'], `expected ids z, a, b; got ${JSON.stringify(got)} from ${JSON.stringify(rows)}`)
})

test('"@" list: "todos" on top, then the members alphabetically', () => {
  const names = ['zé', 'Kai-central', 'Ágata', 'kai']
  const got = filterMentionOptions('', names).map(o => o.name)
  assert.deepEqual(got, ['todos', 'Ágata', 'kai', 'Kai-central', 'zé'], `expected todos then alphabetical; got ${JSON.stringify(got)} from ${JSON.stringify(names)}`)
})
