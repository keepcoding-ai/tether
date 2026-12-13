// The pad "Computador" on the resources mold (extensions/computer/pad.ts, replay.ts) against the real app (hidden window,
// private home and pipe, its own tetherd). Two inert "soul" agents, Sonda and Outra, and the sessions of Sonda (40, each of 25
// actions with three screens, a refusal and a failure) and of an agent no longer in the tether ("Antigo", 2 sessions) written
// into the test home before the app opens (nobody touches the screen, the mouse or the keyboard: no tool call runs):
//   1. on top, the state "Com os agentes", the global shortcut's line and "Pausar" on the header; nothing open (every seeded
//      session is closed), the footer "Fechados 43";
//   2. the closed view (trail "Fechados"): a row per session, newest first, whose it was and how long it took;
//   3. a session in the middle of the closed view opens its replay by "Ver": the trail names it; the first action and its
//      screen, "›" and "‹", the arrow keys, End, a click on the action list, the caption of a failure; "Exportar sessão" from
//      the replay; Esc goes back to the closed view with the scroll where it was;
//   4. (the row's "Exportar" belongs to open sessions, which a seeded home cannot have);
//   5. a closed row's ✕ takes one of Antigo's sessions out; the earlier session (lines before sessions existed) is listed,
//      marked, and its replay opens;
//   6. "Pausar" and "Retomar" from the header, and main's "pause" (the frame's "Parar", the shortcut) through the renderer;
//   7. no frame window ever appears (no agent holds the turn).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    activeId(): string | undefined
    openSlot(id: string): Promise<void>
    computerPad(reset?: boolean): PadTestView | undefined
    computerPadOpen(): void
    computerPadExpand(owner: string): void
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState; result?: unknown }> }
}

const pipe = `\\\\.\\pipe\\tether-cupad-${process.pid}`
const PAD = '[data-pad="computer.control"]'
const CLOSED = `${PAD} .rpad-closed > .rpad-scroller`
const ANTIGO = 'antigo-cu'

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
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

test('computer pad: sessions by agent, the replay, export, release and the Lixeira, pause and resume', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-cupad-'))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    // A first run makes the two inert agents (their slot ids are the daemon's), then goes: the daemon reads the sessions
    // written for them when it starts again.
    ;({ app, win } = await launch(home))
    const first = await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' })
    daemons.push(first)
    const ids: string[] = []
    for (const name of ['Sonda', 'Outra']) {
      ids.push(await win.evaluate(async a => {
        const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: a.home, name: a.name, start: true })
        await window.__tether.openSlot(r.slot!.slotId)
        return r.slot!.slotId
      }, { home, name }))
    }
    const [sondaId, outraId] = ids as [string, string]
    await until('both run', async () => (await win.evaluate(() => window.__tether.slots())).filter(s => s.status === 'running').length === 2, 20_000)
    await killElectron(app, root)
    app = undefined
    await killOwned(first, { tree: true })
    for (let i = 0; i < 20 && pidAlive(first.pid); i++) await sleep(500)

    const HOUR = 3_600_000
    const t0 = Date.now() - 2 * HOUR
    const seeded = seedSessions(home, [
      ...Array.from({ length: 40 }, (_, i) => ({ slotId: sondaId, name: 'Sonda', startedAt: t0 - i * HOUR, actions: 25, refusedAt: [5], failAt: [23], shotsAt: [0, 10, 24] })),
      { slotId: ANTIGO, name: 'Antigo', startedAt: t0 - 3 * HOUR, actions: 3 },
      { slotId: ANTIGO, name: 'Antigo', startedAt: t0 - 4 * HOUR, actions: 2 },
    ])
    // Three actions of Sonda recorded before sessions existed (no `session`), older than its sessions: an earlier session.
    const logFile = join(home, 'computer', 'log', `${sondaId}.jsonl`)
    const old = t0 - 50 * HOUR
    const legacy = [0, 1, 2].map(i => JSON.stringify({ at: old + i * 60_000, tool: 'ComputerClick', args: { x: i }, ok: i !== 1, result: i === 1 ? 'antes' : `velho ${i}`, ms: 5, control: 'agent' }))
    writeFileSync(logFile, `${legacy.join('\n')}\n${readFileSync(logFile, 'utf8')}`)
    ;({ app, win } = await launch(home))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const windows = (): Promise<number> => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    const pad = async (reset = false): Promise<PadTestView> => (await win.evaluate(r => window.__tether.computerPad(r), reset))!
    const status = async (): Promise<{ control: string }> => {
      const r = await win.evaluate(() => window.tether.request({ t: 'ext-request', ext: 'computer', name: 'status' }))
      return r.result as { control: string }
    }
    const jpeg = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(16 * 9 * 4, 200), { width: 16, height: 9 }).toJPEG(80).toString('base64'))
    writeShots(home, seeded, jpeg)
    // The person's "open" would launch the system's browser: main's shell answers "opened" without opening anything.
    const stubbed = await app.evaluate(({ shell }) => {
      try { Object.defineProperty(shell, 'openPath', { value: async () => '', configurable: true, writable: true }) } catch { return false }
      return shell.openPath('x').then(r => r === '')
    })
    await until('both back', async () => (await win.evaluate(() => window.__tether.slots())).length === 2, 20_000)
    await win.evaluate(id => window.__tether.openSlot(id), outraId)
    await until('Outra is the active pane', async () => (await win.evaluate(() => window.__tether.activeId())) === outraId)

    // ---- 1. the state, the shortcut, nothing open, the closed footer ----
    await win.evaluate(() => window.__tether.computerPadOpen())
    let v = await until('the sessions behind the footer', async () => { const x = await pad(); return x?.mode === 'agent' && x.view.closed === 43 && x.view.footer !== '' ? x : undefined }, 30_000)
    assert.equal(v.mode, 'agent')
    assert.equal(v.label, 'Com os agentes')
    assert.ok(v.hint !== '', 'the shortcut line')
    assert.deepEqual(v.header, ['Pausar'])
    assert.equal(v.empty, false)
    assert.equal(v.rows.length, 0, 'nothing open: no group in the list')
    assert.equal(v.view.footer, 'Fechados 43 · somem em 30 dias')

    // ---- 2. the closed view ----
    await win.locator(`${PAD} .rpad-foot-label`).click()
    v = await until('the closed view', async () => { const x = await pad(); return x.view.mode === 'closed' && x.view.closedRows > 3 ? x : undefined })
    assert.equal(await win.textContent(`${PAD} .pad-head .pad-crumb-item`), 'Fechados')
    const firstKey = await win.evaluate(sel => [...document.querySelectorAll<HTMLElement>(`${sel} .rpad-closed .rpad-row`)].sort((x, y) => Number(/translateY\((\d+)px\)/.exec(x.style.transform)?.[1]) - Number(/translateY\((\d+)px\)/.exec(y.style.transform)?.[1]))[0]!.dataset.key, PAD)
    assert.equal(firstKey, `c:${seeded[0]!.id}`, 'newest first')
    assert.match((await win.textContent(`${PAD} .rpad-row[data-key="${firstKey}"] .rpad-sub`)) ?? '', /^Sonda · 25 ações · 2 falhas · (?:< 1|\d+|\d+ h \d+) min · fechou ao terminar · /, 'whose, what it did, why, when')

    // ---- 3. the replay of a session in the middle of the closed view, and back ----
    await win.evaluate(sel => { document.querySelector<HTMLElement>(sel)!.scrollTop = 600 }, CLOSED)
    await until('scrolled', async () => (await win.evaluate(sel => document.querySelector<HTMLElement>(sel)!.scrollTop, CLOSED)) === 600)
    await sleep(300)
    // The first session row fully below the scroll's top: the one the person would click.
    const inView = await win.evaluate(sel => {
      const s = document.querySelector<HTMLElement>(sel)!
      const top = s.scrollTop
      const rows = [...s.querySelectorAll<HTMLElement>('.rpad-row')].map(r => ({ key: r.dataset.key!, y: Number(/translateY\((\d+)px\)/.exec(r.style.transform)?.[1] ?? -1) }))
      return rows.filter(r => r.y >= top).sort((a, b) => a.y - b.y)[0]!.key
    }, CLOSED)
    assert.ok(inView.startsWith('c:'))
    const openId = inView.slice(2)
    const session = seeded.find(s => s.id === openId)!
    await win.hover(`${PAD} .rpad-row[data-key="${inView}"]`)
    await win.locator(`${PAD} .rpad-row[data-key="${inView}"] [data-act="view"]`).click()
    v = await until('the replay at its first action', async () => { const x = await pad(); return x.view.mode === 'detail' && x.replay && !x.replay.loading && x.replay.frameLoaded && x.replay.listRows > 0 ? x : undefined })
    // The trail names the session by its agent and when it started ("Sonda · 03:27"), the row title likewise (with the date when it started on another day).
    const started = /(?:\d\d\/\d\d )?\d\d:\d\d$/.exec((await win.textContent(`${PAD} .rpad-row[data-key="${inView}"] .rpad-title`)) ?? '')?.[0]
    assert.ok(started, 'the row names the session by when it started')
    assert.equal(v.view.crumb, `Sonda · ${started}`, 'the trail names the session: the agent and when it started')
    let r = v.replay!
    assert.deepEqual([r.count, r.step, r.position, r.frame, r.words], [25, 0, '1/25', session.shots[0], 'Capturou a tela'])
    assert.ok(r.listRows > 0 && r.listRows < 25, `the action list holds ${r.listRows} rows`)
    await win.locator(`${PAD} .cu-rp-next`).click()
    r = (await until('next', async () => { const x = await pad(); return x.replay?.step === 1 ? x : undefined })).replay!
    assert.deepEqual([r.frame, r.words, r.result], [session.shots[0], 'Clicou', 'ok · 41 ms'])
    await win.keyboard.press('ArrowRight')
    await until('→', async () => (await pad()).replay?.step === 2)
    await win.locator(`${PAD} .cu-rp-prev`).click()
    await until('prev', async () => (await pad()).replay?.step === 1)
    await win.keyboard.press('ArrowLeft')
    await until('←', async () => (await pad()).replay?.step === 0)
    await win.keyboard.press('End')
    r = (await until('End', async () => { const x = await pad(); return x.replay?.step === 24 && x.replay.frameLoaded && x.replay.current === 24 ? x : undefined })).replay!
    assert.deepEqual([r.frame, r.current], [session.shots[2], 24])
    await win.locator(`${PAD} .cu-rp-row[data-step="23"]`).click()
    r = (await until('a click on the list', async () => { const x = await pad(); return x.replay?.step === 23 ? x : undefined })).replay!
    assert.deepEqual([r.outcome, r.result, r.frame], ['failed', 'falhou: janela sumiu', session.shots[1]])
    // The progress bar jumps: the list follows, its row 5 comes into view.
    const barBox = (await win.locator(`${PAD} .cu-rp-bar`).boundingBox())!
    await win.locator(`${PAD} .cu-rp-bar`).click({ position: { x: barBox.width * (5.5 / 25), y: barBox.height / 2 } })
    r = (await until('a refusal, by the progress bar', async () => { const x = await pad(); return x.replay?.step === 5 && x.replay.current === 5 ? x : undefined })).replay!
    assert.deepEqual([r.outcome, r.result], ['refused', 'recusada: estava pausado'])
    if (stubbed) {
      await win.locator(`${PAD} .cu-rp-export`).click()
      v = await until('exported from the replay', async () => { const x = await pad(); return /^Sessão exportada/.test(x.exportLine) ? x : undefined })
      console.log(`export: ${v.exportLine}`)
    } else console.log('shell.openPath could not be stubbed: the export is not clicked')
    await win.keyboard.press('Escape')
    v = await until('back in the closed view', async () => { const x = await pad(); return x.view.mode === 'closed' ? x : undefined })
    assert.equal(v.replay, undefined)
    await until('the scroll where it was', async () => (await win.evaluate(sel => document.querySelector<HTMLElement>(sel)!.scrollTop, CLOSED)) === 600)
    assert.equal(await win.locator(`${PAD} .rpad-row[data-key="${inView}"]`).count(), 1, 'the row opened is in view')

    // ---- 5. a closed row's ✕; the earlier session ----
    // The virtual list holds the rows in view: walk it down until one of Antigo's comes into view.
    const findRow = async (text: string): Promise<ReturnType<typeof win.locator>> => {
      const loc = win.locator(`${PAD} .rpad-closed .rpad-row`, { hasText: text }).first()
      for (let top = 0; top < 43 * 44; top += 200) {
        await win.evaluate(a => { document.querySelector<HTMLElement>(a.sel)!.scrollTop = a.top }, { sel: CLOSED, top })
        await sleep(120)
        if (await loc.count()) return loc
      }
      throw new Error(`no closed row with "${text}"`)
    }
    const antigoRow = await findRow('Antigo ·')
    await antigoRow.hover()
    await antigoRow.locator('.rpad-remove').click()
    await until('one of Antigo\'s sessions out', async () => (await pad()).view.closed === 42)
    const earlier = await findRow('anterior')
    assert.match((await earlier.locator('.rpad-sub').textContent()) ?? '', /^Sonda · 3 ações · 1 falha · anterior · /)
    await earlier.hover()
    await earlier.locator('[data-act="view"]').click()
    v = await until('its replay', async () => { const x = await pad(); return x.replay && !x.replay.loading ? x : undefined })
    assert.deepEqual([v.replay!.count, v.replay!.words], [3, 'Clicou'])
    await win.keyboard.press('Escape')
    await until('back in the closed view again', async () => (await pad()).view.mode === 'closed')
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).view.mode === 'list')

    // ---- 6. pause and resume from the header; main's "pause" ----
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Pausar"]`).click()
    v = await until('paused', async () => { const x = await pad(); return x.mode === 'paused' ? x : undefined })
    assert.equal(v.label, 'Pausado')
    assert.deepEqual(v.header, ['Retomar'])
    assert.equal((await status()).control, 'paused', 'the daemon is paused')
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed', async () => (await pad()).mode === 'agent')
    assert.equal((await status()).control, 'agent')
    await app.evaluate(() => (globalThis as unknown as { __computerControl: { pause(): Promise<void> } }).__computerControl.pause())
    await until('paused by main', async () => (await status()).control === 'paused')
    await until('the pad follows', async () => (await pad()).mode === 'paused')
    await win.locator(`${PAD} .pad-head .ab-act[data-label="Retomar"]`).click()
    await until('resumed again', async () => (await status()).control === 'agent')

    // ---- 7. no frame without a turn ----
    assert.equal(await windows(), 1, 'only the app window')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
