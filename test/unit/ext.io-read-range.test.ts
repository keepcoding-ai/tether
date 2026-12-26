// `api.io.readRange`, the same cases on both implementations of the facade (ext-io.ts): through the executor (inline and
// on a worker) and straight through node:fs/promises.
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { createExecutorIo, fsIo } from '../../src/daemon/ext-io.ts'
import { createExecutor } from '../../src/exec/executor.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-range-'))
const inline = createExecutor({ mode: 'inline' })
const worker = createExecutor({ mode: 'worker' })
after(async () => {
  await inline.close()
  await worker.close()
  rmSync(dir, { recursive: true, force: true })
})

let n = 0
const file = (content: string | Buffer): string => {
  const p = join(dir, `f-${n++}.log`)
  writeFileSync(p, content)
  return p
}
const bytes = (...b: number[]): Buffer => Buffer.from(b)
const MIB = 1024 * 1024

/** Reads from `from` until a read makes no progress; answers the pieces joined and where it stopped. */
async function drain(io: DaemonIo, path: string, maxBytes: number, from = 0): Promise<{ text: string; next: number }> {
  let text = ''
  let next = from
  for (;;) {
    const r = await io.readRange(path, next, maxBytes)
    assert.ok(r.next - next <= maxBytes, 'never advances past the limit')
    text += r.text
    if (r.next === next) return { text, next }
    next = r.next
  }
}

const impls = [['fs/promises', fsIo], ['executor inline', createExecutorIo(inline)], ['executor worker', createExecutorIo(worker)]] as const

for (const [name, io] of impls) {
  describe(`ext io readRange (${name})`, () => {
    test('a range from the middle, under and over what is left', async () => {
      const p = file('0123456789')
      assert.deepEqual(await io.readRange(p, 2, 4), { text: '2345', next: 6, size: 10 })
      assert.deepEqual(await io.readRange(p, 6, 100), { text: '6789', next: 10, size: 10 })
    })

    test('pieces add up to the whole file, with characters of 2, 3 and 4 bytes', async () => {
      const content = '\uFEFFaé€😀\nxy😀😀€éé z€\n'.repeat(3)
      const p = file(content)
      for (const max of [4, 5, 6, 7, 8, 11, 64, MIB]) {
        assert.deepEqual(await drain(io, p, max), { text: content, next: Buffer.byteLength(content) }, `pieces of ${max}`)
      }
    })

    test('a character cut by the limit waits for the next read', async () => {
      const p = file('ab😀cd')
      assert.deepEqual(await io.readRange(p, 0, 5), { text: 'ab', next: 2, size: 8 })
      assert.deepEqual(await io.readRange(p, 2, 4), { text: '😀', next: 6, size: 8 })
    })

    test('a file that grows between two reads', async () => {
      const p = file('one\n')
      assert.deepEqual(await io.readRange(p, 0, 100), { text: 'one\n', next: 4, size: 4 })
      appendFileSync(p, 'two\n')
      assert.deepEqual(await io.readRange(p, 4, 100), { text: 'two\n', next: 8, size: 8 })
    })

    for (const char of ['é', '€', '😀']) {
      const whole = Buffer.from(char)
      test(`an unfinished ${whole.length}-byte character at the end of the file is delivered once complete`, async () => {
        for (let written = 1; written < whole.length; written++) {
          const p = file(Buffer.concat([Buffer.from('ab'), whole.subarray(0, written)]))
          assert.deepEqual(await io.readRange(p, 0, 100), { text: 'ab', next: 2, size: 2 + written }, `${written} byte(s)`)
          assert.deepEqual(await io.readRange(p, 2, 100), { text: '', next: 2, size: 2 + written }, `${written} byte(s), again`)
          appendFileSync(p, whole.subarray(written))
          assert.deepEqual(await io.readRange(p, 2, 100), { text: char, next: 2 + whole.length, size: 2 + whole.length })
        }
      })
    }

    // Each of these can never become a character, whatever is written after it.
    const invalid: Array<[string, Buffer]> = [
      ['a byte never used', bytes(0xff)],
      ['a lone continuation', bytes(0x80)],
      ['an overlong lead', bytes(0xc0)],
      ['a lead past the last code point', bytes(0xf5)],
      ['an overlong 3-byte prefix', bytes(0xe0, 0x80)],
      ['a surrogate prefix', bytes(0xed, 0xa0)],
      ['an overlong 4-byte prefix', bytes(0xf0, 0x80, 0x80)],
      ['a 4-byte prefix past the last code point', bytes(0xf4, 0x90)],
    ]

    test('an invalid byte in the middle becomes U+FFFD and the read goes on', async () => {
      for (const [what, bad] of [...invalid, ['a character broken off', bytes(0xe2, 0x82)] as const]) {
        const content = Buffer.concat([Buffer.from('ab'), bad, Buffer.from('cd')])
        const p = file(content)
        const expected = { text: content.toString('utf8'), next: content.length }
        assert.ok(expected.text.includes('\uFFFD'), what)
        assert.deepEqual(await io.readRange(p, 0, 100), { ...expected, size: content.length }, what)
        for (const max of [4, 5]) assert.deepEqual(await drain(io, p, max), expected, `${what}, pieces of ${max}`)
      }
    })

    test('an invalid byte at the end is consumed, not held', async () => {
      for (const [what, bad] of invalid) {
        const content = Buffer.concat([Buffer.from('ab'), bad])
        const r = await io.readRange(file(content), 0, 100)
        assert.deepEqual(r, { text: content.toString('utf8'), next: content.length, size: content.length }, what)
      }
    })

    test('a position inside a character advances', async () => {
      assert.deepEqual(await io.readRange(file('€a'), 1, 100), { text: '\uFFFD\uFFFDa', next: 4, size: 4 })
    })

    test('from at the size and beyond it answers nothing and stays', async () => {
      const p = file('abc')
      for (const from of [3, 4, 1000, Number.MAX_SAFE_INTEGER]) {
        assert.deepEqual(await io.readRange(p, from, 10), { text: '', next: from, size: 3 }, String(from))
      }
    })

    test('an empty file', async () => {
      assert.deepEqual(await io.readRange(file(''), 0, 10), { text: '', next: 0, size: 0 })
    })

    test('the ceiling of 1 MiB is accepted and never exceeded', async () => {
      const r = await io.readRange(file(Buffer.alloc(MIB + 5, 'a')), 0, MIB)
      assert.equal(r.text.length, MIB)
      assert.equal(r.next, MIB)
      assert.equal(r.size, MIB + 5)
    })

    test('a missing file rejects with ENOENT', async () => {
      await assert.rejects(io.readRange(join(dir, 'nope'), 0, 10), { code: 'ENOENT' })
    })

    test('a folder rejects with EISDIR', async () => {
      await assert.rejects(io.readRange(dir, 0, 10), { code: 'EISDIR' })
    })

    test('invalid arguments reject with EINVAL', async () => {
      const p = file('abc')
      for (const max of [0, -1, 1, 3, 4.5, NaN, Infinity, MIB + 1]) {
        await assert.rejects(io.readRange(p, 0, max), { code: 'EINVAL' }, `maxBytes ${max}`)
      }
      for (const from of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        await assert.rejects(io.readRange(p, from, 10), { code: 'EINVAL' }, `from ${from}`)
      }
    })
  })
}
