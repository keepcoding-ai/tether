// M4 of the management pads, Computador, against the real app (hidden window, private home and pipe, its own tetherd). Two
// sessions of an inert agent "Sonda" written into the test home before the app opens (no tool call runs, nobody touches the
// screen): one closed on an error (the control went back after a failed click), one of 8 actions: three captures of the
// agent in a row, then five clicks each with the record's own capture after it (its point on the screen), the third failed.
//   1. the list: the bar's context "ninguém usando", no live card, the requests strip with the error that stopped Sonda, and
//      that session (the control went back) still on the list as abandoned: ✕ and ▶ in its bar, the first one in the Fechados;
//   2. the session's replay by "Ver" in the closed view: the trail names it, Carrossel with the side arrows, the three captures
//      as one step ("3 capturas da tela"); → and › step, the click's point is marked on the image, the failed one in red;
//   3. ▶ plays (Tocando): the arrows hide, the steps advance by themselves at 4×, it ends back in Carrossel; ❚❚ pauses;
//   4. a click on the step list jumps there and goes back to Carrossel.
// Shots (list, replay carousel, replay playing) go to TETHER_PAD_SHOTS (default C:/atrium/.tmp/gp-m4-shots when it exists).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions, writeShots } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, FAKE_SOUL_CMD, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    slots(): SlotState[]
    openSlot(id: string): Promise<void>
    computerPad(reset?: boolean): PadTestView | undefined
    computerPadOpen(): void
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState; result?: unknown }> }
}

const pipe = `\\\\.\\pipe\\tether-cupad-m4-${process.pid}`
const PAD = '[data-pad="computer.control"]'
const SHOTS = process.env.TETHER_PAD_SHOTS ?? 'C:/atrium/.tmp/gp-m4-shots'

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(100)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

async function launch(home: string): Promise<{ app: ElectronApplication; win: Page }> {
  const env = cleanEnv()
  for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_SOUL_CMD = FAKE_SOUL_CMD
  env.TETHER_DAEMON_START_TIMEOUT_MS = '90000'
  delete env.NODE_TEST_CONTEXT
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const win = await app.firstWindow()
  win.setDefaultTimeout(10_000)
  win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  try { await win.waitForSelector('#conn.on', { timeout: 30_000 }) } catch (e) { await killElectron(app, root).catch(() => {}); throw e }
  return { app, win }
}

test('computer pad M4: "Agora" in the bar, the stopped error as a request, the replay in Carrossel and Tocando', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cupad-m4-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    // A first run makes the agent (its slot id is the daemon's), then goes: the daemon reads the seeded sessions when it starts again.
    ;({ app, win } = await launch(home))
    const first = await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' })
    daemons.push(first)
    const sonda = await win.evaluate(async h => {
      const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: h, name: 'Sonda', start: true })
      await window.__tether.openSlot(r.slot!.slotId)
      return r.slot!.slotId
    }, home)
    await until('Sonda runs', async () => (await win.evaluate(() => window.__tether.slots())).some(s => s.status === 'running'), 20_000)
    await killElectron(app, root)
    app = undefined
    await killOwned(first, { tree: true })
    for (let i = 0; i < 20 && pidAlive(first.pid); i++) await sleep(500)

    const t0 = Date.now() - 2 * 3_600_000
    const seeded = seedSessions(home, [
      { slotId: sonda, name: 'Sonda', startedAt: t0, actions: 8, shotsAt: [0, 1, 2], autoAt: [3, 4, 5, 6, 7], failAt: [5] },
      { slotId: sonda, name: 'Sonda', startedAt: t0 - 3_600_000, actions: 2, autoAt: [1], failAt: [1], closedBy: 'idle', lastError: '"Salvar" não encontrado' },
    ])
    ;({ app, win } = await launch(home))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    // A screen-like picture: a light window on a dark desktop (320 x 180), the same for every capture.
    const jpeg = await app.evaluate(({ nativeImage }) => {
      const w = 320, h = 180, buf = Buffer.alloc(w * h * 4)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const inWin = x > 30 && x < 290 && y > 20 && y < 160, bar = inWin && y < 34
        const v = bar ? 210 : inWin ? 243 : 28
        const o = (y * w + x) * 4
        buf[o] = v; buf[o + 1] = v; buf[o + 2] = inWin ? v : 34; buf[o + 3] = 255
      }
      return nativeImage.createFromBitmap(buf, { width: w, height: h }).toJPEG(80).toString('base64')
    })
    writeShots(home, seeded, jpeg)
    const pad = async (): Promise<PadTestView> => (await win.evaluate(() => window.__tether.computerPad()))!
    const shot = async (name: string): Promise<void> => {
      mkdirSync(SHOTS, { recursive: true })
      await sleep(400)
      const b64 = await app!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(b64, 'base64'))
    }

    // ---- 1. the list: the bar's context, no card, the stopped error in the strip ----
    await win.evaluate(() => window.__tether.computerPadOpen())
    let v = await until('the list with its strip', async () => { const x = await pad(); return x?.view.closed === 1 && x.strip !== '' && x.context === 'ninguém usando' ? x : undefined }, 30_000)
    assert.equal(v.context, 'ninguém usando')
    assert.match((await win.textContent(`${PAD} .pad-head .pad-context`)) ?? '', /ninguém usando/, 'in the bar')
    assert.equal(v.live, null, 'no card while no agent holds the mouse')
    assert.match(v.strip, /1 pedido · 1 erro parado/)
    const ended = v.rows.filter(r => r.kind === 'item')
    assert.deepEqual(ended.map(r => [r.use, r.bar]), [['abandoned', 'resource.close,computer.replay,more']], 'the one that ended by itself: abandoned, ✕ and ▶')
    assert.equal(ended[0]!.actions, '2 ações')
    assert.equal(ended[0]!.failures, '1 falha')
    await shot('list')

    // ---- 2. the replay by "Ver": Carrossel ----
    await win.locator(`${PAD} .rpad-foot-label`).click()
    await until('the closed view', async () => (await pad()).view.closedRows === 1)
    const key = `c:${seeded[0]!.id}`
    await win.hover(`${PAD} .rpad-row[data-key="${key}"]`)
    await win.locator(`${PAD} .rpad-row[data-key="${key}"] [data-act="view"]`).click()
    v = await until('the replay', async () => { const x = await pad(); return x.view.mode === 'detail' && x.replay && !x.replay.loading && x.replay.frameLoaded && x.replay.listRows > 0 ? x : undefined })
    let r = v.replay!
    assert.ok(v.view.crumb, 'the trail names the session')
    assert.deepEqual([r.count, r.entries, r.step, r.position, r.mode, r.arrows, r.words, r.mark], [6, 8, 0, '1/6', 'carousel', true, '3 capturas da tela', null])
    await win.keyboard.press('ArrowRight')
    r = (await until('→', async () => { const x = await pad(); return x.replay?.step === 1 && x.replay.frameLoaded ? x : undefined })).replay!
    assert.equal(r.words, 'Clicou')
    assert.match(r.result, /^ok · /)
    assert.ok(r.mark && !r.mark.failed && Math.abs(r.mark.left - (650 / 1920) * 100) < 0.1, `the click's point on the image: ${JSON.stringify(r.mark)}`)
    assert.equal(r.current, 1, 'the list follows')
    await shot('replay-carousel')
    await win.locator(`${PAD} .cu-rp-next`).click()
    await until('›', async () => (await pad()).replay?.step === 2)
    await win.locator(`${PAD} .cu-rp-next`).click()
    r = (await until('the failed click', async () => { const x = await pad(); return x.replay?.step === 3 ? x : undefined })).replay!
    assert.deepEqual([r.outcome, r.result, r.mark?.failed], ['failed', 'falhou: janela sumiu', true])
    await shot('replay-failed')

    // ---- 3. Tocando: ▶ at 4×, the arrows hide, it advances alone and ends in Carrossel; ❚❚ pauses ----
    await win.locator(`${PAD} .cu-rp-speed`).click()
    await win.locator(`${PAD} .cu-rp-speed`).click()
    assert.equal((await pad()).replay!.speed, '4×')
    await win.locator(`${PAD} .cu-rp-prev`).click()
    await win.locator(`${PAD} .cu-rp-prev`).click()
    await win.locator(`${PAD} .cu-rp-prev`).click()
    await until('back at the start', async () => (await pad()).replay?.step === 0)
    await win.locator(`${PAD} .cu-rp-play`).click()
    r = (await until('playing', async () => { const x = await pad(); return x.replay?.mode === 'playing' ? x : undefined })).replay!
    assert.equal(r.arrows, false, 'the side arrows hide')
    await shot('replay-playing')
    r = (await until('advanced alone', async () => { const x = await pad(); return (x.replay?.step ?? 0) >= 2 ? x : undefined }, 5000)).replay!
    r = (await until('the end, back in Carrossel', async () => { const x = await pad(); return x.replay?.mode === 'carousel' ? x : undefined }, 8000)).replay!
    assert.deepEqual([r.step, r.arrows, r.progress], [5, true, 100])
    await win.locator(`${PAD} .cu-rp-play`).click()
    await until('playing from the start', async () => { const x = await pad(); return x.replay?.mode === 'playing' && x.replay.step < 5 })
    await win.locator(`${PAD} .cu-rp-play`).click()
    r = (await until('paused', async () => { const x = await pad(); return x.replay?.mode === 'carousel' ? x : undefined })).replay!
    const pausedAt = r.step
    await sleep(700)
    assert.equal((await pad()).replay!.step, pausedAt, 'paused: it stays')

    // ---- 4. a click on the list jumps and stays in Carrossel ----
    await win.locator(`${PAD} .cu-rp-play`).click()
    await until('playing again', async () => (await pad()).replay?.mode === 'playing')
    await win.locator(`${PAD} .cu-rp-row[data-step="4"]`).click()
    r = (await until('the list click', async () => { const x = await pad(); return x.replay?.step === 4 ? x : undefined })).replay!
    assert.deepEqual([r.mode, r.current, r.words], ['carousel', 4, 'Clicou'])
    await win.keyboard.press('Escape')
    await until('back in the closed view', async () => (await pad()).view.mode === 'closed')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
