// The extensions' options of a slot (src/core/slot-ext.ts): what the `create` request accepts in `ext`, and what it refuses.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseSlotExt, SLOT_EXT_MAX_EXTENSIONS, SLOT_EXT_MAX_KEYS, SLOT_EXT_MAX_STRING } from '../../src/core/slot-ext.ts'

const refused = (v: unknown): boolean => 'error' in parseSlotExt(v)

describe('parseSlotExt: the ext of a create', () => {
  test('an object of objects with boolean, number and string values is kept as given', () => {
    assert.deepEqual(parseSlotExt({ computer: { serve: true }, other: { n: 3, s: 'x', off: false } }), { ext: { computer: { serve: true }, other: { n: 3, s: 'x', off: false } } })
    assert.deepEqual(parseSlotExt({}), { ext: {} })
  })
  test('anything else is refused with a sentence', () => {
    for (const v of [null, [], 'x', 1, true, { computer: true }, { computer: [] }, { computer: null }, { computer: { serve: null } }, { computer: { serve: {} } }, { computer: { serve: [1] } }, { computer: { n: Number.NaN } }, { computer: { n: Infinity } }]) {
      assert.ok(refused(v), JSON.stringify(v))
    }
    const r = parseSlotExt({ computer: { serve: 'x'.repeat(SLOT_EXT_MAX_STRING + 1) } })
    assert.ok('error' in r && /computer\.serve/.test(r.error))
  })
  test('the caps: extensions, keys and string length', () => {
    const many = (n: number, f: (i: number) => [string, unknown]): Record<string, unknown> => Object.fromEntries(Array.from({ length: n }, (_, i) => f(i)))
    assert.ok(!refused(many(SLOT_EXT_MAX_EXTENSIONS, i => [`e${i}`, {}])))
    assert.ok(refused(many(SLOT_EXT_MAX_EXTENSIONS + 1, i => [`e${i}`, {}])))
    assert.ok(!refused({ e: many(SLOT_EXT_MAX_KEYS, i => [`k${i}`, true]) }))
    assert.ok(refused({ e: many(SLOT_EXT_MAX_KEYS + 1, i => [`k${i}`, true]) }))
    assert.ok(!refused({ e: { s: 'x'.repeat(SLOT_EXT_MAX_STRING) } }))
    assert.ok(refused({ ['x'.repeat(65)]: {} }))
  })
})
