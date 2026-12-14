import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeAtomicSync, type AtomicFs } from '../../src/exec/atomic-write.ts'
import { removeBusy, retryBusy, writeAtomic, type AsyncAtomicFs } from '../../src/exec/atomic-write-async.ts'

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

function fakeAsync(renameErrors: string[]) {
  const calls = { rename: 0, rm: [] as string[], sleeps: [] as number[], files: new Set<string>() }
  const errs = [...renameErrors]
  const fs: AsyncAtomicFs = {
    write: async (p) => { calls.files.add(p) },
    rename: async (from) => {
      calls.rename++
      const code = errs.shift()
      if (code) throw Object.assign(new Error(code), { code })
      calls.files.delete(from)
    },
    rm: async (p) => { calls.rm.push(p); calls.files.delete(p) },
    sleep: async (ms) => { calls.sleeps.push(ms) },
  }
  return { fs, calls }
}

test('async: busy N times then succeeds, with the same pauses as the sync one', async () => {
  const { fs, calls } = fakeAsync(['EBUSY', 'EPERM', 'EACCES'])
  await writeAtomic('a.tmp', 'a', 'x', fs)
  assert.equal(calls.rename, 4)
  assert.deepEqual(calls.sleeps, [20, 40, 80])
  assert.equal(calls.files.size, 0)
})

test('async: always EPERM rethrows the last error and removes the temp', async () => {
  const { fs, calls } = fakeAsync(Array(20).fill('EPERM'))
  await assert.rejects(writeAtomic('a.tmp', 'a', 'x', fs), { code: 'EPERM' })
  assert.equal(calls.rename, 6)
  assert.deepEqual(calls.rm, ['a.tmp'])
  assert.equal(calls.files.size, 0)
})

test('async: ENOENT is not retried', async () => {
  const { fs, calls } = fakeAsync(['ENOENT'])
  await assert.rejects(writeAtomic('a.tmp', 'a', 'x', fs), { code: 'ENOENT' })
  assert.equal(calls.rename, 1)
  assert.equal(calls.sleeps.length, 0)
})

test('async: removeBusy and retryBusy retry only the busy codes', async () => {
  let n = 0
  await retryBusy(async () => { if (n++ < 2) throw Object.assign(new Error('x'), { code: 'EBUSY' }) }, async () => {})
  assert.equal(n, 3)
  const { fs, calls } = fakeAsync([])
  await removeBusy('f', fs)
  assert.deepEqual(calls.rm, ['f'])
  await assert.rejects(retryBusy(async () => { throw new Error('plain') }, async () => {}), { message: 'plain' })
})
