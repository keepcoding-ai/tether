// E2E of the core's pad header on Explorador and Pesquisar (hidden window, private home/pipe, real tetherd, no agent):
//   1. each pad is a core card (.pad-card > .pad-head, 32 px): title, the pad's declared pins, "⋯" and X; no own top bar;
//   2. Explorador: the open folder is the header's context; "Seguir o agente ativo" is a toggle pin (state and look change);
//      "Abrir pasta…" and "Recolher tudo" still do their job;
//   3. Pesquisar: the search field lives in the pad's body; "Atualizar" ↔ "Cancelar pesquisa" swap in one place while a
//      search runs (same slot, same spot, same number of pins) and the cancel face cancels; tree/list and clear still work.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, basename } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  connection(): { pid?: number } | undefined
  openFolder(path: string): void
  sidebars(): { left: { open?: string }; right: { open?: string } } | undefined
  search(): { viewMode: string; count: number; searching: boolean; widget: { search: string } } | undefined
  searchStatus(): { searching: boolean; count: number; message: string[] } | undefined
  explorer(): { rows: { name: string; kind: string; expanded: boolean }[] } | undefined
}
type R = { left: number; width: number; height: number }
type El = {
  getBoundingClientRect(): R; className: string; children: ArrayLike<El> & Iterable<El>; textContent: string | null
  querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> & Iterable<El>; getAttribute(n: string): string | null
  dataset: Record<string, string>; disabled: boolean; click(): void; closest(s: string): El | null
}
declare const window: { __tether: Hooks }
declare const document: { querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El> & Iterable<El> }
declare const getComputedStyle: (el: El) => { color: string; backgroundColor: string }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-pad-head-ext-${process.pid}`
const EXPLORER = 'explorer.files'
const SEARCH = 'search.view'
const XP = `#pads .pad.shown[data-pad="${EXPLORER}"]`
const SR = `#pads .pad.shown[data-pad="${SEARCH}"]`
const EXPLORER_PINS = ['explorer.new-file', 'explorer.new-folder', 'explorer.collapse-all', 'explorer.follow', 'explorer.auto-reveal', 'explorer.open-folder', 'pad.dock']
const SEARCH_PINS = ['search.refresh-cancel', 'search.clear', 'search.open-editor', 'search.view-mode', 'search.collapse-expand', 'pad.dock']
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

/** The header of a shown pad as the core draws it. */
const headOf = (page: Page, sel: string) => page.evaluate(s => {
  const w = document.querySelector(s)!
  const head = w.querySelector(':scope > .pad-card > .pad-head')
  if (!head) return undefined
  const pins = [...head.querySelectorAll('.action-bar > .ab-act[data-id]')].filter(b => !b.className.split(/\s+/).includes('ab-more'))
  return {
    absorbed: w.className.split(/\s+/).includes('absorbed'),
    float: !!w.querySelector('.pad-float'),
    height: head.getBoundingClientRect().height,
    title: head.querySelector(':scope > .pad-title')?.textContent ?? null,
    context: head.querySelector(':scope > .pad-context')?.textContent ?? null,
    pins: pins.map(b => b.dataset.id),
    more: !!head.querySelector('.action-bar > .pad-more'),
    close: !!head.querySelector(':scope > .pad-close'),
    handBuilt: [...head.querySelectorAll('button')].filter(b => !b.closest('.action-bar') && !b.className.split(/\s+/).includes('pad-close')).length,
    inputsInHead: head.querySelectorAll('input, textarea').length,
  }
}, sel)

const pin = (sel: string, id: string): string => `${sel} .pad-head .ab-act[data-id="${id}"]`

test('pad head on Explorador and Pesquisar: the core draws the bar, the pads declare their actions', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-pad-head-ext-'))
  const F = join(home, 'proj', 'ferramentas')
  mkdirSync(join(F, 'docs'), { recursive: true })
  mkdirSync(join(F, 'huge'), { recursive: true })
  writeFileSync(join(F, 'a.md'), 'the needle is here\n')
  writeFileSync(join(F, 'docs', 'b.md'), 'needle again\n')
  // A search long enough to be caught running: 800 files × 200 lines × 4 "okapi", with a high limit.
  const okapi = 'okapi okapi okapi okapi\n'.repeat(200)
  for (let i = 0; i < 800; i++) writeFileSync(join(F, 'huge', `o${String(i).padStart(3, '0')}.txt`), okapi)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ theme: 'dark', extensions: { search: { maxResults: 200_000 } } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ ipcMain }, f) => { ipcMain.removeHandler('folder:pick'); ipcMain.handle('folder:pick', () => f) }, F)

    // ---- 1 and 2: Explorador ----
    await page.click(`#sidebar-left .sb-icon[data-pad="${EXPLORER}"]`)
    await page.waitForFunction(p => window.__tether.sidebars()?.left.open === p, EXPLORER)
    await page.waitForSelector(`${XP} .xp-empty`)
    await sleep(300)
    let h = (await headOf(page, XP))!
    console.log(JSON.stringify({ explorer: h }))
    assert.ok(h, 'Explorador: a core header inside the card')
    assert.equal(h.absorbed, false, 'Explorador: no longer absorbs its header')
    assert.equal(h.float, false, 'Explorador: no floating ⋯')
    assert.equal(Math.round(h.height), 32, 'Explorador: header 32 px')
    assert.equal(h.title, 'Explorador')
    assert.deepEqual(h.pins, EXPLORER_PINS, 'Explorador: the default pins, in order')
    assert.ok(h.more && h.close, 'Explorador: ⋯ and X')
    assert.equal(h.handBuilt, 0, 'Explorador: no hand-built button in the header')
    assert.equal(await page.locator('.xp-topbar').count(), 0, 'Explorador: the old top bar is gone')
    assert.equal(h.context, null, 'Explorador: no folder open, no context')
    assert.equal(await page.isDisabled(pin(XP, 'explorer.collapse-all')), true, 'with no tree, Recolher tudo is disabled in place')

    // "Abrir pasta…" opens the folder: the tree shows, the folder is the context, the tree actions come alive.
    await page.click(pin(XP, 'explorer.open-folder'))
    await page.waitForFunction(() => (window.__tether.explorer()?.rows ?? []).some(r => r.name === 'a.md'))
    await page.waitForFunction(([s, name]) => document.querySelector(`${s} .pad-head > .pad-context`)?.textContent === name, [XP, basename(F)] as const)
    assert.equal(await page.isDisabled(pin(XP, 'explorer.collapse-all')), false, 'with a tree, Recolher tudo is enabled')

    // Toggle: Seguir o agente ativo (default on) changes state and look, and back.
    const look = (): Promise<{ pressed: string | null; color: string; bg: string }> => page.evaluate(s => {
      const b = document.querySelector(s)!
      const cs = getComputedStyle(b)
      return { pressed: b.getAttribute('aria-pressed'), color: cs.color, bg: cs.backgroundColor }
    }, pin(XP, 'explorer.follow'))
    const on = await look()
    assert.equal(on.pressed, 'true', 'Seguir is on by default')
    await page.click(pin(XP, 'explorer.follow'))
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'false', pin(XP, 'explorer.follow'))
    await sleep(200) // past the button's transition
    const off = await look()
    console.log(JSON.stringify({ followOn: on, followOff: off }))
    assert.ok(off.color !== on.color || off.bg !== on.bg, 'the look changes with the state')
    await page.click(pin(XP, 'explorer.follow'))
    await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', pin(XP, 'explorer.follow'))

    // Recolher tudo still collapses the tree (expand docs first).
    await page.click(`${XP} .xp-row.xp-item:has(> .xp-name:text-is("docs"))`)
    if (!(await page.evaluate(() => (window.__tether.explorer()?.rows ?? []).some(r => r.name === 'b.md')))) await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => (window.__tether.explorer()?.rows ?? []).some(r => r.name === 'b.md'))
    await page.click(pin(XP, 'explorer.collapse-all'))
    await page.waitForFunction(() => !(window.__tether.explorer()?.rows ?? []).some(r => r.name === 'b.md'))

    // ---- 3: Pesquisar ----
    await page.keyboard.press('Control+Shift+F')
    await page.waitForSelector(`${SR} .srw`)
    await sleep(300)
    h = (await headOf(page, SR))!
    console.log(JSON.stringify({ search: h }))
    assert.ok(h, 'Pesquisar: a core header inside the card')
    assert.equal(h.absorbed, false)
    assert.equal(h.float, false)
    assert.equal(Math.round(h.height), 32, 'Pesquisar: header 32 px')
    assert.equal(h.title, 'Pesquisar')
    assert.equal(h.context, null, 'Pesquisar: no context')
    assert.deepEqual(h.pins, SEARCH_PINS, 'Pesquisar: the default pins, in order')
    assert.ok(h.more && h.close, 'Pesquisar: ⋯ and X')
    assert.equal(h.handBuilt, 0, 'Pesquisar: no hand-built button in the header')
    assert.equal(h.inputsInHead, 0, 'Pesquisar: the fields are not in the header')
    assert.equal(await page.locator('.srch-topbar').count(), 0, 'Pesquisar: the old top bar is gone')
    assert.equal(await page.locator(`${SR} .pad-body .srw`).count(), 1, 'Pesquisar: the fields live in the pad body')
    const slot = pin(SR, 'search.refresh-cancel')
    assert.equal(await page.getAttribute(slot, 'aria-label'), 'Atualizar')
    assert.equal(await page.isDisabled(slot), true, 'no term: Atualizar disabled in place')

    // A term: results; tree/list swaps its face in place and does its job.
    await page.fill(`${SR} .srw-field[aria-label="Pesquisar"]`, 'needle')
    await page.waitForFunction(() => { const s = window.__tether.search(); return !!s && !s.searching && s.count === 2 })
    assert.equal(await page.isDisabled(slot), false, 'with a term, Atualizar enabled')
    const viewPin = pin(SR, 'search.view-mode')
    const before = (await page.evaluate(() => window.__tether.search()!.viewMode))
    const label0 = await page.getAttribute(viewPin, 'aria-label')
    await page.click(viewPin)
    await page.waitForFunction(v => window.__tether.search()!.viewMode !== v, before)
    assert.notEqual(await page.getAttribute(viewPin, 'aria-label'), label0, 'the view pin shows the other face')
    await page.click(viewPin)
    await page.waitForFunction(v => window.__tether.search()!.viewMode === v, before)

    // Atualizar ↔ Cancelar pesquisa: one slot, the same spot, the same number of pins; the cancel face cancels.
    const spot = (): Promise<{ left: number; n: number; label: string | null }> => page.evaluate(([s, w]) => {
      const b = document.querySelector(s!)!
      return { left: b.getBoundingClientRect().left, n: document.querySelectorAll(`${w} .pad-head .action-bar > .ab-act[data-id]`).length, label: b.getAttribute('aria-label') }
    }, [slot, SR])
    const idle = await spot()
    await page.focus(`${SR} .srw-field[aria-label="Pesquisar"]`)
    await page.fill(`${SR} .srw-field[aria-label="Pesquisar"]`, 'okapi')
    // Caught in the page as soon as the first batch is in, then cancelled from the same button.
    const running = await page.evaluate(([s, w]) => new Promise<{ left: number; n: number; label: string | null; id: string | undefined }>(done => {
      const tick = (): void => {
        const x = window.__tether.searchStatus()!
        if (!(x.searching && x.count > 0)) { setTimeout(tick, 0); return }
        const b = document.querySelector(s!)!
        const r = { left: b.getBoundingClientRect().left, n: document.querySelectorAll(`${w} .pad-head .action-bar > .ab-act[data-id]`).length, label: b.getAttribute('aria-label'), id: b.dataset.id }
        b.click()
        done(r)
      }
      tick()
    }), [slot, SR])
    console.log(JSON.stringify({ idle, running }))
    assert.equal(running.label, 'Cancelar pesquisa', 'while searching the slot shows Cancelar pesquisa')
    assert.equal(running.n, idle.n, 'never two buttons: the pin count stays')
    assert.ok(Math.abs(running.left - idle.left) < 0.5, `the bar does not jump (${idle.left} → ${running.left})`)
    await page.waitForFunction(() => { const x = window.__tether.searchStatus()!; return !x.searching && x.message.includes('Pesquisa cancelada.') }, undefined, { timeout: 20_000 })
    assert.equal((await spot()).label, 'Atualizar', 'back to Atualizar after the cancel')

    // Limpar resultados still clears.
    await page.click(pin(SR, 'search.clear'))
    await page.waitForFunction(() => { const s = window.__tether.search()!; return s.count === 0 && s.widget.search === '' })
    assert.equal(await page.isDisabled(pin(SR, 'search.clear')), true, 'nothing to clear: disabled in place')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
  }
})
