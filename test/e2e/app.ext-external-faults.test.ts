// E2E of extensions from outside that are wrong: the app always opens, the one at fault is off with its name and cause on
// "Extensões", and the rest works. Real tetherd on a private home/pipe per test, hidden window.
//   - files changed after the install, another version of the API, and TETHER_NO_EXTERNAL=1: nothing of them runs, the choice in
//     settings.json stays, and a saved pane of one keeps its place;
//   - endless loop at the top of the file and in activate, in the window (killed and loaded again in the same opening), in the
//     app (off at the next opening) and in tetherd (the hung one is replaced by the next);
//   - an error thrown again and again in tetherd and in the app: neither goes down, and the extension goes off.
// The page is read through main: the window's process dies in one of the cases, and Playwright's page with it.
// Every kill goes through test/kill.ts (pid + creation time).
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication } from 'playwright-core'
import { parseSettings } from '../../app/shared/settings-file.ts'
import type { Host } from '../../extensions/types.ts'
import { EXTERNAL_PROBE, installExternal } from '../install-external-ext.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
// Off only to keep the test out of the person's machine: a global shortcut (computer), the bridge's fixed port (web-bridge).
const isolated = ['computer', 'web-bridge']
const LOOP = 'for (;;) {}\n'
const IDLE = 'export const activate = () => {}\n'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}
async function waitFor<T>(what: string, ms: number, get: () => Promise<T | undefined> | T | undefined): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await Promise.resolve().then(get).catch(() => undefined)
    if (v !== undefined) return v
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(250)
  }
}

interface Row { state: string; on: boolean; text: string }

/** A home of its own, the apps opened on it and the tetherds they started. */
class Bench {
  readonly home = mkdtempSync(join(tmpdir(), 'tether-ext-faults-'))
  readonly pipe: string
  readonly marks = join(this.home, 'marks.txt')
  app: ElectronApplication | undefined
  private readonly daemons: Owned[] = []
  private readonly enabled: string[] = []

  constructor(name: string) { this.pipe = `\\\\.\\pipe\\tether-ext-faults-${name}-${process.pid}` }

  /** Installs an extension made of these host files and turns it on. Answers its folder. */
  install(id: string, files: Partial<Record<Host, string>>, manifest: Record<string, unknown> = {}): string {
    const source = join(this.home, 'sources', id)
    mkdirSync(source, { recursive: true })
    const data = { id, version: '1.0.0', displayName: `Sonda ${id}`, hosts: Object.keys(files), engines: { tether: '^1.0' }, access: ['Nada: é um teste'], ...manifest }
    writeFileSync(join(source, 'manifest.json'), JSON.stringify(data))
    for (const [host, code] of Object.entries(files)) writeFileSync(join(source, `${host}.js`), code)
    const { dir } = installExternal(this.home, source)
    this.turnOn(id)
    return dir
  }
  turnOn(id: string): void {
    this.enabled.push(id)
    writeFileSync(join(this.home, 'settings.json'), JSON.stringify({ extensions: { enabled: this.enabled, disabled: isolated } }))
  }
  disabled(): string[] { return (parseSettings(readFileSync(join(this.home, 'settings.json'), 'utf8')).value.extensions as { disabled?: string[] }).disabled ?? [] }
  /** Off as the switch leaves it: no longer asked for, or refused. */
  isOff(id: string): boolean { return !(parseSettings(readFileSync(join(this.home, 'settings.json'), 'utf8')).value.extensions as { enabled?: string[] }).enabled?.includes(id) || this.disabled().includes(id) }
  file(name: string): string { return join(this.home, 'extensions', name) }
  log(name: 'tetherd.log' | 'tether-app.log'): string { return existsSync(join(this.home, name)) ? readFileSync(join(this.home, name), 'utf8') : '' }

  async open(more: Record<string, string> = {}): Promise<ElectronApplication> {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    this.app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env: { ...env, TETHER_PIPE: this.pipe, TETHER_HOME: this.home, TETHER_E2E_HIDDEN: '1', EXTERNAL_PROBE_MARKS: this.marks, ...more } })
    return this.app
  }
  /** Runs `code` in the window's page. */
  page<T>(code: string): Promise<T> {
    return this.app!.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(js) as Promise<never>, code) as Promise<T>
  }
  /** The window up and connected; the tetherd it talks to is claimed. `retry` presses "reconnect" meanwhile. */
  async connected(ms = 45_000, retry = false): Promise<Owned> {
    let next = Date.now() + 5_000
    const pid = await waitFor('the window connected', ms, async () => {
      if (retry && Date.now() > next) { next = Date.now() + 5_000; await this.page('window.tether.reconnect()') }
      const c = await this.page<{ connected: boolean; pid?: number } | undefined>('window.__tether?.connection()')
      return c?.connected ? c.pid : undefined
    })
    const known = this.daemons.find(d => d.pid === pid)
    if (known) return known
    const daemon = await claim(pid, { cmdIncludes: daemonMain, what: 'tetherd' })
    this.daemons.push(daemon)
    return daemon
  }
  /** The row of an extension on "Extensões", read anew. */
  async row(id: string): Promise<Row | undefined> {
    await this.page("window.__tether.runCommand('extensions.show')")
    await sleep(300)
    return this.page<Row | undefined>(`(() => { const r = document.querySelector('.ext-row[data-ext="${id}"]'); return r ? { state: r.dataset.state, on: r.querySelector('.ext-toggle')?.getAttribute('aria-checked') === 'true', text: r.innerText } : undefined })()`)
  }
  async faulted(id: string, cause: RegExp): Promise<void> {
    const row = await waitFor(`${id} off by a fault`, 30_000, async () => { const r = await this.row(id); return r?.state === 'fault' ? r : undefined })
    assert.equal(row.on, false)
    assert.match(row.text, /Desligada por falha/)
    assert.match(row.text, cause)
    await waitFor(`${id} off in settings.json`, 5_000, () => this.isOff(id) || undefined)
  }
  async close(): Promise<void> {
    if (!this.app) return
    const { app } = this
    this.app = undefined
    await killElectron(app, root)
  }
  async stopDaemons(): Promise<void> {
    for (const d of this.daemons.splice(0)) {
      if (await killOwned(d, { tree: true }) === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
      for (let i = 0; i < 50 && pidAlive(d.pid); i++) await sleep(200)
    }
  }
  async end(): Promise<void> {
    await this.close().catch(e => console.error(String(e)))
    await this.stopDaemons()
    for (let i = 0; i < 5; i++) { try { rmSync(this.home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
}
const bench = (name: string, run: (b: Bench) => Promise<void>) => async (): Promise<void> => {
  const b = new Bench(name)
  try { await run(b) } finally { await b.end() }
}

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

test('changed files, another version, the variable: nothing runs, the choice stays, and a saved pane keeps its place', { timeout: 300_000 }, bench('blocked', async b => {
  const names = { component: 'pane-probe', tabComponent: 'pane-probe-tab' }
  const dir = b.install('pane-probe', { renderer: `
    const optionsOf = p => ({ id: p.id, component: 'pane-probe', tabComponent: 'pane-probe-tab', title: p.title ?? 'Sonda', params: p.params ?? {} })
    export function activate(ui) {
      const type = { id: 'pane-probe', idPrefix: 'pane-probe:', ...${JSON.stringify(names)}, remote: 'pc-only', hasSlot: false, icon: 'note', optionsOf, has: id => id === 'pane-probe:1', create: () => ({ element: document.createElement('div'), init() {}, dispose() {} }) }
      return [ui.panes.register(type), ui.commands.registerCommand('pane-probe.open', () => { ui.panes.open(optionsOf({ id: 'pane-probe:1', params: { kept: 7 } })) })]
    }
  ` }, { contributes: { commands: [{ command: 'pane-probe.open', title: 'Abrir', category: 'Sonda', icon: 'note' }], paneTypes: [{ id: 'pane-probe', idPrefix: 'pane-probe:', ...names, remote: 'pc-only' }] } })
  b.install('old-probe', { main: 'throw new Error("imported")\n' }, { engines: { tether: '^9.0' } })
  installExternal(b.home, EXTERNAL_PROBE)
  b.turnOn('external-probe')
  await b.open()
  await b.connected()
  const old = (await b.row('old-probe'))!
  assert.deepEqual([old.state, old.on], ['unloaded', true])
  assert.match(old.text, /foi feita para a versão 9\.0/)
  await b.page("window.__tether.runCommand('pane-probe.open')")
  const saved = (): boolean => existsSync(join(b.home, 'layout.json')) && readFileSync(join(b.home, 'layout.json'), 'utf8').includes('pane-probe:1')
  await waitFor('the pane saved', 15_000, () => saved() || undefined)
  await b.close()

  const before = readFileSync(join(b.home, 'settings.json'), 'utf8')
  writeFileSync(join(dir, 'renderer.js'), 'globalThis.__changedRan = true\nexport const activate = () => {}\n')
  await b.open()
  await b.connected()
  const changed = (await b.row('pane-probe'))!
  assert.deepEqual([changed.state, changed.on], ['unloaded', true])
  assert.match(changed.text, /mudou desde que foi instalada/)
  assert.equal(await b.page('window.__changedRan ?? null'), null)
  assert.equal(await b.page('document.querySelectorAll(\'.tether-tab[data-slot="pane-probe:1"]\').length'), 1, 'its tab is there')
  assert.ok(saved())
  await b.close()
  await b.stopDaemons()

  writeFileSync(b.marks, '')
  await b.open({ TETHER_NO_EXTERNAL: '1' })
  await b.connected()
  const without = (await b.row('external-probe'))!
  assert.deepEqual([without.state, without.on], ['unloaded', true])
  assert.match(without.text, /aberto sem as extensões de fora/)
  assert.equal(readFileSync(b.marks, 'utf8'), '', 'neither the app nor the tetherd it started imported it')
  assert.equal(readFileSync(join(b.home, 'settings.json'), 'utf8'), before, 'the choices stay')
  assert.ok(!existsSync(b.file('faults.json')))
}))

test('the window stuck by one, at the top of its file or in activate: it loads again without it, in the same opening', { timeout: 300_000 }, bench('window', async b => {
  b.install('loop-import', { renderer: LOOP })
  b.install('loop-activate', { renderer: `export const activate = () => { ${LOOP} }\n` })
  b.install('well', { renderer: IDLE })
  await b.open()
  const main = b.app!.process().pid
  await b.connected(120_000)
  for (const id of ['loop-import', 'loop-activate']) await b.faulted(id, /a janela não respondeu em 20 s ao carregar esta extensão/)
  assert.equal((await b.row('well'))!.state, 'enabled')
  assert.equal(b.app!.process().pid, main, 'the same opening')
  assert.ok(!existsSync(b.file('boot-window.json')))
}))

for (const [where, code] of [['import', LOOP], ['activate', `export const activate = () => { ${LOOP} }\n`]] as const) {
  test(`the app stuck by one (${where}): the next opening leaves it out`, { timeout: 300_000 }, bench(`main-${where}`, async b => {
    b.install('loop-main', { main: code })
    // The launch may itself give up on a main that answers nobody; either way the process goes before the next one.
    const opening = b.open().catch(() => undefined)
    await waitFor('the mark of this start', 60_000, () => (existsSync(b.file('boot-main.json')) && readFileSync(b.file('boot-main.json'), 'utf8').includes(`"phase":"${where}"`)) || undefined)
    await sleep(2_000)
    await opening
    await b.close().catch(() => { /* a main that hangs cannot be claimed: its launcher went with its tree */ })
    assert.ok(existsSync(b.file('boot-main.json')), 'the mark stayed')
    await b.open()
    await b.connected()
    await b.faulted('loop-main', /o tether travou ao carregar esta extensão/)
    assert.ok(!existsSync(b.file('boot-main.json')))
  }))

  test(`tetherd stuck by one (${where}): the next tetherd stops it and starts without it`, { timeout: 300_000 }, bench(`daemon-${where}`, async b => {
    b.install('loop-daemon', { daemon: code })
    await b.open()
    const hung = await waitFor('the mark of tetherd', 60_000, () => (JSON.parse(readFileSync(b.file('boot-daemon.json'), 'utf8')) as { pid: number; phase: string }))
    assert.equal(typeof hung.pid, 'number')
    const daemon = await b.connected(120_000, true)
    assert.notEqual(daemon.pid, hung.pid)
    assert.ok(!pidAlive(hung.pid), 'the hung one does not stay behind')
    await b.faulted('loop-daemon', /o tether travou ao carregar esta extensão/)
    await waitFor('the mark gone', 10_000, () => !existsSync(b.file('boot-daemon.json')) || undefined)
  }))
}

test('an error again and again, in tetherd and in the app: both stay up and the extension goes off, with a short log', { timeout: 300_000 }, bench('noisy', async b => {
  const noisy = (text: string): string => `export const activate = () => { setInterval(() => { throw new Error(${JSON.stringify(text)}) }, 20) }\n`
  b.install('noisy-daemon', { daemon: noisy('solto no tetherd') })
  b.install('noisy-main', { main: noisy('solto no app') })
  await b.open()
  const daemon = await b.connected()
  await b.faulted('noisy-daemon', /deu 6 erros seguidos; o último: solto no tetherd/)
  await b.faulted('noisy-main', /deu 6 erros seguidos; o último: solto no app/)
  await sleep(3_000)
  assert.ok(pidAlive(daemon.pid), 'the same tetherd')
  assert.equal((await b.connected()).pid, daemon.pid)
  for (const log of ['tetherd.log', 'tether-app.log'] as const) assert.ok(b.log(log).split('Error: solto').length < 12, `${log} stays short`)
}))
