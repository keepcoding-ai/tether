// E2E bench of the pad "Computador" on the resources mold (extensions/computer/pad.ts), against the real app (hidden window,
// private home and pipe, its own tetherd): 300 sessions of 30 actions (6 agents × 50, written into the home before the app
// opens, each with two screens). Seeded sessions are closed ones: the list shows only what is open (none), and the 300 live
// in the closed view (the footer's "Fechados"), a virtual list of its own. The checks are COUNTS per gesture, independent
// of the machine:
//   A. the closed view: rows in its DOM ≤ 2 × the rows its viewport shows, at the top, the middle and the end, each with its
//      "Ver" and ✕;
//   B. the closed view asks the daemon for no screen (its rows carry none), however far it is scrolled;
//   C. the replay of a session of 30 actions (its row's "Ver") holds a window of its action list, and asks one screen per
//      step shown; Esc goes back to the closed view where it was.
// Times (the pad's first fill, the gestures) are printed, never asserted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { PadTestView } from '../../extensions/computer/pad.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions, writeShots } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, electronPath, mainPath, pidAlive, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    computerPad(reset?: boolean): PadTestView | undefined
    computerPadOpen(): void
    computerPadExpand(owner: string): void
  }
}

const pipe = `\\\\.\\pipe\\tether-perf-cupad-${process.pid}`
const PAD = '[data-pad="computer.control"]'

const AGENTS = 6, PER_AGENT = 50, ACTIONS = 30

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(100)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('perf: the Computador pad with 300 sessions keeps the DOM and the screens to the rows in view', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-cupad-'))
  const now = Date.now()
  const seeded = seedSessions(home, Array.from({ length: AGENTS * PER_AGENT }, (_, i) => ({
    slotId: `bench-${i % AGENTS}`, name: `Agente ${i % AGENTS}`, startedAt: now - (i + 1) * 3_600_000, actions: ACTIONS, failAt: [7], shotsAt: [0, ACTIONS - 1],
  })))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env = cleanEnv()
    for (const k of Object.keys(env)) if (k.startsWith('TETHER_')) delete env[k]
    Object.assign(env, { TETHER_PIPE: pipe, TETHER_HOME: home, TETHER_E2E_HIDDEN: '1', TETHER_DAEMON_START_TIMEOUT_MS: '90000' })
    delete env.NODE_TEST_CONTEXT
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const win: Page = await app.firstWindow()
    win.setDefaultTimeout(10_000)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await win.waitForSelector('#conn.on', { timeout: 30_000 })
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const jpeg = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(16 * 9 * 4, 180), { width: 16, height: 9 }).toJPEG(80).toString('base64'))
    writeShots(home, seeded, jpeg)
    const pad = async (reset = false): Promise<PadTestView> => (await win.evaluate(r => window.__tether.computerPad(r), reset))!

    const CLOSED = `${PAD} .rpad-closed .rpad-scroller`
    let t0 = Date.now()
    await win.evaluate(() => window.__tether.computerPadOpen())
    let v = await until('300 sessions in the closed ones', async () => { const x = await pad(); return x && x.view.closed === AGENTS * PER_AGENT && x.view.footer.startsWith('Fechados') ? x : undefined })
    console.log(`pad filled in ${Date.now() - t0} ms: "${v.view.header}", footer "${v.view.footer}"`)
    assert.match(v.view.footer, /^Fechados 300 /)
    assert.equal(v.view.closedRows, 0, 'the closed view draws nothing until it is opened')
    assert.equal(v.shots.requests, 0, 'no screen asked for the list')

    // ---- A and B. the closed view: the DOM holds the rows in view, and asks no screen ----
    await pad(true)
    t0 = Date.now()
    await win.locator(`${PAD} .rpad-foot-label`).click()
    v = await until('the closed view', async () => { const x = await pad(); return x.view.mode === 'closed' && x.view.closedRows > 0 ? x : undefined })
    console.log(`closed view open in ${Date.now() - t0} ms`)
    const total = AGENTS * PER_AGENT
    const check = async (x: PadTestView, where: string): Promise<void> => {
      console.log(`${where}: ${x.view.closedRows} rows in the closed view's DOM, ${x.view.closedVisible} visible, of ${total}; ${x.shots.requests} screens asked`)
      assert.ok(x.view.closedVisible > 0, `${where}: the viewport shows rows`)
      assert.ok(x.view.closedRows <= 2 * x.view.closedVisible, `${where}: ${x.view.closedRows} rows in the DOM for ${x.view.closedVisible} visible`)
      const dom = await win.locator(`${CLOSED} .rpad-row`).count()
      assert.ok(dom <= 2 * x.view.closedVisible, `${where}: the document holds ${dom} rows`)
      assert.equal(x.shots.requests, 0, `${where}: the closed view asks no screen`)
      const acts = await win.evaluate(sel => [...document.querySelectorAll<HTMLElement>(`${sel} .rpad-row`)].map(r => [...r.querySelectorAll<HTMLElement>('button[data-act]')].map(b => b.dataset.act).join(',')), CLOSED)
      assert.ok(acts.length > 0 && acts.every(a => a === 'view,reopen,remove'), `${where}: every closed row has Ver, ↺ and ✕ (${JSON.stringify(acts.slice(0, 3))})`)
    }
    await sleep(300)
    await check(await pad(), 'top')
    for (const where of ['middle', 'end'] as const) {
      const before = v.view.closedScrollTop
      await win.evaluate(a => {
        const s = document.querySelector<HTMLElement>(a.sel)!
        s.scrollTop = a.where === 'end' ? s.scrollHeight : Math.round(s.scrollHeight / 2)
      }, { sel: CLOSED, where })
      v = await until(`scrolled to the ${where}`, async () => { const x = await pad(); return x.view.closedScrollTop > before && x.view.closedRows > 0 ? x : undefined })
      await sleep(300)
      v = await pad()
      await check(v, where)
    }

    // ---- C. the replay of one session, by its row's "Ver" ----
    const scrolled = v.view.closedScrollTop
    const key = await win.evaluate(sel => {
      const s = document.querySelector<HTMLElement>(sel)!
      return [...s.querySelectorAll<HTMLElement>('.rpad-row')].find(r => { const y = Number(/translateY\((-?\d+(?:\.\d+)?)px\)/.exec(r.style.transform)?.[1] ?? -1e9); return y >= s.scrollTop && y + 44 <= s.scrollTop + s.clientHeight })?.dataset.key ?? ''
    }, CLOSED)
    assert.ok(key, 'a closed row in view')
    await pad(true)
    t0 = Date.now()
    await win.hover(`${CLOSED} .rpad-row[data-key="${key}"]`)
    await win.locator(`${CLOSED} .rpad-row[data-key="${key}"] [data-act="view"]`).click()
    v = await until('the replay', async () => { const x = await pad(); return x.view.mode === 'detail' && x.replay && !x.replay.loading && x.replay.frameLoaded && x.replay.listRows > 0 ? x : undefined })
    console.log(`replay of ${v.replay!.count} actions open in ${Date.now() - t0} ms, ${v.replay!.listRows} action rows in the DOM`)
    assert.equal(v.replay!.count, ACTIONS)
    assert.ok(v.replay!.listRows < ACTIONS, `the action list holds ${v.replay!.listRows} rows of ${ACTIONS}`)
    await pad(true)
    for (let i = 0; i < ACTIONS - 1; i++) await win.keyboard.press('ArrowRight')
    v = await until('the last step', async () => { const x = await pad(); return x.replay?.step === ACTIONS - 1 && x.replay.frameLoaded ? x : undefined })
    console.log(`${ACTIONS - 1} steps: ${v.shots.requests} screens asked`)
    assert.ok(v.shots.requests <= 1, `stepping through asks a screen only when it changes (${v.shots.requests})`)
    await win.keyboard.press('Escape')
    v = await until('back in the closed view', async () => { const x = await pad(); return x.view.mode === 'closed' ? x : undefined })
    assert.ok(Math.abs(v.view.closedScrollTop - scrolled) <= 1, `where it was (${v.view.closedScrollTop} vs ${scrolled})`)
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
