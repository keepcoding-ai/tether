import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeAtomicSync, type AtomicFs } from '../../src/exec/atomic-write.ts'

function fake(renameErrors: string[]) {
  const calls = { rename: 0, rm: [] as string[], sleep: 0, files: new Set<string>() }
  const errs = [...renameErrors]
  const fs: AtomicFs = {
    write: (p) => { calls.files.add(p) },
    rename: (from) => {
      calls.rename++
      const code = errs.shift()
      if (code) throw Object.assign(new Error(code), { code })
      calls.files.delete(from)
    },
    rm: (p) => { calls.rm.push(p); calls.files.delete(p) },
    sleep: () => { calls.sleep++ },
  }
  return { fs, calls }
}

test('rename busy N times then succeeds', () => {
  const { fs, calls } = fake(['EBUSY', 'EPERM', 'EACCES'])
  writeAtomicSync('a.tmp', 'a', 'x', undefined, fs)
  assert.equal(calls.rename, 4)
  assert.equal(calls.sleep, 3)
  assert.equal(calls.files.size, 0)
})

test('always EPERM rethrows the last error and removes the temp', () => {
  const { fs, calls } = fake(Array(20).fill('EPERM'))
  assert.throws(() => writeAtomicSync('a.tmp', 'a', 'x', undefined, fs), { code: 'EPERM' })
  assert.equal(calls.rename, 6)
  assert.deepEqual(calls.rm, ['a.tmp'])
  assert.equal(calls.files.size, 0)
})

test('ENOENT is not retried', () => {
  const { fs, calls } = fake(['ENOENT'])
  assert.throws(() => writeAtomicSync('a.tmp', 'a', 'x', undefined, fs), { code: 'ENOENT' })
  assert.equal(calls.rename, 1)
  assert.equal(calls.sleep, 0)
  assert.equal(calls.files.size, 0)
})
