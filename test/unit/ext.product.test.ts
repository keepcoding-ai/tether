// The product's list of extension levels (app/shared/ext-product.ts) against the real manifests.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { manifests as catalog } from '../../extensions/index.manifests.ts'

const manifests = new Map(catalog.map(m => [m.id, m]))

const { builtin, default: byDefault, companions } = PRODUCT_EXTENSIONS
const listed = [...builtin, ...byDefault, ...Object.keys(companions)]
// Agent CLIs (besides claude and codex) and the hands: off until the person turns them on; companions may follow them. claude-soul is retired.
const offByDefault = ['claude-soul', 'codewhale', 'hands', 'hermes', 'omp', 'openclaude', 'openclaw', 'opencode', 'qwen', 'grok', 'crush', 'aider', 'soul']
const requiresOf = (id: string): readonly string[] => manifests.get(id)?.requires ?? []

test('every listed id exists, in one group only; only the off-by-default and experimental extensions are left out', () => {
  assert.deepEqual(listed.filter(id => !manifests.has(id)), [])
  assert.equal(new Set(listed).size, listed.length)
  assert.deepEqual([...manifests.keys()].filter(id => !listed.includes(id)).sort(), [...offByDefault, 'boards', 'efforts', 'issues', 'regency', 'tether-dev'].sort())
})

test('a builtin requires only builtins; a default, only builtins or defaults', () => {
  for (const id of builtin) for (const r of requiresOf(id)) assert.ok(builtin.includes(r), `${id} requer ${r}`)
  for (const id of byDefault) for (const r of requiresOf(id)) assert.ok(builtin.includes(r) || byDefault.includes(r), `${id} requer ${r}`)
})

test('a companion follows a builtin or a default, and requires only builtins, it, or what it requires', () => {
  for (const [id, followed] of Object.entries(companions)) {
    assert.ok(builtin.includes(followed) || byDefault.includes(followed) || offByDefault.includes(followed), `${id} segue ${followed}`)
    // A companion of an off-by-default extension may also need a default one (the conductors need for-agents).
    const on = new Set([...builtin, followed, ...(offByDefault.includes(followed) ? byDefault : [])])
    for (const x of on) for (const r of requiresOf(x)) on.add(r) // a Set visits what is added while iterating
    for (const r of requiresOf(id)) assert.ok(on.has(r), `${id} requer ${r}`)
  }
})
