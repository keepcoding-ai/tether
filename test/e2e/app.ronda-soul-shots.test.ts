// Screenshots of the ronda in the app window (#50), hidden window on a private home/pipe with a REAL bench Soul:
//   d1a: the ronda on (tab mark and status chip) and a draft typed, not submitted;
//   d1b: after the nudge: "Channel tether-ronda", the Soul's reply, the draft still in the box;
//   d2a: `tether patrol 1m` refused in a terminal with no agent;
//   d2b: the same refused for a remote Soul (the command runs in the shell next to it, with --slot).
// TETHER_E2E_SHOTS picks the folder. Env: E4S_SOUL_BIN (soul-cli bin).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { DaemonClient } from '../../src/daemon/client.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'
import { Screen } from './harness.ts'

declare const window: {
  __tether: { connection(): { pid?: number } | undefined; activate(id: string): void; openSlot(id: string): void; panelIds(): string[] }
  tether: { request(m: unknown): Promise<any> }
}

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const shots = process.env.TETHER_E2E_SHOTS ?? join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SOUL_BIN = process.env.E4S_SOUL_BIN ?? 'C:/atrium/workspace/soul-cli/bin/soul'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const BEING = `---
persona_slug: sonda
persona_name: Sonda
persona_summary: Ser de bancada, descartavel.
persona_description: "Sonda is a bench being: a disposable agent that exists only to prove engine mechanisms. It speaks little, in plain Brazilian Portuguese, says when it does not know, and keeps nothing it was not asked to keep."
persona_native_language: pt-BR
---

Eu sou a Sonda, um ser de bancada: existo para provar mecanismos do motor.
Falo pouco, em portugues claro, e digo quando nao sei.
`

function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ELECTRON_|CLAUDE|TETHER_)/i.test(k) && k !== 'NODE_TEST_CONTEXT') env[k] = v
  return Object.assign(env, extra)
}

const skip = existsSync(SOUL_BIN) ? false : `the Soul is not available (${SOUL_BIN})`

test('ronda shots: a local Soul nudged with a draft in the box; refusals in a shell and for a remote Soul', { timeout: 900_000, skip }, async (t) => {
  if (!process.env.TETHER_E2E_NO_BUILD) {
    const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
    assert.equal(build.status, 0, 'app build failed')
  }
  mkdirSync(shots, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-ronda-shots-'))
  const bench = mkdtempSync(join(tmpdir(), 'tether-ronda-shots-bench-'))
  const ser = join(bench, 'ser')
  mkdirSync(ser)
  const id = randomBytes(4).toString('hex')
  const pipe = `\\\\.\\pipe\\tether-ronda-shots-${id}`
  const soul = (...args: string[]): void => {
    const r = spawnSync(process.execPath, [SOUL_BIN, ...args], { cwd: ser, encoding: 'utf8', env: cleanEnv(), timeout: 120_000 })
    assert.equal(r.status, 0, `soul ${args.join(' ')} failed (${r.status}):\n${`${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-1500)}`)
  }
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let client: DaemonClient | undefined
  let page: Page | undefined
  try {
    writeFileSync(join(bench, 'soul.md'), BEING)
    soul('init', '-f', join(bench, 'soul.md'), '--replace')
    soul('profiles', 'create', 'ana-teste', '--name', 'Ana Teste')
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['soul', 'channels'], disabled: ['web-bridge', 'browser'] } }))
    const env = cleanEnv({
      TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_PTYD_PIPE: `${pipe}-ptyd`, TETHER_E2E_HIDDEN: '1',
      TETHER_PANEL_HOST: '1', TETHER_SOUL_CMD: `node ${SOUL_BIN}`, TETHER_RONDA_TEST_SECONDS: '1',
    })
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const p = page = await app.firstWindow()
    p.setDefaultTimeout(20_000)
    p.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
    await p.waitForSelector('#conn.on', { timeout: 45_000 })
    daemons.push(await claim((await p.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1300, 850) })
    client = await DaemonClient.open(pipe, 'test', { home })
    const daemonLog = (): string => readFileSync(join(home, 'tetherd.log'), 'utf8')
    const screen = async (slotId: string): Promise<string> => {
      const s = (await client!.request({ t: 'read-screen', slotId })).screen as any
      const vt = new Screen(s.cols, s.rows)
      vt.write(s.data)
      return vt.text()
    }
    const waitFor = async (what: string, fn: () => Promise<unknown> | unknown, slotId: string, timeout = 150_000): Promise<void> => {
      const end = Date.now() + timeout
      for (;;) {
        if (await fn()) return
        if (Date.now() > end) throw new Error(`timeout waiting for ${what}\n--- log ---\n${daemonLog().slice(-2000)}\n--- screen ---\n${await screen(slotId).catch(() => '')}`)
        await sleep(300)
      }
    }
    const create = async (msg: Record<string, unknown>): Promise<string> => {
      const slotId = await p.evaluate(async m => (await window.tether.request(m)).slot!.slotId as string, msg)
      await sleep(800)
      if (!(await p.evaluate(() => window.__tether.panelIds())).includes(slotId)) await p.evaluate(i => window.__tether.openSlot(i), slotId)
      await p.evaluate(i => window.__tether.activate(i), slotId)
      return slotId
    }
    const stateOf = async (slotId: string): Promise<any> => ((await client!.request({ t: 'list' })).slots ?? []).find((s: any) => s.slotId === slotId)
    const shot = (name: string): Promise<Buffer> => p.screenshot({ path: join(shots, `${name}.png`) })
    let split = false
    const focusPane = async (slotId: string): Promise<void> => {
      await p.evaluate(i => window.__tether.activate(i), slotId)
      await sleep(500)
      // A click in the terminal gives it the keyboard (the hidden window does not focus it by itself).
      // Once split, the shell is the left half; the right one is covered by the stopped Soul's card.
      // A plain mouse click: a locator click waits for "stable" frames, which a hidden window may not paint.
      await p.mouse.click(split ? 300 : 600, 500)
      await sleep(300)
    }

    // ---- d1: a local Soul ----
    const DRAFT = 'rascunho ainda nao enviado XQ7'
    const args = ['-g', '--model', 'cheap', '--effort', 'low', '-P', 'ana-teste', '--strategy', 'economy', '--yolo']
    const local = await create({ t: 'create', kind: 'soul', cwd: ser, name: 'soul local', args, start: true })
    await waitFor('the Soul listening on the ronda channel', () => daemonLog().includes(`slot ${local}: ronda channel listening`), local)
    await sleep(4000)
    await waitFor('the Soul idle', async () => { const s = await stateOf(local); return s?.turn !== 'busy' && s?.attention !== 'waiting' }, local)
    await focusPane(local)
    await p.keyboard.type(DRAFT, { delay: 15 })
    await waitFor('the draft in the box', async () => (await screen(local)).includes(DRAFT), local, 30_000)
    const on = await client.request({ t: 'ronda-set', slotId: local, interval: '45s', nudge: 'Ronda de bancada: não há trabalho pendente; diga isso em uma frase curta.' })
    assert.equal(on.ronda?.channel, 'listening')
    await p.locator('.ronda-mark').first().waitFor()
    await sleep(1500)
    assert.ok(!daemonLog().includes(`slot ${local}: ronda sent through the channel`), 'the first shot is before the nudge')
    await shot('d1a')
    const answered = async (): Promise<boolean> => {
      const lines = (await screen(local)).split('\n')
      const at = lines.findLastIndex(l => /▌ Channel tether-ronda\b/.test(l))
      return at >= 0 && lines.slice(at + 1).some(l => /^\s*● \S/.test(l))
    }
    await waitFor('the reply under the ronda channel header', answered, local, 240_000)
    await waitFor('idle again', async () => (await stateOf(local))?.turn !== 'busy', local)
    await sleep(2000)
    await shot('d1b')
    assert.ok((await screen(local)).includes(DRAFT), 'the draft is still in the box')
    // What the daemon and the bench session kept of this turn (the Soul may run `patrol --off` on its own).
    const sessions = join(ser, '.soul', 'profiles', 'ana-teste', 'sessions')
    const kept = existsSync(sessions) ? readdirSync(sessions, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.jsonl'))
      .flatMap(f => readFileSync(join(sessions, f), 'utf8').split('\n')).filter(l => /patrol|Ronda desligada/.test(l) && /tool_use|tool_result/.test(l)).map(l => l.slice(0, 1500)) : []
    t.diagnostic(`ronda after the turn: ${JSON.stringify((await stateOf(local))?.ronda ?? null)}`)
    t.diagnostic(`daemon ronda lines:\n${daemonLog().split('\n').filter(l => /ronda|asker|refus/i.test(l)).join('\n')}`)
    t.diagnostic(`session tool lines:\n${kept.join('\n')}`)
    await client.request({ t: 'ronda-off', slotId: local, force: true })
    await client.request({ t: 'stop', slotId: local })

    // ---- d2a: a terminal with no agent ----
    await p.keyboard.press('Control+Shift+N')
    await sleep(800)
    const shell = await create({ t: 'create', kind: 'shell', cwd: ser, name: 'terminal', start: true, desk: 'desk-2' })
    await waitFor('the shell prompt', async () => /PS .*>/.test(await screen(shell)), shell, 60_000)
    await focusPane(shell)
    const run = async (command: string, times: number): Promise<void> => {
      await focusPane(shell)
      await p.keyboard.type(command, { delay: 10 })
      await p.keyboard.press('Enter')
      await waitFor('the refusal', async () => (await screen(shell)).replace(/\n/g, '').split('Ronda indisponível neste painel').length - 1 >= times, shell, 60_000)
      await sleep(1500)
    }
    await run('node "$env:TETHER_CLI" patrol 1m', 1)
    await shot('d2a')

    // ---- d2b: a remote Soul (nothing listens at the address), beside the shell that asks ----
    const remote = await create({ t: 'create', kind: 'soul', cwd: ser, name: 'soul remoto', args: ['-H', 'http://localhost:1'], start: false, desk: 'desk-2' })
    const box = (await p.locator(`.tether-tab[data-slot="${remote}"]`).boundingBox())!
    const view = p.viewportSize() ?? await p.evaluate(() => ({ width: (globalThis as any).innerWidth as number, height: (globalThis as any).innerHeight as number }))
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await p.mouse.down()
    await p.mouse.move(view.width - 120, view.height / 2, { steps: 25 })
    await p.mouse.up()
    await sleep(1500)
    split = true
    await focusPane(shell)
    await p.keyboard.type('clear', { delay: 10 })
    await p.keyboard.press('Enter')
    await sleep(1000)
    await run(`node "$env:TETHER_CLI" patrol 1m --slot ${remote}`, 1)
    await shot('d2b')
    t.diagnostic(`shell screen:\n${await screen(shell)}`)
  } catch (e) {
    if (page) await page.screenshot({ path: join(shots, 'falha.png') }).catch(() => undefined)
    throw e
  } finally {
    try {
      for (const s of (await client?.request({ t: 'list' }))?.slots ?? []) if ((s as any).pid) await client!.request({ t: 'stop', slotId: (s as any).slotId }).catch(() => undefined)
      await sleep(3000)
    } catch { /* daemon gone */ }
    try { client?.close() } catch { /* gone */ }
    if (app) await killElectron(app, root).catch(e => console.error(e))
    for (const d of daemons) await killOwned(d, { tree: true }).catch(e => console.error(e))
    await stopPtyd(home).catch(e => console.error(e))
    for (const dir of [home, bench]) {
      for (let i = 0; i < 5; i++) { try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) } }
    }
  }
})
