// E2E of what an extension writes (`api.synced`) as the app sends it and receives it (#84). Machine A is the REAL app (hidden
// window) with its own tetherd, tether home, preferences folder, person's home, pipes and Electron profile; machine B is a home
// with a tetherd and the real CLI (test/e2e/sync-homes.ts); both have the probe of test/fixtures/synced-ext; the remote is a
// bare git repository in a temp folder. Nothing but the probe's write asks for a cycle where a step says so, which is what
// covers the line of app/main/main.ts that hands tetherd's `synced-written` to the sync runner:
//   a. a write alone reaches the repository after CHANGE_DEBOUNCE_MS, byte for byte, and the extension hears `onDidSend`;
//   b. what B pushed reaches A in a cycle, `onDidChange` names the path, and the window does not reload;
//   c. a write followed at once by the app's quit still reaches the repository, by the push at exit.
// Run alone: node --import ./test/svg-hook.mjs --test --test-concurrency=1 test/e2e/app.sync-extensions.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { CHANGE_DEBOUNCE_MS } from '../../app/main/sync-runner.ts'
import { installExternal } from '../install-external-ext.ts'
import { pidAlive, removeHome } from '../unit/daemon.basics.ts'
import { underTestTmp } from './app-env.ts'
import { ask, build, daemonMain, electronPath, follow, mainPath, Owner, root as checkout, sleep, untilTrue } from './boards-kit.ts'
import { stopPtyd } from './ptyd-driver.ts'
import { bareRemote, PROBE, SyncHome } from './sync-homes.ts'

const TAG = randomBytes(4).toString('hex')
/** How long with no cycle before a step: past the debounce, so nothing left from before is still to be sent. */
const QUIET_MS = CHANGE_DEBOUNCE_MS + 8_000

/** Bytes a text codec would not keep: a BOM, CRLF, accents, and every byte value. */
const payload = (label: string): Buffer => Buffer.concat([Buffer.from(`\uFEFF${label}-${TAG}\r\nação ✓\n`), Buffer.from(Uint8Array.from({ length: 256 }, (_, i) => i))])

/** The file of the probe's folder at the tip of the repository; undefined while it is not there. */
function inRemote(remote: string, path: string): Buffer | undefined {
  try { return execFileSync('git', ['-C', remote, 'cat-file', 'blob', `main:extensions/${PROBE}/${path}`], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }) } catch { return undefined }
}

/** The computer with the app. */
class Desktop {
  readonly home = mkdtempSync(join(tmpdir(), 'tether-i84-'))
  readonly base = mkdtempSync(join(tmpdir(), 'tether-i84-base-'))
  readonly user = join(this.base, 'user')
  readonly owner = new Owner()
  app!: ElectronApplication
  page!: Page

  constructor() {
    for (const d of ['person', 'user', 'person/AppData/Local', 'person/AppData/Roaming']) mkdirSync(join(this.base, d), { recursive: true })
    installExternal(this.home, join(checkout, 'test', 'fixtures', 'synced-ext'))
    // Off: what reaches outside the home (a system-wide shortcut, a browser bridge, the network).
    writeFileSync(join(this.user, 'settings.json'), JSON.stringify({ extensions: { enabled: [PROBE], disabled: ['web-bridge', 'browser', 'remote', 'computer'] } }))
  }

  private env(): Record<string, string> {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|ANTHROPIC|TETHER_|ELECTRON_|GIT_|HOME$|XDG_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
    const person = join(this.base, 'person')
    const pipe = (part: string): string => `\\\\.\\pipe\\tether-i84-${part}-${TAG}`
    return {
      ...env, TETHER_HOME: this.home, TETHER_USER_DIR: this.user, TETHER_PIPE: pipe('d'), TETHER_PTYD_PIPE: pipe('p'), TETHER_E2E_HIDDEN: '1',
      USERPROFILE: person, LOCALAPPDATA: join(person, 'AppData', 'Local'), APPDATA: join(person, 'AppData', 'Roaming'), GIT_CONFIG_GLOBAL: join(this.base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
    }
  }

  async open(): Promise<void> {
    const env = this.env()
    for (const k of ['TETHER_HOME', 'TETHER_USER_DIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) assert.ok(underTestTmp(env[k]!), `${k} is a test folder`)
    writeFileSync(env.GIT_CONFIG_GLOBAL!, '')
    this.app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    this.owner.app = this.app
    this.page = await this.app.firstWindow()
    this.page.setDefaultTimeout(30_000)
    await this.page.waitForSelector('#conn.on', { timeout: 120_000 })
    await this.owner.claimDaemon(this.page)
    assert.equal(await this.app.evaluate(({ app }) => app.getPath('userData')), join(this.home, 'electron'))
    assert.ok(this.owner.daemons[0]!.cmd!.includes(daemonMain))
    assert.equal(await this.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false, 'the window stays hidden')
  }

  view(): Promise<any> { return this.page.evaluate(() => (window as any).__tether.ext?.sync?.sync?.view() ?? {}) }

  /** The palette's "Conectar a um repositório…"; ends when the first cycle did. The passphrase step it opens is left for later. */
  async connect(url: string): Promise<void> {
    await this.page.keyboard.press('Control+Shift+P')
    await this.page.waitForFunction(() => (window as any).__tether.palette().open)
    await this.page.keyboard.type('Conectar a um repo')
    await this.page.click('li[data-command="sync.connect"]')
    await this.page.waitForSelector('dialog.picker[open]')
    await this.page.keyboard.type(url)
    await this.page.keyboard.press('Enter')
    await untilTrue('A connected', async () => { const v = await this.view().catch(() => ({})); return v.connected && !v.running && !!v.last }, 120_000)
    const v = await this.view()
    assert.equal(v.last.ok, true, JSON.stringify(v.last.error))
    const step = this.page.locator('dialog.sync-pass[data-dialog="sync.passphrase.set"]')
    await step.waitFor()
    await step.locator('[data-choice="cancel"]').click()
    await step.waitFor({ state: 'detached' })
  }

  /** No cycle running or starting for QUIET_MS. */
  async quiet(): Promise<void> {
    let seen = ''
    let since = Date.now()
    await untilTrue('A to be quiet', async () => {
      const v = await this.view().catch(() => undefined)
      const now = !v || v.running ? '' : String(v.last?.at)
      if (!now || now !== seen) { seen = now; since = Date.now() }
      await sleep(400)
      return !!seen && Date.now() - since >= QUIET_MS
    }, 240_000)
  }

  /** One call to the probe, through the window, as an extension's own screen would ask. */
  probe<T = unknown>(name: string, args: unknown = {}): Promise<T> { return ask<T>(this.page, PROBE, name, args) }
  write(path: string, bytes: Buffer): Promise<{ changed: boolean }> { return this.probe('write-bytes', { path, base64: bytes.toString('base64') }) }
  heard(): Promise<{ changes: { paths?: string[] }[]; sends: number }> { return this.probe('heard') }

  log(): string {
    try { return readFileSync(join(this.home, 'tether-app.log'), 'utf8') } catch { return '' }
  }

  /** The person's "quit": the app's own way out, push included. Waits for the main process to be gone. */
  async quit(): Promise<void> {
    const main = await this.app.evaluate(({ app }) => { setImmediate(() => app.quit()); return process.pid })
    await untilTrue('the app to leave', async () => !pidAlive(main), 60_000)
    this.owner.app = undefined
  }

  async close(): Promise<void> {
    await this.owner.stop()
    await stopPtyd(this.home)
    await sleep(500)
    await removeHome(this.home)
    await removeHome(this.base)
  }
}

test('what an extension writes leaves with the app open and on quit, and what arrives is told to it without a reload', { timeout: 900_000 }, async t => {
  build()
  const root = mkdtempSync(join(tmpdir(), 'tether-i84-remote-'))
  const remote = bareRemote(root)
  const a = new Desktop()
  const b = new SyncHome(root, 'b')
  try {
    await a.open()
    await a.connect(pathToFileURL(remote).href)

    // ---- a. a write, and nothing else ----
    await a.quiet()
    await a.heard()
    const first = payload('de-a')
    const before = (await a.view()).last.at
    const wrote = Date.now()
    assert.deepEqual(await a.write('de-a.bin', first), { changed: true })
    assert.equal(inRemote(remote, 'de-a.bin'), undefined, 'not sent before the debounce')
    await untilTrue('the file in the repository', async () => !!inRemote(remote, 'de-a.bin'), CHANGE_DEBOUNCE_MS + 30_000)
    const arrived = Date.now() - wrote
    t.diagnostic(`a: in the repository ${arrived} ms after the write`)
    assert.ok(arrived >= CHANGE_DEBOUNCE_MS - 1_000, `it left by the debounce, not by something else (${arrived} ms)`)
    assert.ok(inRemote(remote, 'de-a.bin')!.equals(first), 'the same bytes')
    let sends = 0
    await untilTrue('the extension hears it was sent', async () => (sends += (await a.heard()).sends) > 0)
    await untilTrue('the cycle ended', async () => { const v = await a.view(); return !v.running && v.last.at !== before }, 60_000)
    await untilTrue('the log says a change started that cycle', async () => /sync: mudança: ok/.test(a.log())) // written in batches

    // ---- b. what another machine pushed ----
    await b.start()
    await b.connect(remote)
    const second = payload('de-b')
    await b.writeBytes('de-b.bin', second)
    await b.sync()
    await a.quiet()
    await a.heard()
    await a.page.evaluate(() => { (window as any).__notReloaded = true })
    const last = (await a.view()).last.at
    const asked = Date.now()
    await follow(a.app, 'tether://sync/now')
    const paths: string[] = []
    await untilTrue('the extension is told the path', async () => {
      paths.push(...(await a.heard()).changes.flatMap(c => c.paths ?? []))
      return paths.includes('de-b.bin')
    }, 90_000)
    t.diagnostic(`b: onDidChange ${Date.now() - asked} ms after sync/now`)
    await untilTrue('the cycle ended', async () => { const v = await a.view(); return !v.running && v.last.at !== last }, 90_000)
    const v = await a.view()
    assert.equal(v.last.ok, true, JSON.stringify(v.last.error))
    assert.ok(!v.last.report.applied?.layout, 'nothing of the arrangement changed')
    assert.ok(Buffer.from(await a.probe<string>('read-bytes', { path: 'de-b.bin' }), 'base64').equals(second), 'the same bytes')
    await sleep(1_000) // a reload, had one been asked, is under way by now
    assert.equal(await a.page.evaluate(() => (window as any).__notReloaded), true, 'the window did not reload')

    // ---- c. a write, and the app quits at once ----
    await a.quiet()
    const third = payload('na-saida')
    const written = Date.now()
    await a.write('na-saida.bin', third)
    await a.quit()
    const left = Date.now() - written
    assert.ok(left < CHANGE_DEBOUNCE_MS, `the app left before the debounce (${left} ms)`)
    await untilTrue('the file in the repository after the quit', async () => !!inRemote(remote, 'na-saida.bin'), 90_000)
    t.diagnostic(`c: app gone ${left} ms after the write, file in the repository ${Date.now() - written} ms after it`)
    assert.ok(inRemote(remote, 'na-saida.bin')!.equals(third), 'the same bytes')
    const pushed = /sync: saída: mudanças pendentes, enviadas por um processo destacado \(pid (\d+)\)/.exec(a.log())
    assert.ok(pushed, 'it left by the push at exit')
    // The pusher ends by itself; the homes go only after it.
    await untilTrue('the pusher to end', async () => !pidAlive(Number(pushed[1])), 90_000)
  } finally {
    const started: [string, number][] = [...[...a.owner.pids].map(pid => ['A', pid] as [string, number]), ...(b.client ? [['tetherd of B', b.client.hello.pid] as [string, number]] : [])]
    await a.close()
    await b.discard()
    await removeHome(root)
    const alive = (): [string, number][] => started.filter(([, pid]) => pidAlive(pid))
    for (const end = Date.now() + 15_000; alive().length && Date.now() < end;) await sleep(200) // a killed process takes a moment to go
    assert.deepEqual(alive(), [], 'no process of this test left behind')
  }
})
