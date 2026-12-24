// The tether as a client gets it (issue #78, marco 9): the unpacked distributable, opened on a new home by someone with no Node and
// no Claude Code on PATH, and with the hands that comes inside it (no fake). TETHER_PACKAGED says which one: the folder with
// tether.exe (`win-unpacked`, or a zip of the release extracted). Without it, the test is skipped. It installs nothing.
//   1. the window opens and starts the tetherd of the package; 2. a terminal answers; 3. "Nova guia" offers the sign-in and
//   nothing of "Claude pela Soul"; 4. "Entrar" turns the hands on with no restart; 5. the hands of the package runs and says, on
//   the panel, that the organization does not answer (a name that never resolves, so nothing leaves the machine).
// What only a real account shows is not here: the code, the agents and a conversation. Its own pipe keeps the links and the
// shortcuts of the machine as they are (app/main/main.ts registerTetherScheme, routeInstalledShortcuts).
// Run alone: TETHER_PACKAGED=<folder> node --test test/e2e/packaged.client.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { removeHome, sleep, tempHome, uniquePipe } from '../unit/daemon.basics.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  slots(): SlotState[]
  text(id: string): string
  openSlot(id: string): void
  profiles(): { id: string; agent: string }[]
  connection(): { connected: boolean; pid?: number } | undefined
}
declare const window: { __tether: Hooks; tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }>; notice(r: unknown): void } }

const packaged = process.env.TETHER_PACKAGED && resolve(process.env.TETHER_PACKAGED)
const EVIDENCE = process.env.EVIDENCE_DIR ?? 'C:/atrium/.tmp/issue-78/fotos-m9'
const NOWHERE = 'https://agentes.exemplo.invalid'

const until = async (what: string, cond: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await cond())) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(100) }
}

test('the package on a new machine: it opens, a terminal answers, and the sign-in runs the hands inside it', { timeout: 300_000, skip: packaged ? false : 'TETHER_PACKAGED is not set' }, async () => {
  const exe = join(packaged!, 'tether.exe')
  assert.ok(existsSync(exe), exe)
  const withNode = existsSync(join(packaged!, 'resources', 'node', 'node.exe'))
  const tag = withNode ? 'com-node' : 'sem-node'
  mkdirSync(EVIDENCE, { recursive: true })
  const home = tempHome()
  const work = mkdtempSync(join(tmpdir(), 'tether-packaged-work-'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:ELECTRON_|CLAUDE|TETHER_|HANDS_|PATH$|NODE_)/i.test(k)) env[k] = v
  const windows = process.env.SystemRoot ?? 'C:\\Windows'
  env.PATH = [join(windows, 'System32'), windows, join(windows, 'System32', 'WindowsPowerShell', 'v1.0')].join(';')
  // The variant without Node asks for one: the Node of this machine, as the README says.
  if (!withNode) env.TETHER_NODE = process.execPath
  env.TETHER_PIPE = uniquePipe(home)
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_PANEL_HOST = '0'
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const from = Date.now()
    app = await _electron.launch({ executablePath: exe, args: [], env, timeout: 90_000 })
    const running = app
    const page = await app.firstWindow()
    page.setDefaultTimeout(45_000)
    page.on('pageerror', e => { console.error(`renderer error: ${e.message}`) })
    await page.waitForSelector('#conn.on', { timeout: 90_000 })
    console.log(`${tag}: window and tetherd up in ${Date.now() - from} ms`)
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800) })
    assert.equal(await app.evaluate(({ app: a }) => a.isPackaged), true)
    const shot = async (name: string): Promise<void> => {
      const b64 = await running.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(EVIDENCE, `${tag}-${name}.png`), Buffer.from(b64, 'base64'))
    }
    const pid = await page.evaluate(() => window.__tether.connection()?.pid)
    assert.ok(pid, 'a tetherd answers')
    daemons.push(await claim(pid, { cmdIncludes: 'app.asar.unpacked', what: 'tetherd of the package' }))
    const slots = (): Promise<SlotState[]> => page.evaluate(() => window.__tether.slots())

    // ---- a terminal answers ----
    await until('the profiles are known', async () => (await page.evaluate(() => window.__tether.profiles())).length > 0)
    const shell = await page.evaluate(async cwd => (await window.tether.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!.slotId, work)
    await until('the window knows the terminal', async () => (await slots()).some(s => s.slotId === shell))
    await page.evaluate(id => { window.__tether.openSlot(id) }, shell)
    await until('the prompt', async () => (await page.evaluate(id => window.__tether.text(id), shell)).includes('PS '))
    await page.evaluate(id => { window.tether.notice({ t: 'input', slotId: id, data: 'echo ("cli"+"ente")\r' }) }, shell)
    await until('the terminal answers', async () => (await page.evaluate(id => window.__tether.text(id), shell)).includes('cliente'))
    await shot('1-terminal')

    // ---- the chooser ----
    const box = page.locator('#dlg-new')
    const click = (at: Locator): Promise<void> => at.click()
    await click(page.locator('#btn-new'))
    const signIn = box.locator('.ch-item[data-id="account:sign-in"]')
    await signIn.waitFor()
    assert.ok(!/pela soul|claude-soul/i.test(await box.innerText()), 'nothing of the retired agent')
    await signIn.scrollIntoViewIfNeeded()
    await shot('2-nova-guia')

    // ---- the hands of the package ----
    await click(signIn.locator('.ch-act'))
    const address = box.locator('.ch-acct-in')
    await address.waitFor()
    assert.equal(await page.evaluate(() => window.__tether.connection()?.pid), pid, 'no restart')
    await address.fill(NOWHERE)
    await address.press('Enter')
    const problem = box.locator('.ch-acct-err')
    await problem.waitFor({ timeout: 60_000 })
    console.log(`${tag}: the hands says: ${await problem.innerText()}`)
    await shot('3-sem-resposta')
    const bin = join(home, 'hands', 'bin')
    assert.deepEqual(existsSync(bin) ? readdirSync(bin).filter(n => /^\d/.test(n)) : [], ['0.2.9'], 'the hands that ran is the one of the package')
  } finally {
    if (app) await killElectron(app, packaged!).catch(e => { console.error(e) })
    for (const d of daemons) await killOwned(d, { tree: true }).catch(e => { console.error(e) })
    await removeHome(home).catch(e => { console.error(e) })
    await removeHome(work).catch(e => { console.error(e) })
  }
})
