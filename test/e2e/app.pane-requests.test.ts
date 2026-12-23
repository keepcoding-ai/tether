// E2E of the pane requests ("pedido da guia"; hidden window, private home/pipe, real tetherd, shells only; the renderer is built with
// with the test extensions on, whose system desk probe puts the requests):
//   1. in sight: the card docks between the header and the content and pushes it (the terminal loses rows, nothing is covered);
//   2. the countdown ticks without changing the height or the grid; the shortest deadline stands first; ‹ › step;
//   3. Esc (focus in the card) folds it into a chip on the pane's header, the rows come back, nothing is answered; the chip reopens it;
//   4. the command gives it the keyboard and Enter answers; the request stays until its owner takes it away;
//   5. out of sight (another tab, another desk): the corner card and the dot, never both places; "Ir à guia" docks it again,
//      and answering in the corner runs the same action;
//   6. a pane that is not a terminal docks it too.
// With TETHER_SHOTS=<folder> it saves pictures of the three states.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, findProcesses, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  panelIds(): string[]
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  activeDesk(): string
  activate(id: string): void
  movePaneToDesk(slotId: string, deskId: string): void
  runCommand(id: string): unknown
  text(id: string): string
  termSize(id: string): { cols: number; rows: number } | undefined
  paneRequests(): { panes: { id: string; inSight: boolean; corner: number }[]; counting: boolean }
  ext: Record<string, Record<string, (...args: unknown[]) => unknown>>
}
type El = { textContent: string | null; className: string; hidden: boolean; getBoundingClientRect(): { top: number; bottom: number; height: number }; closest(s: string): El | null; dataset: Record<string, string> }
type Doc = { querySelector(selector: string): El | null; querySelectorAll(selector: string): ArrayLike<El>; activeElement: El | null }
declare const window: { __tether: Hooks; tether: { notice(n: unknown): void } }
declare const document: Doc

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-requests-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** `started` gets the app before its window is waited for: a launch that fails half way is still closed by the caller. */
async function launch(home: string, started: (app: ElectronApplication) => void): Promise<Page> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  started(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000) // a hidden window on a busy machine paints late, and a click waits for two equal frames
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 60_000 })
  return page
}

/** Closes everything of this test, found by its home when the test never got to claim it. Each step has a limit: a stuck one never keeps the rest alive. */
async function closeAll(app: ElectronApplication | undefined, home: string, pids: number[], daemons: Owned[]): Promise<void> {
  const step = async (what: string, ms: number, run: () => Promise<unknown>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`no end in ${ms} ms`)), ms) })
    await Promise.race([run(), late]).catch(e => console.error(`cleanup, ${what}: ${(e as Error).message}`)).finally(() => clearTimeout(timer))
  }
  if (app) await step('electron', 40_000, () => killElectron(app, root))
  for (const pid of pids) if (pidAlive(pid)) { try { process.kill(pid) } catch { /* gone */ } }
  await step('tetherd', 45_000, async () => {
    for (const d of [...daemons, ...await findProcesses({ name: 'tetherd.exe', cmdIncludes: home })]) await killOwned(d, { tree: true })
  })
  await step('ptyd', 30_000, () => stopPtyd(home))
  await step('home', 10_000, async () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }))
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelector('#dlg-new[open]') === null)
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  const added = (await page.evaluate(() => window.__tether.panelIds())).filter(id => !before.includes(id))
  assert.equal(added.length, 1)
  return added[0]!
}

const shots = process.env.TETHER_SHOTS
const probe = <T>(page: Page, name: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(([n, a]) => window.__tether.ext['system-desk-probe']![n as string]!(...(a as unknown[])) as never, [name, args] as const)
const shot = async (page: Page, name: string): Promise<void> => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }) }
const paneOf = (id: string): string => `.pane-shell[data-pane="${id}"]`
const card = (id: string): string => `${paneOf(id)} .pane-request .preq-card`
const CORNER = '.ask-host .ask-card'
const text = (page: Page, sel: string): Promise<string | null> => page.evaluate(s => document.querySelector(s)?.textContent ?? null, sel)
const rows = (page: Page, id: string): Promise<number> => page.evaluate(id => window.__tether.termSize(id)!.rows, id)
const answers = (page: Page): Promise<string[]> => probe(page, 'answers')
const gone = (page: Page, sel: string): Promise<unknown> => page.waitForFunction(s => document.querySelector(s) === null, sel)
const dot = (page: Page, id: string, on: boolean): Promise<unknown> =>
  page.waitForFunction(([sel, on]) => (document.querySelector(sel as string)?.className.includes('waiting') === true) === on, [`.tether-tab[data-slot="${id}"] .attn`, on] as const)
/** The pane's rows once they stop changing. */
async function settled(page: Page, id: string): Promise<number> {
  let last = -1, same = 0
  for (let i = 0; i < 60; i++) {
    const n = await rows(page, id)
    same = n === last ? same + 1 : 0
    last = n
    if (same >= 4) return n
    await sleep(120)
  }
  throw new Error('the grid never settled')
}
const box = (page: Page, sel: string): Promise<{ top: number; bottom: number; height: number }> =>
  page.evaluate(s => { const r = document.querySelector(s)!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height } }, sel)

const GIVE = { id: 'give', label: 'Devolver', primary: true }
const STILL = { id: 'still', label: 'Ainda preciso' }

test('pane requests: docked and pushing, folded into the header, on the corner out of sight', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-requests-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { enabled: ['system-desk-probe'] } }))
  const daemons: Owned[] = []
  const pids: number[] = []
  let app: ElectronApplication | undefined
  try {
    const page = await launch(home, started => { app = started })
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const boss = await createShell(page, root)
    const a = await createShell(page, root) // in front, over boss's tab
    pids.push(...(await page.evaluate(() => window.__tether.slots())).flatMap(s => (s.pid ? [s.pid] : [])))
    await page.waitForFunction(id => window.__tether.text(id).includes('PS '), a, { timeout: 60_000 })
    await sleep(1000)
    await page.evaluate(id => window.tether.notice({ t: 'input', slotId: id, data: '1..60 | % { "linha $_ do trabalho" }\r' }), a)
    await page.waitForFunction(id => window.__tether.text(id).includes('linha 60 do trabalho'), a, { timeout: 60_000 })
      .catch(async e => { throw new Error(`no output in the shell\n${await page.evaluate(id => window.__tether.text(id), a)}`, { cause: e }) })
    const free = await settled(page, a)

    // ---- 1. docked: in the flow, pushing ----
    console.log('step 1: docked')
    const body = `${paneOf(a)} .panel-body`
    const bodyFree = await box(page, body)
    const old = { id: 'old', from: boss, text: 'Entre na sua conta do GitHub para eu seguir.', actions: [{ id: 'done', label: 'Pronto, devolver', primary: true }] }
    const ask = { id: 'ask', from: boss, text: 'Pede esta guia de volta para seguir o trabalho.', deadlineIn: 80_000, actions: [GIVE, STILL] }
    await probe(page, 'requests', a, [old, ask])
    await page.waitForSelector(card(a))
    const docked = await settled(page, a)
    assert.ok(docked < free, `the terminal gave rows to the card (${free} -> ${docked})`)
    const c = await box(page, card(a))
    const b1 = await box(page, body)
    assert.ok(b1.top >= c.bottom, 'the content starts under the card')
    assert.ok(b1.top > bodyFree.top && Math.abs(b1.bottom - bodyFree.bottom) <= 1, 'the content moved down and kept its end')
    assert.equal(await page.evaluate(s => document.querySelector(s), CORNER), null, 'not on the corner too')
    await dot(page, a, false)
    await shot(page, 'encaixado')

    // ---- 2. order, countdown, steps ----
    console.log('step 2: countdown and carousel')
    assert.match((await text(page, card(a)))!, /Pede esta guia de volta/, 'the one with a deadline stands first, though it is newer')
    assert.equal(await text(page, `${card(a)} .preq-count`), '1/2')
    const left = await text(page, `${card(a)} .preq-left`)
    await page.waitForFunction(([s, t]) => document.querySelector(s!)?.textContent !== t, [`${card(a)} .preq-left`, left!] as const)
    await sleep(2200)
    assert.equal((await box(page, card(a))).height, c.height, 'the ticks keep the height')
    assert.equal(await rows(page, a), docked, 'and the grid')
    await page.click(`${card(a)} [data-act="next"]`)
    assert.match((await text(page, card(a)))!, /conta do GitHub.*/)
    assert.equal(await text(page, `${card(a)} .preq-count`), '2/2')
    assert.equal(await page.evaluate(() => window.__tether.paneRequests().counting), false, 'no timer with no deadline on the card')
    await page.click(`${card(a)} [data-act="previous"]`)
    assert.equal(await page.evaluate(() => window.__tether.paneRequests().counting), true)

    // ---- 3. fold and unfold ----
    console.log('step 3: fold')
    const chip = '.tab-actions .req-chip:not([hidden])'
    await page.focus(`${card(a)} [data-action="still"]`)
    await page.keyboard.press('Escape')
    await gone(page, card(a))
    await page.waitForSelector(chip)
    assert.equal(await text(page, chip), '2 pedidos')
    assert.equal(await settled(page, a), free, 'the rows are back')
    assert.deepEqual(await answers(page), [], 'folding answers nothing')
    assert.equal(await page.evaluate(id => document.activeElement?.closest('.panel')?.dataset.slotId === id, a), true, 'the keyboard went back to the pane')
    await shot(page, 'recolhido')
    await page.click(chip)
    await page.waitForSelector(card(a))
    await gone(page, chip)

    // ---- 4. the keyboard ----
    console.log('step 4: keyboard')
    await page.evaluate(() => { void window.__tether.runCommand('pane.request') })
    await page.waitForFunction(() => document.activeElement?.dataset.action === 'give')
    await page.keyboard.press('Enter')
    assert.deepEqual(await answers(page), ['ask:give'])
    assert.ok(await page.evaluate(s => document.querySelector(s) !== null, card(a)), 'the owner takes the request away, not the click')

    // ---- 5. out of sight ----
    console.log('step 5: corner')
    await page.evaluate(id => window.__tether.activate(id), boss)
    await page.waitForSelector(CORNER)
    await dot(page, a, true)
    assert.equal(await page.locator(card(a)).isVisible(), false, 'not on the pane too')
    assert.equal((await page.evaluate(() => window.__tether.paneRequests())).panes[0]!.corner, 2)
    assert.equal(await page.evaluate(() => document.querySelector('.ask-host .ask-decline')), null, 'the ways out are the request\'s own')
    await shot(page, 'canto')
    await page.click(`${CORNER} [data-action="pane-request.go"]`)
    await gone(page, CORNER)
    await page.locator(card(a)).waitFor({ state: 'visible' })
    await dot(page, a, false)
    assert.deepEqual(await answers(page), ['ask:give'], 'going there answers nothing')
    // Another desk, and the answer from there.
    await probe(page, 'requests', a, [{ ...ask, deadlineIn: 60_000 }])
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.activeDesk() === 'desk-2')
    await page.waitForSelector(CORNER)
    await page.click(`${CORNER} [data-action="still"]`)
    assert.deepEqual(await answers(page), ['ask:give', 'ask:still'])
    await probe(page, 'requests', a, [])
    await gone(page, CORNER)
    await dot(page, a, false)
    assert.deepEqual(await page.evaluate(() => window.__tether.paneRequests()), { panes: [], counting: false }, 'nothing left behind')
    // Asked while hidden: straight to the corner. The pane moves to this desk and comes in sight: docked.
    await probe(page, 'requests', a, [old])
    await page.waitForSelector(CORNER)
    await page.evaluate(id => window.__tether.movePaneToDesk(id, 'desk-2'), a)
    await page.evaluate(id => window.__tether.activate(id), a)
    await page.locator(card(a)).waitFor({ state: 'visible' })
    await gone(page, CORNER)
    await probe(page, 'requests', a, [])
    await gone(page, card(a))

    // ---- 6. a pane that is not a terminal; an informing request ----
    console.log('step 6: another type of pane')
    const had = await page.evaluate(() => window.__tether.panelIds())
    await page.click('.tab-act.add >> visible=true')
    const empty = (await page.waitForFunction(had => window.__tether.panelIds().find(id => !had.includes(id)), had).then(h => h.jsonValue()))!
    const shell = await box(page, paneOf(empty))
    await probe(page, 'requests', empty, [{ id: 'state', tone: 'info', text: 'Só um aviso.', actions: [] }])
    await page.waitForSelector(card(empty))
    const dock = await box(page, `${paneOf(empty)} > .pane-request`)
    const content = await box(page, `${paneOf(empty)} > :not(.pane-request)`)
    assert.ok(Math.abs(content.top - dock.bottom) <= 1 && Math.abs(content.bottom - shell.bottom) <= 1, 'the content takes what is left')
    await page.evaluate(id => window.__tether.activate(id), a)
    await sleep(700)
    assert.equal(await page.evaluate(s => document.querySelector(s), CORNER), null, 'what only informs never goes to the corner')
  } finally {
    await closeAll(app, home, pids, daemons)
  }
})
