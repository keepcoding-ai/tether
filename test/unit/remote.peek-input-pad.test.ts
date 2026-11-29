// The size the relay sees of the keys (RR6, temper O-4; src/remote/peek.ts peekInputBody): a `peek.terminal.input` whose
// keys fit lands on the record's step of 128 whatever they are (one key, Enter, an escape, multibyte, a password sent at
// once); past it, the record's own steps. The house checks `pad` for its type and ceiling and drops it, so neither the
// pipe, the audit nor the byte bucket ever count it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { encodeReq, paddedSize } from '../../src/remote/content.ts'
import { PEEK_INPUT_FLOOR_BYTES, PEEK_INPUT_MAX_BYTES, PEEK_INPUT_PAD_MAX, PEEK_SEQ_MAX, peekInputArgs, peekInputBody } from '../../src/remote/peek.ts'
import { OP_CODES, type Bytes } from '../../src/remote/index.ts'

const OP = OP_CODES['peek.terminal.input']
/** The plaintext the record seals for a body, as a device sends it: 5 bytes of the record's header, then the REQ with its actId. */
const plaintextOf = (body: Record<string, unknown>): number =>
  5 + encodeReq({ reqId: 0xffff_ffff, op: OP, actId: new Uint8Array(16) as Bytes, body: new TextEncoder().encode(JSON.stringify(body)) as Bytes }).length
const sealedStep = (body: Record<string, unknown>): number => paddedSize(plaintextOf(body))

/** Every message of keys from 1 unit of `unit` up to the longest whose body still fits the floor, for these numbers. */
function upToFloor(stream: number, seq: number, unit: string): string[] {
  const out: string[] = []
  for (let n = 1; ; n++) {
    const data = unit.repeat(n)
    if (plaintextOf({ stream, seq, data }) > PEEK_INPUT_FLOOR_BYTES) return out
    out.push(data)
  }
}

describe('the keys reach the relay as one step', () => {
  for (const [name, unit] of [['ASCII', 'a'], ['Enter', '\r'], ['ESC', '\x1b'], ['an arrow', '\x1b[A'], ['é', 'é'], ['an emoji', '😀'], ['a tab and a key', '\tk']] as const) {
    test(`${name}: from one unit to the longest that fits, the step is ${PEEK_INPUT_FLOOR_BYTES}`, () => {
      for (const [stream, seq] of [[1, 1], [7, 42], [65_535, 123_456], [0xffff_ffff, PEEK_SEQ_MAX]] as const) {
        const all = upToFloor(stream, seq, unit)
        assert.ok(all.length >= 1, 'at least one unit fits')
        for (const data of all) {
          const body = peekInputBody(stream, seq, data)
          assert.equal(sealedStep(body), PEEK_INPUT_FLOOR_BYTES, JSON.stringify(body))
          if (body.pad !== undefined) assert.equal(plaintextOf(body), PEEK_INPUT_FLOOR_BYTES, 'padded exactly to the floor')
          assert.equal(typeof peekInputArgs(body), 'object', 'the house takes what the device makes')
        }
      }
    })
  }

  test('one key from 1 to 200 bytes: up to the floor it is the floor; past it the record steps hold, and the body is the keys', () => {
    for (let n = 1; n <= 200; n++) {
      const data = 'x'.repeat(n)
      const body = peekInputBody(3, 9, data)
      const bare = plaintextOf({ stream: 3, seq: 9, data })
      assert.equal(sealedStep(body), bare <= PEEK_INPUT_FLOOR_BYTES ? PEEK_INPUT_FLOOR_BYTES : paddedSize(bare), `n=${n}`)
      if (bare > PEEK_INPUT_FLOOR_BYTES - 9) assert.equal(body.pad, undefined, 'a body at or past the floor goes bare')
    }
    const big = peekInputBody(1, 1, 'x'.repeat(PEEK_INPUT_MAX_BYTES))
    assert.equal(big.pad, undefined)
  })

  test('the pad is short and of one ASCII character, within the house ceiling', () => {
    const smallest = peekInputBody(1, 1, 'a')
    assert.match(smallest.pad ?? '', /^\.+$/)
    assert.ok((smallest.pad ?? '').length <= PEEK_INPUT_PAD_MAX)
  })
})

describe('the house checks `pad` and drops it', () => {
  test('with or without `pad` the same keys; `bytes` counts the keys alone', () => {
    const keys = 'hunter2\r'
    const want = { stream: 1, seq: 1, data: keys, bytes: 8 }
    assert.deepEqual(peekInputArgs({ stream: 1, seq: 1, data: keys }), want, 'a device of before (no pad) still types')
    assert.deepEqual(peekInputArgs(peekInputBody(1, 1, keys)), want, 'the pad is not returned nor counted')
    assert.deepEqual(peekInputArgs({ stream: 1, seq: 1, data: keys, pad: '' }), want)
    assert.deepEqual(peekInputArgs({ stream: 1, seq: 1, data: keys, pad: '.'.repeat(PEEK_INPUT_PAD_MAX) }), want)
  })

  test('a pad over its ceiling or of another type is refused', () => {
    for (const pad of ['.'.repeat(PEEK_INPUT_PAD_MAX + 1), 'x'.repeat(4096), 7, null, ['.'], { p: '.' }, true])
      assert.equal(peekInputArgs({ stream: 1, seq: 1, data: 'k', pad }), 'bad-request', JSON.stringify(pad))
  })

  test('the ceiling of the keys is the keys alone: the pad neither spends it nor stretches it', () => {
    const full = 'x'.repeat(PEEK_INPUT_MAX_BYTES)
    assert.deepEqual(peekInputArgs({ stream: 1, seq: 1, data: full, pad: '.'.repeat(PEEK_INPUT_PAD_MAX) }), { stream: 1, seq: 1, data: full, bytes: PEEK_INPUT_MAX_BYTES })
    assert.equal(peekInputArgs({ stream: 1, seq: 1, data: `${full}x`, pad: '' }), 'too-long')
  })
})
