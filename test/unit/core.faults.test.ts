// The fault registry: signature, fold, caps, storm guard and the files on disk.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { faultLine, faultSig, MAX_MESSAGE, MAX_STACK, MAX_TRACKED, OVERFLOW_SIG, STORM_LIMIT, STORM_WINDOW_MS, StormGuard, TOTAL_LIMIT } from '../../src/core/faults.ts'
import { createFaultStore } from '../../src/core/faults-store.ts'

const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), 'tether-faults-'))
const T0 = Date.parse('2026-01-01T00:00:00.000Z')
const input = (message: string) => ({ kind: 'uncaught', source: 'daemon', message, stack: `Error: ${message}\n    at run (D:\\app\\a.js:10:5)` }) as const

test('signature: stable across builds and variable parts, distinct across source and code', () => {
  const sig = faultSig('uncaught', 'daemon', 'slot 12 failed at D:\\x\\1', '    at run (D:\\one\\a.js:10:5)')
  assert.equal(faultSig('uncaught', 'daemon', 'slot 987 failed at D:\\y\\2', '    at run (/two/a.js:99:1)'), sig)
  assert.notEqual(faultSig('uncaught', 'main', 'slot 12 failed at D:\\x\\1', '    at run (D:\\one\\a.js:10:5)'), sig)
  assert.notEqual(faultSig('uncaught', 'daemon', 'slot 12 failed at D:\\x\\1', '    at stop (D:\\one\\a.js:10:5)'), sig)
})

test('caps: huge texts are cut, and a secret on the cut is not left in halves', () => {
  const line = faultLine({ kind: 'error', source: 's', message: 'm '.repeat(10_000), stack: 's '.repeat(50_000) }, T0)
  assert.equal(line.message.length, MAX_MESSAGE)
  assert.equal(line.stack.length, MAX_STACK)
  const cut = faultLine({ kind: 'error', source: 's', message: `password=${'a'.repeat(MAX_MESSAGE)} ${'b'.repeat(MAX_MESSAGE - 20)} ghp_FAKEfake0123456789` }, T0)
  assert.ok(!cut.message.includes('ghp_'), cut.message.slice(-60))
})

test('record and list: count, first and last seen; redacted on disk; env secrets too', async () => {
  const dir = join(await tmp(), 'faults')
  let t = T0
  const store = createFaultStore({ dir, now: () => t, env: { MY_API_KEY: 'envFAKEvalue99' }, secrets: () => ['givenFAKEvalue'], home: 'C:\\Users\\fulano' })
  const bad = { ...input('boom token=abcFAKE123 envFAKEvalue99 givenFAKEvalue in C:\\Users\\fulano\\p'), source: 'ext:x' }
  await store.record(bad)
  t += 5_000
  await store.record(bad)
  const raw = await readFile(join(dir, 'faults.jsonl'), 'utf8')
  assert.ok(!/abcFAKE123|envFAKEvalue99|givenFAKEvalue|fulano/.test(raw), raw)
  const [f, ...rest] = await store.list()
  assert.equal(rest.length, 0)
  assert.deepEqual([f!.count, f!.first, f!.last, f!.source, f!.kind], [2, new Date(T0).toISOString(), new Date(t).toISOString(), 'ext:x', 'uncaught'])
})

test('storm: a repeating error writes a bounded number of lines and keeps the count', async () => {
  const dir = await tmp()
  let t = T0
  const store = createFaultStore({ dir, now: () => t })
  for (let i = 0; i < 500; i++) { t = T0 + i; void store.record(input('loop')) }
  const lines = async (): Promise<number> => (await store.list(), (await readFile(join(dir, 'faults.jsonl'), 'utf8')).trim().split('\n').length)
  assert.equal(await lines(), STORM_LIMIT)
  await store.flush()
  assert.equal(await lines(), STORM_LIMIT + 1)
  const [f] = await store.list()
  assert.deepEqual([f!.count, f!.last], [500, new Date(T0 + 499).toISOString()])
})

test('storm guard: held occurrences ride the next line; unique errors are bounded in lines and memory', () => {
  const guard = new StormGuard()
  const one = faultLine(input('x'), T0)
  for (let i = 0; i < STORM_LIMIT + 3; i++) guard.admit(one, T0)
  assert.equal(guard.admit(one, T0 + STORM_WINDOW_MS)!.n, 4)
  const flood = new StormGuard()
  let written = 0
  for (let i = 0; i < 1_000; i++) if (flood.admit({ ...one, sig: `s${i}` }, T0)) written++
  assert.equal(written, TOTAL_LIMIT)
  const held = flood.drain()
  assert.ok(held.length <= MAX_TRACKED)
  assert.equal(held.reduce((sum, l) => sum + l.n, written), 1_000)
  assert.ok(held.some(l => l.sig === OVERFLOW_SIG))
})

test('rotation keeps one previous generation; corrupt lines are skipped; an unwritable folder never rejects', async () => {
  const dir = await tmp()
  let t = T0
  const store = createFaultStore({ dir, now: () => (t += STORM_WINDOW_MS), maxBytes: 1_000 })
  for (let i = 0; i < 40; i++) await store.record(input('again'))
  assert.deepEqual((await readdir(dir)).sort(), ['faults.1.jsonl', 'faults.jsonl'])
  for (const name of await readdir(dir)) assert.ok((await stat(join(dir, name))).size <= 1_000)
  await writeFile(join(dir, 'faults.jsonl'), '{half\nnull\n', { flag: 'a' })
  assert.ok((await store.list())[0]!.count > 1)

  const file = join(await tmp(), 'plain')
  await writeFile(file, '')
  const broken = createFaultStore({ dir: file })
  await broken.record(input('nowhere'))
  assert.deepEqual(await broken.list(), [])
})
