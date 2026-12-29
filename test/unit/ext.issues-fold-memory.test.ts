// What the person folded in each issue, in the window's storage: it comes back the same, one key per issue, and a storage that is
// missing, full or broken never throws.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createFoldMemory, foldMemoryKey, localFolds } from '../../extensions/issues/renderer/fold-memory.ts'

function storage(): { kept: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } {
  const kept = new Map<string, string>()
  return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) } }
}
const ONE = { folds: { 's:deliv': true, 'i:q1': false }, plan: { p1: true, 'p2+': true } }

test('what is kept of an issue comes back the same in another window, and each issue has its own key', () => {
  const s = storage()
  createFoldMemory(() => s).write('i1', ONE)
  const again = createFoldMemory(() => s)
  assert.deepEqual(again.read('i1'), ONE)
  assert.equal(again.read('i2'), undefined, 'nothing kept: the caller has its own start')
  assert.deepEqual([...s.kept.keys()], [foldMemoryKey('i1')])
  again.write('i1', { folds: {}, plan: {} })
  assert.deepEqual(again.read('i1'), { folds: {}, plan: {} }, 'everything back to the defaults is a choice too')
  for (let i = 0; i < 500; i++) again.write(`n${i}`, ONE)
  assert.deepEqual([again.read('n0'), again.read('n499')], [ONE, ONE], 'no issue is forgotten for another')
})

test('no storage, one that throws and a text that is not folds: never throws, and the choice lasts in memory', () => {
  const broken = { getItem: (): string => { throw new Error('no') }, setItem: (): void => { throw new Error('full') } }
  for (const s of [() => undefined, () => broken, () => { throw new Error('denied') }]) {
    const m = createFoldMemory(s as never)
    assert.equal(m.read('i1'), undefined)
    m.write('i1', ONE)
    assert.deepEqual(m.read('i1'), ONE)
  }
  const s = storage()
  for (const raw of ['{', '7', 'null', '[]']) { s.kept.set(foldMemoryKey('i1'), raw); assert.equal(createFoldMemory(() => s).read('i1'), undefined, raw) }
  s.kept.set(foldMemoryKey('i1'), '{"folds":{"s:plan":true,"x":3},"plan":"y"}')
  assert.deepEqual(createFoldMemory(() => s).read('i1'), { folds: { 's:plan': true }, plan: {} }, 'only what is a fold')
})

test('folds nobody keeps', () => {
  const f = localFolds()
  f.set({ 'i:a': true, 'i:b': false })
  assert.deepEqual([f.of('i:a'), f.of('i:b'), f.of('i:c')], [true, false, undefined])
})
