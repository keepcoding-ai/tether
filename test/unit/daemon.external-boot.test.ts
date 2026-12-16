// tetherd's start of the extensions from outside (src/daemon/external-boot.ts) and the mark it leaves (src/core/ext-boot-mark.ts),
// over a real home: what is left out after a start that never ended, whose the mark is, and what is told to the app.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { extensionCatalog } from '../../app/shared/ext-catalog.ts'
import type { ReportedFailure } from '../../app/shared/external-faults.ts'
import { EXTENSIONS_DIR } from '../../app/shared/installed-extensions.ts'
import { AgentRegistry } from '../../src/agents/registry.ts'
import { BootMarkFile, parseMark } from '../../src/core/ext-boot-mark.ts'
import { Executor } from '../../src/exec/executor.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { markVerdict, startExternals, STUCK_MS, type TetherdExternals, type TetherdExternalsOptions } from '../../src/daemon/external-boot.ts'
import { installExternal } from '../install-external-ext.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-daemon-ext-boot-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let homes = 0
const newHome = (): string => { const h = join(base, `h${homes++}`); mkdirSync(join(h, EXTENSIONS_DIR), { recursive: true }); return h }
const markPath = (home: string): string => join(home, EXTENSIONS_DIR, 'boot-daemon.json')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** Installs an extension with this daemon.js in `home`. Each test uses ids of its own: the catalog is the process'. */
function install(home: string, id: string, code = 'export const activate = () => {}\n'): string {
  const source = join(base, `source-${id}`)
  mkdirSync(source)
  writeFileSync(join(source, 'manifest.json'), JSON.stringify({ id, version: '1.0.0', displayName: id, hosts: ['daemon'], engines: { tether: '^1.0' }, access: ['nada'] }))
  writeFileSync(join(source, 'daemon.js'), code)
  return installExternal(home, source).entry.digest
}

const start = async (home: string, enabled: string[], more: Partial<TetherdExternalsOptions> = {}) => {
  const lines: string[] = []
  const r = await startExternals({ home, exec, log: m => { lines.push(m) }, choices: { enabled, disabled: [] }, fromSource: true, env: {}, answered: async () => false, ...more })
  return { r, lines }
}
function hostOf(r: TetherdExternals, home: string): DaemonExtensionHost {
  const host = new DaemonExtensionHost({ home, log: () => {}, agents: new AgentRegistry(), ...r.choices, extensions: r.entries, external: r.ids, catalog: extensionCatalog(), fromSource: true })
  host.activate()
  r.activated(host)
  return host
}

describe('the mark', () => {
  test('only a whole one is read', () => {
    const mark = { pid: 1, startedAt: 2, at: 3, phase: 'import', ids: ['a'] }
    assert.deepEqual(parseMark(JSON.stringify(mark)), mark)
    for (const v of ['', '{', '[]', JSON.stringify({ ...mark, pid: 'x' }), JSON.stringify({ ...mark, phase: 'x' }), JSON.stringify({ ...mark, ids: [1] }), JSON.stringify({ ...mark, at: undefined })]) assert.equal(parseMark(v), undefined, v)
  })

  test('a process takes back only its own: one that wrote none, or whose mark another wrote over, leaves what is there', async () => {
    const home = newHome()
    const mine = new BootMarkFile(exec, home, 'daemon')
    const other = JSON.stringify({ pid: process.pid + 1, startedAt: 1, at: 1, phase: 'import', ids: ['a'] })
    writeFileSync(markPath(home), other)
    await mine.clear(true)
    assert.equal(readFileSync(markPath(home), 'utf8'), other, 'it wrote none')
    await mine.write('import', ['a'])
    assert.equal((await mine.read())!.pid, process.pid)
    writeFileSync(markPath(home), other)
    await mine.clear(true)
    assert.equal(readFileSync(markPath(home), 'utf8'), other, 'the winner of the pipe wrote over it')
    await mine.write('import', ['a'])
    await mine.clear(true)
    assert.ok(!existsSync(markPath(home)))
  })

  test('of a start going on, or of one that never ended', () => {
    const mark = { pid: process.pid + 1, startedAt: 1, at: 100_000, phase: 'import' as const, ids: ['a'] }
    const at = (now: number, alive: boolean, pid = mark.pid) => markVerdict({ ...mark, pid }, now, () => alive)
    assert.deepEqual([at(100_100, true), at(100_100, false), at(100_000 + STUCK_MS, true), at(99_000, true), at(100_100, true, process.pid)], ['going', 'left', 'left', 'left', 'left'])
  })
})

describe('the start', () => {
  test('none on: no file is imported and no mark is written', async () => {
    const home = newHome()
    install(home, 'boot-off', 'throw new Error("imported")\n')
    const { r } = await start(home, [])
    assert.deepEqual(hostOf(r!, home).failed, [])
    assert.equal(r!.errors({} as never, () => {}), undefined)
    r!.alive()
    await r!.clear()
    assert.ok(!existsSync(markPath(home)))
  })

  test('the mark is there when the code runs; what fails by itself is told as a fault, with its build and time', async () => {
    const home = newHome()
    const seen = join(home, 'seen.json')
    install(home, 'boot-good', `import { copyFileSync } from 'node:fs'\ncopyFileSync(${JSON.stringify(markPath(home))}, ${JSON.stringify(seen)})\nexport const activate = () => {}\n`)
    const digest = install(home, 'boot-bad', 'export const activate = () => { throw new Error("quebrou") }\n')
    const { r } = await start(home, ['boot-good', 'boot-bad'])
    assert.deepEqual(parseMark(readFileSync(seen, 'utf8'))!.ids, ['boot-good'])
    const now = parseMark(readFileSync(markPath(home), 'utf8'))!
    assert.deepEqual([now.phase, now.ids], ['activate', ['boot-good', 'boot-bad']])
    const host = hostOf(r!, home)
    assert.deepEqual(host.activated, ['boot-good'])
    const [f] = host.failed
    assert.deepEqual([f!.id, f!.error, f!.digest, typeof f!.at], ['boot-bad', 'falhou ao ativar: quebrou', digest, 'string'])
    await r!.clear()
    assert.ok(!existsSync(markPath(home)))
  })

  test('changed files, and TETHER_NO_EXTERNAL=1: nothing runs, the cause is told, and it is no fault that turns it off', async () => {
    const home = newHome()
    install(home, 'boot-kept', 'throw new Error("imported")\n')
    const { r } = await start(home, ['boot-kept'], { env: { TETHER_NO_EXTERNAL: '1' } })
    const host = hostOf(r!, home)
    assert.deepEqual(host.failed, [{ id: 'boot-kept', error: 'falhou ao ativar: o tether foi aberto sem as extensões de fora' }])
    assert.ok(!existsSync(markPath(home)))
  })

  test('a mark of a tetherd that is gone: the ones it names are left out of this start and told; the mark goes', async () => {
    const home = newHome()
    install(home, 'boot-stuck', 'throw new Error("imported")\n')
    install(home, 'boot-fine')
    const gone = spawnSync(process.execPath, ['-e', '0']).pid
    writeFileSync(markPath(home), JSON.stringify({ pid: gone, startedAt: 1, at: Date.now(), phase: 'import', ids: ['boot-stuck'] }))
    const { r, lines } = await start(home, ['boot-stuck', 'boot-fine'], { processes: { exists: () => false, stop: () => assert.fail('stopped') } })
    const host = hostOf(r!, home)
    assert.deepEqual(host.activated, ['boot-fine'])
    assert.deepEqual(host.failed.map(f => [f.id, f.error]), [['boot-stuck', 'o tether travou ao carregar esta extensão']])
    assert.ok(host.failed[0]!.digest)
    assert.ok(lines.some(l => l.includes('boot-stuck') && l.includes('import')))
    assert.deepEqual(parseMark(readFileSync(markPath(home), 'utf8'))!.ids, ['boot-fine'], 'its own mark now')
    await r!.clear()
  })

  test('a mark of one starting at the same time: it is waited for; the pipe answers and this one leaves, its mark untouched', async () => {
    const home = newHome()
    install(home, 'boot-race', 'throw new Error("imported")\n')
    const text = JSON.stringify({ pid: process.ppid, startedAt: 1, at: Date.now(), phase: 'import', ids: ['boot-race'] })
    writeFileSync(markPath(home), text)
    let asked = 0
    const { r } = await start(home, ['boot-race'], { answered: async () => ++asked > 1, processes: { exists: () => true, stop: () => assert.fail('stopped') } })
    assert.deepEqual([r, asked], [undefined, 2])
    assert.equal(readFileSync(markPath(home), 'utf8'), text)
  })

  test('a mark of one hung in an extension: that very process is stopped; a pid that is another process by now is left alone', async () => {
    const home = newHome()
    install(home, 'boot-reused')
    const child = spawn(process.execPath, ['-e', 'console.log(performance.timeOrigin); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'] })
    const exited = new Promise(r => child.once('exit', r))
    try {
      const startedAt = Number(await new Promise(r => child.stdout.once('data', d => { r(String(d)) })))
      const leave = (started: number): void => writeFileSync(markPath(home), JSON.stringify({ pid: child.pid, startedAt: started, at: Date.now() - STUCK_MS - 1, phase: 'activate', ids: ['boot-reused', 'boot-hung'] }))
      leave(startedAt - 3_600_000)
      assert.deepEqual((await start(home, ['boot-reused'])).r!.choices.disabled, ['boot-reused'])
      await sleep(50)
      assert.equal(child.exitCode, null)
      assert.equal(child.signalCode, null)
      leave(startedAt)
      const again = newHome() // the catalog is the process': a second start needs ids it has not seen
      install(again, 'boot-hung-too')
      writeFileSync(markPath(again), readFileSync(markPath(home), 'utf8').replace('boot-hung', 'boot-hung-too'))
      assert.deepEqual((await start(again, ['boot-hung-too'])).r!.choices.disabled, ['boot-hung-too'])
      await exited
    } finally { child.kill() }
  })

  test('its loose errors: past the limit what it registered is taken back, and the app is told', async () => {
    const home = newHome()
    const digest = install(home, 'boot-noisy')
    const { r } = await start(home, ['boot-noisy'])
    const host = hostOf(r!, home)
    const told: ReportedFailure[] = []
    const errors = r!.errors(host, f => { told.push(f) })!
    const dir = join(home, EXTENSIONS_DIR, 'boot-noisy', digest)
    const e = Object.assign(new Error('x'), { stack: `Error: x\n    at f (${pathToFileURL(dir).href}/daemon.js:1:1)` })
    for (let i = 0; i < 6; i++) assert.equal(errors.take(e, 'uncaught exception'), true)
    assert.equal(errors.take(new Error('ours'), 'x'), false)
    assert.deepEqual(host.activated, [])
    assert.deepEqual(told.map(f => [f.id, f.error, f.digest]), [['boot-noisy', 'deu 6 erros seguidos; o último: x', digest]])
    assert.deepEqual(host.failed, told)
    await r!.clear()
  })
})

test('a real error thrown by an imported extension carries its folder in the stack, as the attribution reads it', async () => {
  const home = newHome()
  install(home, 'boot-throws', 'export const activate = () => { setTimeout(() => { throw new Error("solto") }, 1) }\n')
  const code = `
    import { startExternals } from ${JSON.stringify(new URL('../../src/daemon/external-boot.ts', import.meta.url).href)}
    import { Executor } from ${JSON.stringify(new URL('../../src/exec/executor.ts', import.meta.url).href)}
    const r = await startExternals({ home: ${JSON.stringify(home)}, exec: new Executor({ mode: 'inline' }), log: m => console.log(m), choices: { enabled: ['boot-throws'], disabled: [] }, fromSource: true, env: {}, answered: async () => false })
    const errors = r.errors({}, () => {})
    process.on('uncaughtException', e => { console.log('taken', errors.take(e, 'uncaught exception')); process.exit(0) })
    r.entries[0].activate({})
  `
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30_000 })
  assert.match(out.stdout, /extension boot-throws: uncaught exception: Error: solto/, out.stderr)
  assert.match(out.stdout, /taken true/)
})

test('it says which build of each one it started with, on or off', async () => {
  const home = newHome()
  const on = install(home, 'built-on'), off = install(home, 'built-off')
  const { r } = await start(home, ['built-on'])
  assert.deepEqual(r!.builds, { 'built-on': on, 'built-off': off })
})
