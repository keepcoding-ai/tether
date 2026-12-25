// The order keys of the plan's steps (extensions/issues/order-rules.ts): room between any two, the mark at the end, no repeats.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { isOrderKey, keyBetween, keysBetween, spacedKeys } from '../../extensions/issues/order-rules.ts'

const A = 'k3x'
const B = '07q'
const rising = (keys: readonly string[]): void => keys.forEach((k, i) => { assert.ok(isOrderKey(k), k); if (i > 0) assert.ok(keys[i - 1]! < k, `${keys[i - 1]} < ${k}`) })
/** Always the same random numbers. */
const dice = (seed: number) => (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }

test('the keys of a whole list: one width, in order, with room between any two and at both ends', () => {
  for (const n of [0, 1, 2, 3, 2000, 50000]) {
    const keys = spacedKeys(n)
    assert.equal(keys.length, n)
    assert.ok(keys.every((k) => k.length === 6))
    rising(keys)
    if (n > 0 && n <= 2000) for (const [lo, hi] of [[undefined, keys[0]], [keys[n - 1], undefined], ...n > 1 ? [[keys[0], keys[1]], [keys[n - 2], keys[n - 1]]] : []]) rising([lo, keyBetween(lo, hi, A), hi].filter((k) => k !== undefined))
  }
})

describe('many insertions at one spot', () => {
  const bounds: [string, string | undefined, string | undefined][] = [['between two', 'i00000', 'i01000'], ['at the start', undefined, 'i00000'], ['at the end', 'i00000', undefined], ['between close ones', 'a5', 'a6'], ['of an empty plan', undefined, undefined]]
  for (const [where, lo, hi] of bounds) {
    test(`${where}: always right after the last one, and always right before it`, () => {
      for (const side of ['after', 'before']) {
        const keys: string[] = []
        for (let i = 0; i < 1500; i++) {
          const key = side === 'after' ? keyBetween(keys.at(-1) ?? lo, hi, i % 2 ? A : B) : keyBetween(lo, keys[0] ?? hi, i % 2 ? A : B)
          assert.ok(key !== undefined && key.endsWith(i % 2 ? A : B))
          if (side === 'after') keys.push(key); else keys.unshift(key)
        }
        rising([lo, ...keys, hi].filter((k) => k !== undefined))
      }
    })
  }

  test('a plan that only grows keeps short keys', () => {
    let key = spacedKeys(1)[0]
    for (let i = 0; i < 2000; i++) key = keyBetween(key, undefined, A)
    assert.equal(key!.length, 9)
  })

  test('at random places, with marks that start and end with zeros', () => {
    const roll = dice(7)
    const marks = [A, B, '001', '100', '00z', 'zzz']
    const keys = spacedKeys(3)
    for (let i = 0; i < 4000; i++) {
      const at = roll(keys.length + 1)
      const key = keyBetween(keys[at - 1], keys[at], marks[roll(marks.length)]!)
      // Only keys that part by zeros alone may leave no room; here the caller gives the next one a new key.
      if (key === undefined) assert.match(keys[at]!.slice(keys[at - 1]!.length), /^0+$/)
      else keys.splice(at, 0, key)
    }
    assert.ok(keys.length > 3990)
    rising(keys)
  })
})

test('two machines at the same place make different keys, both inside it', () => {
  const [a, b] = [keyBetween('a5', 'a6', A)!, keyBetween('a5', 'a6', B)!]
  assert.notEqual(a, b)
  rising(['a5', ...[a, b].sort((x, y) => (x < y ? -1 : 1)), 'a6'])
})

test('a run of keys: in order, inside, and short even when long', () => {
  for (const [lo, hi] of [['i00000', 'i01000'], ['a5', 'a6'], [undefined, 'i00000'], ['i00000', undefined], [undefined, undefined]]) {
    const keys = keysBetween(lo, hi, 500, A)!
    assert.equal(keys.length, 500)
    rising([lo, ...keys, hi].filter((k) => k !== undefined))
    assert.ok(Math.max(...keys.map((k) => k.length)) <= 12)
  }
  assert.deepEqual(keysBetween('a', 'b', 0, A), [])
})

test('no room is said, never guessed: equal keys, out of order, parted only by zeros; a mark that is not base36 is refused', () => {
  for (const [lo, hi] of [['a5', 'a5'], ['a6', 'a5'], ['a5', 'a500'], ['a5', 'a5'.slice(0, 1)]]) {
    assert.equal(keyBetween(lo, hi, A), undefined)
    assert.equal(keysBetween(lo, hi, 3, A), undefined)
  }
  for (const mark of ['', 'K3X', 'a-b']) assert.throws(() => keyBetween('a', 'b', mark), RangeError)
  assert.deepEqual(['a5', 'A5', '', 5, undefined].map(isOrderKey), [true, false, false, false, false])
})
