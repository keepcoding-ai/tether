// The capture in front of the fault registry: app/shared/fault-sink.ts, app/shared/fault-page.ts, src/core/faults-capture.ts.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureFault, describeThrown, goneFault, setFaultSink, watchProcessErrors, type FaultInput } from '../../app/shared/fault-sink.ts'
import { faultFromPage, pageFault, pageLimiter, watchPageErrors, PAGE_LIMIT, PAGE_WINDOW_MS, type PageFault } from '../../app/shared/fault-page.ts'
import { installFaultCapture, profileSecrets } from '../../src/core/faults-capture.ts'
import { createExternalErrors } from '../../app/shared/external-errors.ts'
import { activateExtensions } from '../../app/shared/ext-activation.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import type { ExtensionEntry } from '../../extensions/types.ts'
import { createGuard } from '../../src/daemon/guard.ts'

afterEach(() => setFaultSink(undefined))

const collect = (): FaultInput[] => {
  const got: FaultInput[] = []
  setFaultSink(f => { got.push(f) })
  return got
}

test('a failing or re-entrant sink never throws nor loops back', async () => {
  let calls = 0
  setFaultSink(() => { calls++; captureFault({ kind: 'error', source: 'main', message: 'again' }); throw new Error('disk') })
  captureFault({ kind: 'error', source: 'main', message: 'a' })
  assert.equal(calls, 1)
  setFaultSink(() => Promise.reject(new Error('disk')))
  captureFault({ kind: 'error', source: 'main', message: 'b' })
  await new Promise(r => setImmediate(r))
})

test('a thrown value that is not an Error is described without its values', () => {
  assert.equal(describeThrown(new TypeError('boom')).message, 'TypeError: boom')
  const m = describeThrown({ password: 'hunter2hunter2' }).message
  assert.match(m, /password/)
  assert.doesNotMatch(m, /hunter2/)
})

test('process errors are recorded and reach the listeners exactly as before', () => {
  const got = collect()
  const source = new EventEmitter()
  watchProcessErrors(source, 'main')
  assert.equal(source.emit('uncaughtException', new Error('x'), 'uncaughtException'), false, 'no listener: Node still sees it unhandled')
  const heard: unknown[] = []
  source.on('unhandledRejection', r => heard.push(r))
  assert.equal(source.emit('unhandledRejection', 'why'), true)
  source.emit('uncaughtException', 'why', 'unhandledRejection')
  source.emit('other', 1)
  assert.deepEqual(got.map(f => [f.kind, f.source]), [['uncaught', 'main'], ['rejection', 'main']])
  assert.deepEqual(heard, ['why'])
})

test('gone processes: an orderly exit is nothing', () => {
  assert.equal(goneFault('renderer', { reason: 'clean-exit', exitCode: 0 }), undefined)
  assert.equal(goneFault('renderer', { reason: 'crashed', exitCode: 5 })?.source, 'renderer')
  assert.match(goneFault('child', { reason: 'oom', exitCode: 1, type: 'GPU' })!.message, /GPU, oom/)
})

test('the window reports its errors and rejections; main attributes them', () => {
  const listeners = new Map<string, (e: unknown) => void>()
  const sent: PageFault[] = []
  watchPageErrors({ addEventListener: (t, l) => { listeners.set(t, l as (e: unknown) => void) } }, f => sent.push(f))
  listeners.get('error')!({ error: new Error('a'), message: 'Uncaught Error: a' })
  listeners.get('error')!({ error: null, message: 'ResizeObserver loop completed with undelivered notifications.' })
  listeners.get('unhandledrejection')!({ reason: 'b' })
  assert.deepEqual(sent.map(f => [f.kind, f.message]), [['uncaught', 'a'], ['rejection', 'b']])

  const places = [{ id: 'probe', at: 'tether-ext://probe/' }]
  assert.equal(faultFromPage(sent[0], ['probe'], places)?.source, 'renderer')
  assert.equal(faultFromPage(pageFault('load', new Error('c'), 'probe'), ['probe'], places)?.source, 'ext:probe')
  assert.equal(faultFromPage(pageFault('load', 'c', 'forged'), ['probe'], places)?.source, 'renderer')
  assert.equal(faultFromPage({ kind: 'uncaught', message: 'd', stack: 'E\n    at f (tether-ext://probe/x.js:1:1)' }, ['probe'], places)?.source, 'ext:probe')
  assert.equal(faultFromPage({ kind: 'gone', message: 'no' }, [], []), undefined)
  assert.equal(faultFromPage(null, [], []), undefined)
})

test('the page limiter drops what passes the limit until the window turns', () => {
  let t = 1
  const allow = pageLimiter(() => t)
  for (let i = 0; i < PAGE_LIMIT; i++) assert.equal(allow(), true)
  assert.equal(allow(), false)
  t += PAGE_WINDOW_MS
  assert.equal(allow(), true)
})

test('the registry records what is captured, redacted, and settle writes it before an exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faults-capture-'))
  const store = (await import('../../src/core/faults-store.ts')).createFaultStore({ dir, env: {}, secrets: () => profileSecrets([{ env: { K: 'profile-value-123' } }, {}]) })
  const capture = installFaultCapture({ dir }, store)
  captureFault({ kind: 'uncaught', source: 'daemon', message: 'bad profile-value-123' })
  await capture.settle()
  const [fault] = await store.list()
  assert.equal(fault?.source, 'daemon')
  assert.doesNotMatch(fault!.message, /profile-value/)
})

test('settle gives up on a stuck disk', async () => {
  const never = new Promise<void>(() => {})
  const capture = installFaultCapture({ dir: '' }, { record: () => never, flush: () => never, list: async () => [], lines: async () => [] })
  const keep = setTimeout(() => {}, 5_000)
  await capture.settle(20)
  clearTimeout(keep)
})

test('extension errors are told with their id: loose ones past the fault too, and a failed activation', () => {
  const seen: string[] = []
  const errors = createExternalErrors({ places: [{ id: 'probe', at: 'file:///p/' }], log: () => {}, onError: id => { seen.push(id); throw new Error('ignored') } })
  const err = Object.assign(new Error('x'), { stack: 'Error: x\n    at f (file:///p/a.js:1:1)' })
  for (let i = 0; i < 8; i++) assert.equal(errors.take(err, 'uncaught exception'), true)
  assert.equal(seen.length, 8)

  const failed: string[] = []
  const entry = { manifest: { id: 'bad' }, activate: () => { throw new Error('nope') } } as unknown as ExtensionEntry<object>
  const result = activateExtensions([entry], () => ({}), new DisposableStore(), new Map([['bad', { state: 'on' }]]) as never, undefined, id => { failed.push(id) })
  assert.deepEqual(failed, ['bad'])
  assert.equal(result.failed.length, 1)
})

test('tetherd guard files its own errors, not an extension one, and survives a failing record', () => {
  const filed: string[] = []
  const external = createExternalErrors({ places: [{ id: 'probe', at: 'file:///p/' }], log: () => {} })
  const guard = createGuard({ log: () => {}, healthy: () => true, external, record: kind => { filed.push(kind); throw new Error('disk') } })
  assert.equal(guard.uncaught(new Error('a')), false)
  guard.unhandled('b')
  guard.uncaught(Object.assign(new Error('x'), { stack: 'Error: x\n    at f (file:///p/a.js:1:1)' }))
  assert.deepEqual(filed, ['uncaught', 'rejection'])
})
