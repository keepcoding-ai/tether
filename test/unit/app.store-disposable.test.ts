// A disposable registered with addSelfRemoving leaves its store when disposed first, and is disposed exactly once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DisposableStore, toDisposable, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { addSelfRemoving } from '../../app/shared/store-disposable.ts'

/** How many values the store still holds (its private set). */
function held(store: DisposableStore): number {
  return (store as unknown as { toDispose: Set<IDisposable> }).toDispose.size
}

function counted(): { d: IDisposable; calls: () => number } {
  let n = 0
  return { d: { dispose: () => { n++ } }, calls: () => n }
}

test('the same object is returned and kept in the store until disposed', () => {
  const store = new DisposableStore()
  const { d } = counted()
  assert.equal(addSelfRemoving(store, d), d)
  assert.equal(held(store), 1)
})

test('an early dispose takes it out of the store and disposes it once', () => {
  const store = new DisposableStore()
  const { d, calls } = counted()
  addSelfRemoving(store, d)
  d.dispose()
  assert.equal(calls(), 1)
  assert.equal(held(store), 0)
  store.dispose()
  assert.equal(calls(), 1)
})

test('disposing the store disposes what is left, each once', () => {
  const store = new DisposableStore()
  const a = counted(), b = counted(), c = counted()
  for (const x of [a, b, c]) addSelfRemoving(store, x.d)
  b.d.dispose()
  store.dispose()
  assert.deepEqual([a.calls(), b.calls(), c.calls()], [1, 1, 1])
  assert.equal(held(store), 0)
  a.d.dispose()
  assert.equal(a.calls(), 1)
})

test('dispose called twice disposes once', () => {
  const store = new DisposableStore()
  const { d, calls } = counted()
  addSelfRemoving(store, d)
  d.dispose()
  d.dispose()
  assert.equal(calls(), 1)
})

test('a disposable with dispose on its prototype keeps working, once', () => {
  const store = new DisposableStore()
  let n = 0
  const d = toDisposable(() => { n++ })
  assert.equal(addSelfRemoving(store, d), d)
  d.dispose()
  store.dispose()
  assert.equal(n, 1)
  assert.equal(held(store), 0)
})

test('a frozen disposable is added as is and goes with the store', () => {
  const store = new DisposableStore()
  let n = 0
  const d = Object.freeze({ dispose: () => { n++ } })
  assert.equal(addSelfRemoving(store, d), d)
  assert.equal(held(store), 1)
  store.dispose()
  assert.equal(n, 1)
})

test('an accessor dispose is added as is', () => {
  const store = new DisposableStore()
  let n = 0
  const d = { get dispose() { return () => { n++ } } }
  assert.equal(addSelfRemoving(store, d), d)
  store.dispose()
  assert.equal(n, 1)
})

test('the store disposed while an early dispose is in flight disposes nothing twice', () => {
  const store = new DisposableStore()
  const other = counted()
  let n = 0
  const d: IDisposable = { dispose: () => { n++; store.dispose() } }
  addSelfRemoving(store, d)
  addSelfRemoving(store, other.d)
  d.dispose()
  assert.equal(n, 1)
  assert.equal(other.calls(), 1)
  assert.equal(held(store), 0)
})

test('a disposable that disposes another of the same store while the store disposes', () => {
  const store = new DisposableStore()
  const inner = counted()
  let n = 0
  const outer: IDisposable = { dispose: () => { n++; inner.d.dispose() } }
  addSelfRemoving(store, outer)
  addSelfRemoving(store, inner.d)
  store.dispose()
  assert.equal(n, 1)
  assert.equal(inner.calls(), 1)
})
