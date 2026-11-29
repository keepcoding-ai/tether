// The person's switch of computer use (extensions/computer/serve-toggle.ts) against the real app (hidden window, private home
// and pipe, its own tetherd), one inert "soul" agent and no screen touched. The daemon request `setServe` (what the tab menu's
// item and the palette's pair send) writes the slot's own `ext.computer.serve`: the slot mirrors it, the tab's emblem follows
// both ways, and a shell is refused. NOT RUN in the session that wrote it (it opens a window).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, FAKE_SOUL_CMD, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    slots(): SlotState[]
    openSlot(id: string): Promise<void>
    computerEmblems(): string[]
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState; message?: string; result?: unknown }> }
}

const pipe = `\\\\.\\pipe\\tether-cuserve-${process.pid}`

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('computer serve: setServe writes the slot ext and the emblem follows', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cuserve-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env = cleanEnv()
    for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_SOUL_CMD: FAKE_SOUL_CMD, TETHER_DAEMON_START_TIMEOUT_MS: '90000' })
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const win: Page = await app.firstWindow()
    win.setDefaultTimeout(10_000)
    await win.waitForSelector('#conn.on', { timeout: 120_000 })
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    const open = (kind: string, name: string): Promise<string> => win.evaluate(async ([k, n, cwd]) => {
      const r = await window.tether.request({ t: 'create', kind: k, cwd, name: n, start: true })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, [kind, name, home] as const)
    const setServe = (slotId: string, on: unknown) => win.evaluate(([s, o]) => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'setServe', args: { slotId: s, on: o } }), [slotId, on] as const)
    const slotExt = async (id: string) => (await win.evaluate(() => window.__tether.slots())).find(s => s.slotId === id)?.ext
    const emblems = (): Promise<string[]> => win.evaluate(() => window.__tether.computerEmblems())

    const agent = await open('soul', 'Sonda')
    await until('Sonda runs', async () => (await win.evaluate(() => window.__tether.slots())).find(s => s.slotId === agent)?.status === 'running', 20_000)
    assert.ok(!(await emblems()).includes(agent), 'off to begin with')

    assert.notEqual((await setServe(agent, true)).t, 'error')
    await until('the slot mirrors serve=true', async () => (await slotExt(agent))?.computer?.serve === true)
    await until('the emblem is on', async () => (await emblems()).includes(agent))

    assert.notEqual((await setServe(agent, false)).t, 'error')
    await until('the slot mirrors serve=false', async () => (await slotExt(agent))?.computer?.serve === false)
    await until('the emblem is off', async () => !(await emblems()).includes(agent))

    assert.equal((await setServe(agent, 'sim')).t, 'error', 'a non-boolean is refused')
    const shell = await open('shell', 'Casca')
    assert.equal((await setServe(shell, true)).t, 'error', 'a shell has no computer use')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
