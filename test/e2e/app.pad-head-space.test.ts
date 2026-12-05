// E2E of a pad header short of room, in the real window (hidden, a tetherd in this process on a private home and pipe):
// the core pad "Processos", moved to the right bar (so its menu has three core rows), with the view's context set and
// three pins with text written in the person's marks: "Restaurar posição padrão" (default mode), "Mover para a barra
// esquerda" (risk) and "Fechar Processos" (primary). Narrowing the pad step by step:
//   1. the context shrinks to nothing before any pin drops its text;
//   2. every text drops (default, then risk, then primary) before any pin leaves;
//   3. pins leave in the same order, the primary last;
//   4. the name shrinks only once no pin is left;
// at every width the "⋯" and the X are whole inside the header and no shown pin reaches the rule before the "⋯";
// widening back gives, width by width, what narrowing gave. The same in the narrow workbench (the pad as a drawer).
// Last: a closed pad resized does not measure (barStats.measures), and pays its fit when it opens again.
// Every kill goes through test/kill.ts (pid + creation time); the daemon here is closed in-process.
import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { startDaemon } from '../../src/daemon/server.ts'
import { removeHome, tempHome, uniquePipe } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Stats = { measures: number }
type Hooks = {
  togglePad(id: string): void
  movePad(id: string): void
  processesSetContext(text?: string): void
  actionBars(reset?: boolean): Stats
  sidebars(): { left: { open?: string }; right: { open?: string } } | undefined
}
type UiDoc = Record<string, unknown> & { menus?: unknown }
declare const window: { __tether: Hooks; tether: { getUi(): Promise<UiDoc>; setUi(ui: UiDoc): void } }
interface Rect { left: number; right: number; width: number }
interface El {
  hidden: boolean; dataset: Record<string, string>; classList: { contains(c: string): boolean }; style: Record<string, string>
  scrollWidth: number; clientWidth: number; title: string; getBoundingClientRect(): Rect; querySelectorAll(s: string): ArrayLike<El>; querySelector(s: string): El | null
}
declare const document: { querySelector(s: string): El | null; getElementById(id: string): El | null }
declare function getComputedStyle(e: El): { display: string }
declare function requestAnimationFrame(cb: () => void): void

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const PAD = 'processes.list'
const WRAPPER = `#pads .pad.shown[data-pad="${PAD}"]`
/** The pins in the order they give way: default, risk, primary. */
const ORDER = ['pad.reset-location', 'pad.move-to-other-side', 'pad.toggle']
const CONTEXT = '3 rodando, 2 portas abertas'
const PINS = [
  { id: 'pad.toggle', mode: 'primary', text: true },
  { id: 'pad.move-to-other-side', mode: 'risk', text: true },
  { id: 'pad.reset-location', mode: 'none', text: true },
]

async function launch(home: string, pipe: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.stack}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

before(() => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
})

/** Two frames: the bar's fit runs on the frame after the observer. */
const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))

type State = {
  width: number; ctx: number; noText: string[]; hidden: string[]; titleCut: boolean; title: number
  moreIn: boolean; closeIn: boolean; clipped: string[]
}

/** The header at a pad width: how much context shows, which pins lost their text or left, whether the name is cut. */
async function stateAt(page: Page, width: number, sel = WRAPPER): Promise<State> {
  // The Processos view sets its own context when it redraws (the real count of running processes, none here): the test's
  // context is set again with each width, and a state read after a redraw took it away is read again.
  for (let i = 0; ; i++) {
    await page.evaluate(([s, w, text]) => { window.__tether.processesSetContext(text); document.querySelector(s)!.style.width = `${w}px` }, [sel, width, CONTEXT] as const)
    await frames(page)
    await frames(page)
    const st = await readState(page, width, sel)
    if (st || i === 3) { assert.ok(st, `the context stays set at ${width}px`); return st }
  }
}

const readState = (page: Page, width: number, sel: string): Promise<State | undefined> =>
  page.evaluate(([s, w, text]) => {
    const wrapper = document.querySelector(s)!
    const head = wrapper.querySelector('.pad-head')!
    const h = head.getBoundingClientRect()
    const ctxEl = head.querySelector(':scope > .pad-context')
    if (!ctxEl || !ctxEl.title.startsWith(text)) return undefined
    const ctx = getComputedStyle(ctxEl).display !== 'none' ? ctxEl.getBoundingClientRect().width : 0
    const title = head.querySelector(':scope > .pad-title')!
    const more = head.querySelector('.action-bar > .pad-more')!.getBoundingClientRect()
    const close = head.querySelector(':scope > .pad-close')!.getBoundingClientRect()
    const bar = head.querySelector(':scope > .action-bar')!.getBoundingClientRect()
    const acts = [...(head.querySelectorAll('.action-bar .ab-act[data-id]') as unknown as El[])]
    const inside = (r: Rect): boolean => r.width > 0 && r.left >= h.left - 0.5 && r.right <= h.right + 0.5
    // The rule before the "⋯" sits 5 px left of it (styles.css .pad-more::before): a shown pin ends before it, and does
    // not spill over the bar's start either.
    const rule = more.left - 5
    return {
      width: w,
      ctx: Math.round(ctx * 100) / 100,
      noText: acts.filter(a => a.classList.contains('ab-compact')).map(a => a.dataset.id!),
      hidden: acts.filter(a => a.hidden).map(a => a.dataset.id!),
      titleCut: title.scrollWidth > title.clientWidth,
      title: Math.round(title.getBoundingClientRect().width),
      moreIn: inside(more), closeIn: inside(close),
      clipped: acts.filter(a => !a.hidden).filter(a => { const r = a.getBoundingClientRect(); return r.right > rule + 0.5 || r.left < bar.left - 0.5 }).map(a => a.dataset.id!),
    }
  }, [sel, width, CONTEXT] as const)

/** Narrows from `from` to `to` and back, checking the order at every width. */
async function sweep(page: Page, label: string, from: number, to: number): Promise<void> {
  const widths: number[] = []
  for (let w = from; w >= to; w -= 10) widths.push(w)
  for (const w of [560, 420, 300, 200, 150]) if (w <= from && w >= to && !widths.includes(w)) widths.push(w)
  widths.sort((a, b) => b - a)
  const down: State[] = []
  for (const w of widths) down.push(await stateAt(page, w))
  console.log(JSON.stringify({ label, states: down.map(s => `${s.width}: ctx ${s.ctx} | sem texto ${s.noText.length} | fora ${s.hidden.length} | nome ${s.titleCut ? 'cortado ' : ''}${s.title}`) }))

  const prefix = (ids: string[]): boolean => ids.length <= ORDER.length && ids.every(id => ORDER.slice(0, ids.length).includes(id))
  let lastText = 0, lastHidden = 0
  for (const s of down) {
    const at = `${label} ${s.width}px`
    assert.ok(s.moreIn, `${at}: the "⋯" is whole inside the header`)
    assert.ok(s.closeIn, `${at}: the X is whole inside the header`)
    assert.deepEqual(s.clipped, [], `${at}: no shown pin is clipped`)
    if (s.noText.length || s.hidden.length) assert.equal(s.ctx, 0, `${at}: the context is gone before any pin gives way`)
    assert.ok(prefix(s.noText), `${at}: texts drop in the manifest's order (${s.noText.join(', ')})`)
    assert.ok(prefix(s.hidden), `${at}: pins leave in the manifest's order (${s.hidden.join(', ')})`)
    if (s.hidden.length) assert.equal(s.noText.length, ORDER.length, `${at}: every text dropped before any pin leaves`)
    if (s.titleCut) assert.equal(s.hidden.length, ORDER.length, `${at}: the name shrinks only once no pin is left`)
    assert.ok(s.title >= 25, `${at}: the name keeps a readable start (${s.title}px)`)
    assert.ok(s.noText.length >= lastText && s.hidden.length >= lastHidden, `${at}: narrower never gives back`)
    lastText = s.noText.length; lastHidden = s.hidden.length
  }
  const first = down[0]!, last = down[down.length - 1]!
  assert.ok(first.ctx > 0 && first.noText.length === 0 && !first.titleCut, `${label}: at ${first.width}px everything shows`)
  assert.ok(down.some(s => s.ctx > 0 && s.ctx < first.ctx && s.noText.length === 0), `${label}: a width where only the context gave way`)
  assert.ok(down.some(s => s.noText.length > 0 && s.noText.length < ORDER.length), `${label}: a width where only some texts dropped`)
  assert.ok(down.some(s => s.hidden.length > 0 && s.hidden.length < ORDER.length), `${label}: a width where only some pins left`)
  assert.equal(last.hidden.length, ORDER.length, `${label}: at ${last.width}px every pin left`)
  assert.ok(last.titleCut, `${label}: at ${last.width}px the name shrank`)

  for (const s of [...down].reverse()) {
    const back = await stateAt(page, s.width)
    assert.deepEqual(back, s, `${label}: widening back to ${s.width}px gives what narrowing gave`)
  }
}

test('pad header short of room: context, texts, pins, then the name; ⋯ and X stay; a closed pad does not measure', { timeout: 600_000 }, async () => {
  const home = tempHome()
  const pipe = uniquePipe(home)
  const daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, readyFallbackMs: 60_000, minAgentAgeMs: 0, log: () => {} })
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, pipe))
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setMinimumSize(1, 1); w.setContentSize(1600, 900) })
    await page.evaluate(id => window.__tether.togglePad(id), PAD)
    await page.waitForSelector(WRAPPER)
    // On the right bar the menu gains "Restaurar posição padrão": three core rows to pin.
    await page.evaluate(id => window.__tether.movePad(id), PAD)
    await page.waitForSelector(`#pads .pad.shown[data-pad="${PAD}"][data-side="right"]`)
    await page.evaluate(async ([surface, pins]) => {
      const ui = await window.tether.getUi()
      window.tether.setUi({ ...ui, menus: { version: 1, menus: { [surface]: { pins } } } })
    }, [`pad:${PAD}`, PINS] as const)
    for (const id of ORDER) await page.waitForSelector(`${WRAPPER} .pad-head .ab-act[data-id="${id}"][data-text="true"]`)
    await page.evaluate(text => window.__tether.processesSetContext(text), CONTEXT)
    await page.waitForSelector(`${WRAPPER} .pad-head > .pad-context`, { state: 'attached' })

    // ---- wide workbench ----
    assert.equal(await page.locator('#workbench.narrow').count(), 0, 'the workbench is wide')
    await sweep(page, 'larga', 1000, 130)

    // ---- narrow workbench: the pad is a drawer over the desks ----
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(900, 800) })
    await page.waitForSelector('#workbench.narrow')
    await page.waitForSelector(WRAPPER)
    await sweep(page, 'estreita', 760, 130)

    // ---- a closed pad resized does not measure; it fits when it opens ----
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900) })
    await page.waitForFunction(() => !document.querySelector('#workbench.narrow'))
    const open = await stateAt(page, 420)
    await page.evaluate(id => window.__tether.togglePad(id), PAD)
    await page.waitForFunction(() => !window.__tether.sidebars()?.right.open)
    const closed = `#pads .pad[data-pad="${PAD}"]:not(.shown)`
    await page.waitForSelector(closed, { state: 'attached' })
    await frames(page); await frames(page)
    await page.evaluate(() => window.__tether.actionBars(true))
    for (const w of [300, 200, 560, 150]) {
      await page.evaluate(([s, px]) => { document.querySelector(s)!.style.width = `${px}px` }, [closed, w] as const)
      await frames(page)
    }
    await frames(page)
    const hidden = await page.evaluate(() => window.__tether.actionBars())
    console.log(JSON.stringify({ closedPadMeasures: hidden.measures }))
    assert.equal(hidden.measures, 0, 'a closed pad resized measures nothing')
    await page.evaluate(([s, px]) => { document.querySelector(s)!.style.width = `${px}px` }, [closed, 420] as const)
    await page.evaluate(id => window.__tether.togglePad(id), PAD)
    await page.waitForSelector(WRAPPER)
    assert.deepEqual(await stateAt(page, 420), open, 'opened again, the header is as it was at that width')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    await daemon.close()
    await removeHome(home)
  }
})
