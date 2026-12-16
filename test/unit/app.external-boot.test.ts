// Electron main's care of the extensions from outside (app/main/external-boot.ts), over a real home and the real file operations:
// faults turn them off with the cause kept, marks of a start that never ended, the window's start, and main's loose errors.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ExternalBoot } from '../../app/main/external-boot.ts'
import { EXTERNAL_ERROR_LIMIT } from '../../app/shared/external-errors.ts'
import { NO_EXTERNAL } from '../../app/shared/external-ext.ts'
import { EXTENSIONS_DIR } from '../../app/shared/installed-extensions.ts'
import type { InstalledExtension } from '../../src/core/installed-extensions.ts'
import { Executor } from '../../src/exec/executor.ts'
import type { Host } from '../../extensions/types.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-external-boot-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let homes = 0
const newHome = (): string => { const h = join(base, `h${homes++}`); mkdirSync(join(h, EXTENSIONS_DIR), { recursive: true }); return h }
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ok(); i++) await sleep(10); assert.ok(ok(), 'in time') }

const ext = (id: string, more: Partial<InstalledExtension> & { hosts?: Host[]; requires?: string[] } = {}): InstalledExtension => {
  const { hosts = ['renderer', 'main'], requires, ...rest } = more
  return { manifest: { id, version: '1', displayName: id, hosts, ...(requires ? { requires } : {}) }, dir: join(base, 'code', id), digest: `d-${id}`, files: {}, ...rest }
}

/** Main over `home`, with the extensions of `on` on. */
function main(home: string, on: string[], opts: { windowMs?: number; aliveMs?: number } = {}) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const lines: string[] = []
  const acts: string[] = []
  const enabled = new Set(on)
  const boot = new ExternalBoot({
    home, exec, log: m => { lines.push(m) }, isOn: id => enabled.has(id), settled: async () => { acts.push('settled') },
    turnOff: id => { enabled.delete(id); acts.push(`off ${id}`) }, discard: id => { acts.push(`discard ${id}`) }, reloadWindow: stuck => { acts.push(stuck ? 'kill and reload' : 'reload') },
    ipc: { handle: (ch, fn) => { handlers.set(ch, fn as never) }, on: (ch, fn) => { handlers.set(ch, fn as never) } }, ...opts,
  })
  const file = (name: string): string => join(home, EXTENSIONS_DIR, name)
  return {
    boot, lines, acts, enabled, file,
    ipc: (ch: string, ...a: unknown[]) => handlers.get(`extensions:${ch}`)!({}, ...a),
    read: (name: string): { faults: Record<string, { error: string; process: string }> } & { ids: string[]; phase: string } => JSON.parse(readFileSync(file(name), 'utf8')) as never,
    leave: (process: string, phase: string, ids: string[]) => { writeFileSync(file(`boot-${process}.json`), JSON.stringify({ pid: 4, startedAt: 1, at: 1, phase, ids })) },
  }
}

describe('with nothing to run', () => {
  test('none installed, all off or all blocked: nothing is written and nothing is watched', async () => {
    const home = newHome()
    const m = main(home, ['b'], { windowMs: 20 })
    await m.boot.begin({ extensions: [ext('a'), ext('b', { blocked: 'mudou' })], failed: [{ id: 'note', error: 'é nosso', displayName: 'Nota' }] })
    m.boot.activated([{ id: 'b', error: 'mudou' }])
    m.boot.windowAsked()
    const source = new EventEmitter()
    const { emit } = source
    m.boot.guardProcess(source)
    await sleep(60)
    assert.equal(source.emit, emit, 'the process is left as it was')
    assert.deepEqual([m.acts, existsSync(m.file('faults.json')), existsSync(m.file('boot-main.json')), existsSync(m.file('boot-window.json'))], [[], false, false, false])
    assert.deepEqual(m.boot.report(), { ids: ['a', 'b'], blocked: [{ id: 'b', error: 'mudou' }], faults: [], apart: [{ id: 'note', error: 'é nosso', displayName: 'Nota' }] })
    assert.equal(main(home, []).boot.report(), undefined)
  })

  test('opened without them: a mark left stays for the next start, and the choices stay', async () => {
    const m = main(newHome(), ['a'])
    m.leave('main', 'import', ['a'])
    await m.boot.begin({ extensions: [ext('a', { blocked: NO_EXTERNAL })], failed: [] })
    assert.deepEqual(m.acts, [])
    assert.ok(existsSync(m.file('boot-main.json')))
  })
})

describe('main\'s own start', () => {
  test('a failure of its own turns it off and the cause stays after a restart; one that failed for another is left', async () => {
    const home = newHome()
    const m = main(home, ['a', 'needs-a'])
    const installed = { extensions: [ext('a'), ext('needs-a', { requires: ['a'] })], failed: [] }
    await m.boot.begin(installed)
    m.boot.activated([{ id: 'a', error: 'main.js não carregou: x' }, { id: 'needs-a', error: 'requer a' }, { id: 'ours', error: 'y' }])
    assert.deepEqual(m.acts, ['off a'])
    await until(() => existsSync(m.file('faults.json')))
    const next = main(home, ['needs-a'])
    await next.boot.begin(installed)
    assert.deepEqual(next.boot.report()!.faults, [{ id: 'a', error: 'main.js não carregou: x' }])
    // Turned on again by the person: the cause goes, from the disk too.
    next.boot.turnedOn(['a'])
    assert.deepEqual(next.boot.report()!.faults, [])
    await until(() => next.read('faults.json').faults.a === undefined)
  })

  test('the cause of another build says nothing of this one; on by hand in settings.json, the cause goes', async () => {
    const home = newHome()
    const m = main(home, ['a', 'b'])
    await m.boot.begin({ extensions: [ext('a'), ext('b')], failed: [] })
    m.boot.activated([{ id: 'a', error: 'x' }, { id: 'b', error: 'y' }])
    await until(() => existsSync(m.file('faults.json')) && m.read('faults.json').faults.b !== undefined)
    const next = main(home, ['b'])
    await next.boot.begin({ extensions: [ext('a', { digest: 'novo' }), ext('b')], failed: [] })
    assert.deepEqual(next.boot.report()!.faults, [])
  })

  test('the mark is on disk when a step resolves, and goes once main lived; an orderly exit takes it too', async () => {
    const m = main(newHome(), ['a'], { aliveMs: 30 })
    await m.boot.begin({ extensions: [ext('a')], failed: [] })
    await m.boot.step('import', ['a'])
    assert.deepEqual([m.read('boot-main.json').phase, m.read('boot-main.json').ids], ['import', ['a']])
    await m.boot.step('activate', ['a'])
    assert.equal(m.read('boot-main.json').phase, 'activate')
    m.boot.activated([])
    await until(() => !existsSync(m.file('boot-main.json')))
    const leaving = main(newHome(), ['a'])
    await leaving.boot.begin({ extensions: [ext('a')], failed: [] })
    void leaving.boot.step('import', ['a'])
    leaving.boot.stop()
    await exec.drain()
    await sleep(30)
    assert.ok(!existsSync(leaving.file('boot-main.json')), 'even with its write still going')
  })

  test('a mark left by a start that never ended: its ids go off before anything runs, the cause says one or many, and the mark goes last', async () => {
    const home = newHome()
    const m = main(home, ['a', 'b', 'c'])
    m.leave('main', 'import', ['a'])
    m.leave('window', 'activate', ['b', 'c', 'gone'])
    await m.boot.begin({ extensions: [ext('a'), ext('b'), ext('c')], failed: [] })
    assert.deepEqual(m.acts, ['off a', 'settled', 'off b', 'off c', 'settled'])
    assert.ok(!existsSync(m.file('boot-main.json')) && !existsSync(m.file('boot-window.json')))
    const { a, b } = m.read('faults.json').faults
    assert.deepEqual([a!.process, a!.error], ['main', 'o tether travou ao carregar esta extensão'])
    assert.deepEqual(b!.process, 'window')
    assert.match(b!.error, /ligue uma por vez/)
  })
})

describe('the window\'s start', () => {
  const started = async (on: string[], opts = {}) => {
    const m = main(newHome(), on, { windowMs: 80, ...opts })
    await m.boot.begin({ extensions: [ext('a'), ext('b')], failed: [] })
    m.boot.windowAsked()
    return m
  }

  test('it says it is active in time: nothing happens, and its mark goes; its own failures turn off', async () => {
    const m = await started(['a', 'b'])
    await m.ipc('external-step', 'import', ['a'])
    assert.deepEqual(m.read('boot-window.json').ids, ['a'])
    m.ipc('external-ready', [{ id: 'b', error: 'renderer.js não carregou: x' }, 7, { id: 'other', error: 'z' }])
    await until(() => !existsSync(m.file('boot-window.json')))
    await sleep(120)
    assert.deepEqual(m.acts, ['off b'])
    assert.equal(m.read('faults.json').faults.b!.process, 'window')
  })

  test('it does not answer: the one named last goes off and the page loads again without it, once', async () => {
    const m = await started(['a', 'b'])
    await m.ipc('external-step', 'import', ['a'])
    await m.ipc('external-step', 'import', ['b'])
    await until(() => m.acts.length === 2)
    assert.deepEqual(m.acts, ['off b', 'kill and reload'])
    assert.match(m.boot.report()!.faults[0]!.error, /a janela não respondeu em 0\.08 s ao carregar esta extensão$/)
    m.boot.windowGone('crashed') // the kill's own event
    assert.equal(m.acts.length, 2)
    // The page asks again, and hangs in the other one.
    m.boot.windowAsked()
    await m.ipc('external-step', 'activate', ['a', 'b'])
    await until(() => m.acts.length === 4)
    assert.deepEqual(m.acts.slice(2), ['off a', 'kill and reload'])
    m.boot.windowAsked() // none on: not watched
    await sleep(120)
    assert.equal(m.acts.length, 4)
  })

  test('its process goes during the start: the same, with no process to kill; later on it is nobody\'s', async () => {
    const m = await started(['a'])
    await m.ipc('external-step', 'activate', ['a'])
    m.boot.windowGone('crashed')
    assert.deepEqual(m.acts, ['off a', 'reload'])
    const fine = await started(['a'])
    fine.ipc('external-ready', [])
    fine.boot.windowGone('crashed')
    assert.deepEqual(fine.acts, [])
  })

  test('nobody named, or the window closed: no one is blamed and nothing loads again', async () => {
    const m = await started(['a'])
    const closed = await started(['a'])
    await closed.ipc('external-step', 'import', ['a'])
    closed.boot.windowClosed()
    await sleep(120)
    assert.deepEqual([m.acts, closed.acts], [[], []])
    assert.ok(!existsSync(closed.file('boot-window.json')))
  })
})

describe('later on', () => {
  test('what tetherd tells turns one off when it is a fault of the build installed, and only once', async () => {
    const m = main(newHome(), ['a', 'b'])
    await m.boot.begin({ extensions: [ext('a'), ext('b')], failed: [] })
    const at = '2026-01-01T00:00:00.000Z'
    m.boot.daemonTold([{ id: 'a', error: 'x', digest: 'd-a', at }, { id: 'b', error: 'requer a' }, { id: 'b', error: 'x', digest: 'antigo', at }, null])
    m.boot.daemonTold([{ id: 'a', error: 'x', digest: 'd-a', at }])
    m.boot.daemonTold(undefined)
    assert.deepEqual(m.acts, ['off a'])
    // She turns it on; the same tetherd, not restarted, tells the same again at the next connection.
    m.enabled.add('a')
    m.boot.turnedOn(['a'])
    m.boot.daemonTold([{ id: 'a', error: 'x', digest: 'd-a', at }])
    assert.deepEqual(m.acts, ['off a'])
  })

  test('main\'s loose errors: the extension\'s are taken, and past the limit it is discarded and turned off; the others go their way', async () => {
    const m = main(newHome(), ['a'])
    const a = ext('a')
    await m.boot.begin({ extensions: [a], failed: [] })
    const source = new EventEmitter()
    const reached: unknown[] = []
    source.on('uncaughtException', e => { reached.push(e) })
    m.boot.guardProcess(source)
    const ours = new Error('nosso')
    assert.equal(source.emit('uncaughtException', ours, 'uncaughtException'), true)
    assert.equal(source.emit('unhandledRejection', ours), false, 'with no listener it answers as it did')
    assert.equal(source.listenerCount('uncaughtException'), 1, 'no listener of ours')
    const theirs = Object.assign(new Error('deles'), { stack: `Error: deles\n    at t (${pathToFileURL(a.dir).href}/main.js:3:4)` })
    for (let i = 0; i <= EXTERNAL_ERROR_LIMIT; i++) assert.equal(source.emit(i % 2 ? 'uncaughtException' : 'unhandledRejection', theirs), true)
    assert.deepEqual(reached, [ours])
    assert.deepEqual(m.acts, ['discard a', 'off a'])
    assert.match(m.boot.report()!.faults[0]!.error, /^deu 6 erros seguidos; o último: deles$/)
  })
})
