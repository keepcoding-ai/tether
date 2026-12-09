// The order of a message's reaction pills (extensions/channels/renderer/reactions.ts, pillsOf): count descending, ties alphabetical by key.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pillsOf } from '../../extensions/channels/renderer/reactions.ts'
import type { ReactionTally } from '../../extensions/channels/rules.ts'

const by = (n: number): ReactionTally['by'] => Array.from({ length: n }, (_, i) => ({ id: `a${i}` as ReactionTally['by'][number]['id'], name: `a${i}` }))

test('pills: most reactions first; equal counts alphabetical by key (the name when the emoji has one, else the character)', () => {
  // First use order: 👍 (1), 👀 (3, named "seen"), 🎉 (3, no name).
  const tallies: ReactionTally[] = [{ emoji: '👍', name: 'agree', by: by(1) }, { emoji: '👀', name: 'seen', by: by(3) }, { emoji: '🎉', by: by(3) }]
  const got = pillsOf(tallies).map(p => `${p.emoji}x${p.count}`)
  assert.deepEqual(got, ['🎉x3', '👀x3', '👍x1'], `expected ["🎉x3","👀x3","👍x1"]; got ${JSON.stringify(got)} from first-use order ${JSON.stringify(tallies.map(t => [t.emoji, t.name ?? '', t.by.length]))}`)
})
