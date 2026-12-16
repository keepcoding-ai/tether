// The loose errors of the extensions from outside (app/shared/external-errors.ts) and the causes kept on disk
// (app/shared/external-faults.ts): whose an error is, when it becomes a fault, and how long a cause lasts.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createExternalErrors, EXTERNAL_ERROR_LIMIT, EXTERNAL_ERROR_WINDOW_MS, ownerOf } from '../../app/shared/external-errors.ts'
import { faultsText, NO_FAULTS, parseFaults, withFault, withoutFaults, type ExtensionFault } from '../../app/shared/external-faults.ts'

const PLACES = [{ id: 'a', at: 'file:///C:/h/extensions/a/1/' }, { id: 'b', at: 'tether-ext://b/' }]
const errorAt = (...frames: string[]): Error => Object.assign(new Error('boom'), { stack: ['Error: boom', ...frames.map(f => `    at f (${f}:1:2)`)].join('\n') })
const ofA = (): Error => errorAt('node:timers', 'file:///C:/h/extensions/a/1/daemon.js')

describe('whose an error is', () => {
  test('the extension nearest to the throw; the product\'s and one with no stack are nobody\'s', () => {
    assert.equal(ownerOf(ofA(), PLACES), 'a')
    assert.equal(ownerOf(errorAt('file:///C:/app/x.ts', 'tether-ext://b/9/renderer.js', 'file:///C:/h/extensions/a/1/x.js'), PLACES), 'b')
    assert.equal(ownerOf(errorAt('file:///C:/app/x.ts'), PLACES), undefined)
    for (const v of ['texto', undefined, null, {}, { stack: 7 }]) assert.equal(ownerOf(v, PLACES), undefined)
  })

  test('a message that names a path is not a frame', () => {
    const e = errorAt('file:///C:/app/x.ts')
    e.stack = e.stack!.replace('boom', 'ENOENT file:///C:/h/extensions/a/1/x.json')
    assert.equal(ownerOf(e, PLACES), undefined)
  })
})

describe('the loose errors', () => {
  const setup = () => {
    const lines: string[] = []
    const faults: string[][] = []
    let t = 1_000_000
    return { lines, faults, tick: (ms: number) => { t += ms }, errors: createExternalErrors({ places: PLACES, log: m => { lines.push(m) }, onFault: (id, error) => { faults.push([id, error]) }, now: () => t }) }
  }

  test('one that is nobody\'s is not taken nor told', () => {
    const { errors, lines } = setup()
    assert.equal(errors.take(new Error('ours'), 'x'), false)
    assert.deepEqual(lines, [])
  })

  test('each is told with its name; past the limit it is a fault, once, and then the log grows only by powers of ten', () => {
    const { errors, lines, faults } = setup()
    for (let i = 0; i < EXTERNAL_ERROR_LIMIT; i++) assert.equal(errors.take(ofA(), 'uncaught exception'), true)
    assert.deepEqual(faults, [])
    assert.match(lines[0]!, /^extension a: uncaught exception: Error: boom\n/)
    errors.take(ofA(), 'uncaught exception')
    assert.deepEqual(faults, [['a', `deu ${EXTERNAL_ERROR_LIMIT + 1} erros seguidos; o último: boom`]])
    const before = lines.length
    for (let i = 0; i < 5_000; i++) assert.equal(errors.take(ofA(), 'x'), true)
    assert.equal(faults.length, 1)
    assert.deepEqual(lines.slice(before), ['10', '100', '1000'].map(n => `extension a: ${n} more errors`))
  })

  test('errors far apart are no fault, and those of one do not count for another', () => {
    const { errors, faults, tick } = setup()
    for (let i = 0; i < 20; i++) { errors.take(ofA(), 'x'); tick(EXTERNAL_ERROR_WINDOW_MS / EXTERNAL_ERROR_LIMIT + 1) }
    for (let i = 0; i < EXTERNAL_ERROR_LIMIT; i++) errors.take(errorAt('tether-ext://b/9/renderer.js'), 'x')
    assert.deepEqual(faults, [])
  })
})

describe('the causes on disk', () => {
  const fault = (change: Partial<ExtensionFault> = {}): ExtensionFault => ({ digest: 'd1', process: 'main', error: 'caiu', at: '2026-01-02T00:00:00.000Z', ...change })

  test('what is written is what is read; what is not a cause is left out, never thrown', () => {
    const f = withFault(NO_FAULTS, 'a', fault())
    assert.deepEqual(parseFaults(faultsText(f)), f)
    for (const text of ['', '{', '[]', '{"v":2}', '{"v":1}', '{"v":1,"faults":[],"retried":3}']) assert.deepEqual(parseFaults(text), NO_FAULTS, text)
    assert.deepEqual(parseFaults(JSON.stringify({ v: 1, faults: { a: fault(), b: { ...fault(), process: 'x' }, c: 1 }, retried: { a: 'x', b: 2 } })), { faults: { a: fault() }, retried: { a: 'x' } })
  })

  test('the first cause of a build stays; another build\'s takes its place; a long text is cut', () => {
    const f = withFault(NO_FAULTS, 'a', fault())
    assert.equal(withFault(f, 'a', fault({ error: 'outra' })), f)
    assert.equal(withFault(f, 'a', fault({ digest: 'd2', error: 'x'.repeat(9_999) })).faults.a!.error.length, 600)
  })

  test('turning it on takes the cause away, and what happened before that does not come back', () => {
    const f = withFault(NO_FAULTS, 'a', fault())
    const on = withoutFaults(f, ['a', 'b'], '2026-01-03T00:00:00.000Z')
    assert.deepEqual(on, { faults: {}, retried: { a: '2026-01-03T00:00:00.000Z' } })
    assert.equal(withFault(on, 'a', fault()), on, 'an older run still tells it')
    assert.ok(withFault(on, 'a', fault({ at: '2026-01-03T00:00:01.000Z' })).faults.a)
    assert.equal(withoutFaults(on, ['a'], 'z'), on, 'nothing to take')
  })
})
