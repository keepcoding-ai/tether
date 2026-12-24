// Screenshots of a local Soul turning its ronda off with the tool patrol_off (#50), hidden window on a private home/pipe with a
// REAL bench Soul:
//   d3a: the ronda on (tab mark), before the first nudge;
//   d3b: after the Soul called patrol_off: no ronda in the slot, the mark gone;
//   d3c: observation only (no assert): the same without --yolo, in the Soul's default permission mode.
// TETHER_E2E_SHOTS picks the folder. Env: E4S_SOUL_BIN (soul-cli bin).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

test('ronda shots: a local Soul turns its ronda off with patrol_off; the default permission mode', { timeout: 900_000, skip }, async (t) => {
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
    // ---- d3a / d3b: the Soul turns the ronda off by itself with patrol_off ----
    const NUDGE = 'Não há trabalho pendente nesta bancada: desligue a ronda pela ferramenta patrol_off.'
    const base = ['-g', '--model', 'cheap', '--effort', 'low', '-P', 'ana-teste', '--strategy', 'economy']
    const start = async (name: string, extra: string[]): Promise<string> => {
      const slotId = await create({ t: 'create', kind: 'soul', cwd: ser, name, args: [...base, ...extra], start: true })
      await waitFor('the Soul listening on the ronda channel', () => daemonLog().includes(`slot ${slotId}: ronda channel listening`), slotId)
      await sleep(4000)
      await waitFor('the Soul idle', async () => (await stateOf(slotId))?.turn !== 'busy', slotId)
      await p.evaluate(i => window.__tether.activate(i), slotId)
      return slotId
    }
    const yolo = await start('soul ronda', ['--yolo'])
    const on = await client.request({ t: 'ronda-set', slotId: yolo, interval: '20s', nudge: NUDGE })
    assert.equal(on.ronda?.channel, 'listening')
    await p.locator('.ronda-mark').first().waitFor()
    await sleep(1500)
    assert.ok(!daemonLog().includes(`slot ${yolo}: ronda sent through the channel`), 'the first shot is before the nudge')
    await shot('d3a')
    await waitFor('the ronda off in the slot', async () => { const st = await stateOf(yolo); return st && !st.ronda }, yolo, 240_000)
    await waitFor('idle again', async () => (await stateOf(yolo))?.turn !== 'busy', yolo)
    await p.locator('.ronda-mark').first().waitFor({ state: 'detached' })
    await sleep(2000)
    await shot('d3b')
    await waitFor('the ronda off in the daemon log', () => new RegExp(`slot ${yolo}: ronda off\\b`).test(daemonLog()), yolo, 30_000)
    t.diagnostic(`yolo screen:\n${await screen(yolo)}`)
    await client.request({ t: 'stop', slotId: yolo })

    // ---- d3c: observation only, the Soul's default permission mode (no --yolo) ----
    try {
      const plain = await start('soul modo padrao', [])
      await client.request({ t: 'ronda-set', slotId: plain, interval: '10s', nudge: NUDGE })
      await waitFor('the nudge', () => daemonLog().includes(`slot ${plain}: ronda sent through the channel`), plain, 90_000)
      await waitFor('a question or the ronda off', async () => { const st = await stateOf(plain); return !st?.ronda || st.attention === 'waiting' || /patrol_off[\s\S]*(Yes|Sim|allow|proceed|permit)/i.test(await screen(plain)) }, plain, 180_000)
      await sleep(4000)
      const st = await stateOf(plain)
      await shot('d3c')
      t.diagnostic(`default mode: ronda ${st?.ronda ? 'on' : 'off'}, turn ${st?.turn}, attention ${st?.attention}\n${await screen(plain)}`)
      await client.request({ t: 'ronda-off', slotId: plain, force: true }).catch(() => undefined)
    } catch (e) {
      await shot('d3c').catch(() => undefined)
      t.diagnostic(`default mode observation incomplete: ${(e as Error).message}`)
    }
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
