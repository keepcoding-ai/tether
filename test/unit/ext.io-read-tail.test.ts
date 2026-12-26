// `api.io.readTail` and `api.io.realpath`, the same cases on both implementations of the facade (ext-io.ts): through the
// executor (inline and on a worker) and straight through node:fs/promises.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { createExecutorIo, fsIo } from '../../src/daemon/ext-io.ts'
import { createExecutor } from '../../src/exec/executor.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-tail-'))
const real = join(dir, 'real')
const link = join(dir, 'link')
mkdirSync(real)
writeFileSync(join(real, 'inside.txt'), 'x')
symlinkSync(real, link, 'junction')

const inline = createExecutor({ mode: 'inline' })
const worker = createExecutor({ mode: 'worker' })
after(async () => {
  await inline.close()
  await worker.close()
  // The link goes first and by itself, so the recursive delete never walks through it.
  if (process.platform === 'win32') rmdirSync(link)
  else rmSync(link)
  rmSync(dir, { recursive: true, force: true })
})

let n = 0
const file = (content: string | Buffer): string => {
  const p = join(dir, `f-${n++}.log`)
  writeFileSync(p, content)
  return p
}
const MIB = 1024 * 1024

const impls = [['fs/promises', fsIo], ['executor inline', createExecutorIo(inline)], ['executor worker', createExecutorIo(worker)]] as const

for (const [name, io] of impls) {
  describe(`ext io readTail and realpath (${name})`, () => {
    test('a file under the limit comes whole', async () => {
      assert.deepEqual(await io.readTail(file('one\ntwo\n'), 100), { text: 'one\ntwo\n', size: 8, truncated: false })
    })

    test('a file of exactly the limit is not truncated', async () => {
      assert.deepEqual(await io.readTail(file('abcd'), 4), { text: 'abcd', size: 4, truncated: false })
    })

    test('a larger file answers its end', async () => {
      assert.deepEqual(await io.readTail(file('0123456789'), 4), { text: '6789', size: 10, truncated: true })
    })

    test('the ceiling of 1 MiB is accepted', async () => {
      const r = await io.readTail(file(Buffer.alloc(MIB + 5, 'a')), MIB)
      assert.equal(r.text.length, MIB)
      assert.equal(r.size, MIB + 5)
      assert.equal(r.truncated, true)
    })

    for (const char of ['é', '€', '😀']) {
      const bytes = Buffer.byteLength(char)
      test(`a cut inside a ${bytes}-byte character drops its loose bytes`, async () => {
        const p = file(`ab${char}cd`)
        for (let kept = 1; kept < bytes; kept++) {
          assert.deepEqual(await io.readTail(p, kept + 2), { text: 'cd', size: bytes + 4, truncated: true }, `${kept} byte(s) of it kept`)
        }
        assert.equal((await io.readTail(p, bytes + 2)).text, `${char}cd`)
      })
    }

    test('an empty file', async () => {
      assert.deepEqual(await io.readTail(file(''), 10), { text: '', size: 0, truncated: false })
    })

    test('a missing file rejects with ENOENT', async () => {
      await assert.rejects(io.readTail(join(dir, 'nope'), 10), { code: 'ENOENT' })
      await assert.rejects(io.realpath(join(dir, 'nope')), { code: 'ENOENT' })
    })

    test('a folder rejects with EISDIR', async () => {
      await assert.rejects(io.readTail(real, 10), { code: 'EISDIR' })
    })

    test('an invalid maxBytes rejects with EINVAL', async () => {
      const p = file('abc')
      for (const max of [0, -1, 1.5, NaN, Infinity, MIB + 1]) {
        await assert.rejects(io.readTail(p, max), { code: 'EINVAL' }, String(max))
      }
    })

    test('realpath resolves a junction', async () => {
      const expected = realpathSync.native(join(real, 'inside.txt'))
      assert.equal(await io.realpath(join(link, 'inside.txt')), expected)
      assert.equal(await io.realpath(link), realpathSync.native(real))
    })
  })
}
