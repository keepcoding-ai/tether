// E2E of a terminal LEAVING VIEW: it must cost (near) nothing on the main thread. A desk with four shell panes in view, each
// with a few hundred lines of output (ligature runs like `=>` `!==` `<=>`, many distinct characters, colours and bold), all on
// WebGL; then another desk is shown. Out of view each pane gives its WebGL context back (only the terminal in view holds one),
// and xterm falls back to its DOM renderer: what is measured is the work that fallback does for terminals nobody sees.
// The live window has ~29k nodes, so every `offsetWidth` read is a forced layout of seconds' worth in sum; in this small
// window the same work is cheap in milliseconds, so the test COUNTS it, independent of the document's size:
//   A. `offsetWidth` reads from the switch until quiet (the DOM renderer's WidthCache measures each new string with one);
//   B. DOM-renderer row spans built in terminals out of view (`.xterm-rows span` in hidden terminals);
//   C. layouts (Performance.getMetrics LayoutCount) and main-thread time (TaskDuration, LayoutDuration), printed;
//   D. correctness: output written while hidden is there when the desk is shown again, WebGL is back on every pane and paints.
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE; every kill by identity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type CDPSession, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { DEFAULT_APPEARANCE } from '../../app/shared/terminal-theme.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'

type Hooks = {
  panelIds(): string[]
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  desks(): { id: string; panes: string[] }[]
  activeDesk(): string | undefined
  switchDesk(id: string): void
  duplicate(id: string, direction: 'left' | 'right' | 'above' | 'below'): void
  inject(slotId: string, data: string): void
  text(slotId: string): string
  termOptions(slotId: string): { renderer: string; ligatures: boolean } | undefined
  paint(selector: string, maxW: number, maxH: number): { painted: number } | undefined
}
declare const window: { __tether: Hooks; __ow?: { n: number }; requestAnimationFrame(cb: (t: number) => void): number }
declare const document: { querySelectorAll(selector: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-perf-hide-${process.pid}`
const LINES = 400
/** From the desk switch until quiet: the hide delay (300 ms), the drops, xterm's idle tasks. */
const QUIET_MS = 3000
/** Limits (red ≈ thousands of reads and spans; green ≈ a handful of reads, no span). */
const MAX_OFFSET_WIDTH_READS = 60
const MAX_HIDDEN_ROW_SPANS = 0
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

// Runs in the page before any app code: counts `offsetWidth` reads (the DOM renderer's WidthCache measures through it).
const COUNTER_SCRIPT = `(() => {
  if (window.__ow) return;
  const d = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const c = { n: 0 };
  window.__ow = c;
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, enumerable: d.enumerable, get() { c.n++; return d.get.call(this) } });
})()`

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  ptydEnv(env, undefined)
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const switches = ['--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
  const app = await _electron.launch({ executablePath: electronPath, args: [...switches, mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go')
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

async function duplicate(page: Page, id: string, direction: 'right' | 'below'): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.evaluate(([id, d]) => window.__tether.duplicate(id, d as 'right' | 'below'), [id, direction] as const)
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

const running = (page: Page, id: string): Promise<unknown> =>
  page.waitForFunction(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running'), id, { timeout: 30_000 })

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r()) }) }))

async function metrics(cdp: CDPSession): Promise<Record<string, number>> {
  const r = await cdp.send('Performance.getMetrics')
  return Object.fromEntries(r.metrics.map(m => [m.name, m.value]))
}

/** Output with ligature runs, many distinct characters, colours and bold: what makes the DOM renderer measure a lot. */
function content(seed: number): string {
  const pools = [
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'αβγδεζηθικλμνξοπρστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ',
    'абвгдеёжзийклмнопрстуфхцчшщъыьэюяАБВГДЕЖЗИЙКЛМНОПРСТУФ',
    'àáâãäåæçèéêëìíîïðñòóôõöøùúûüýþÿ€£¥§©®°±²³µ¶·¹º»¼½¾¿×÷',
    '─│┌┐└┘├┤┬┴┼═║╔╗╚╝╠╣╦╩╬▀▄█▌▐░▒▓■□▪▫▬▲►▼◄◊○●◘◙',
  ]
  const ligs = ['=>', '!==', '<=>', '->', '::', '===', '>=', '<=', '|>', '<|', '&&', '||', '/*', '*/', '..=', '<-', '~~>', '#{', ']#']
  const out: string[] = []
  for (let i = 0; i < LINES; i++) {
    const pool = pools[(i + seed) % pools.length]!
    let line = `\x1b[${31 + ((i + seed) % 7)}m${String(i).padStart(4, '0')}\x1b[0m `
    for (let j = 0; j < 9; j++) {
      const k = (i * 7 + j * 13 + seed * 3) % pool.length
      const word = pool.slice(k, k + 5) || pool.slice(0, 5)
      line += `${j % 3 === 0 ? '\x1b[1m' : ''}${word}\x1b[0m ${ligs[(i + j + seed) % ligs.length]} `
    }
    out.push(line)
  }
  return out.join('\r\n') + '\r\n'
}

test('perf: terminals leaving view do no DOM-renderer row work and come back whole', { timeout: 300_000, skip: 'mede a otimização descartada em 06/12, guardada em archive/gate-reaplicado; volta se ela voltar' }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-hide-'))
  const project = join(home, 'project')
  mkdirSync(project, { recursive: true })
  // Ligatures on (the character joiner joins runs, as in the live window).
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ terminal: { ...DEFAULT_APPEARANCE, ligatures: true } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))!.pid!
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // The counter must run before the app's code: install it for new documents and reload the (still empty) window.
    let cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.enable')
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: COUNTER_SCRIPT })
    await page.reload()
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    assert.ok(await page.evaluate(() => !!window.__ow), 'the offsetWidth counter is installed before the app code')
    await cdp.detach()
    cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')

    // ---- desk A: four shells side by side; desk B: one shell (the desk shown while A is out of view) ----
    const first = await createShell(page, project)
    await running(page, first)
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const other = await createShell(page, project)
    await running(page, other)
    const desks = (await page.evaluate(() => window.__tether.desks())).map(d => d.id)
    const deskA = (await page.evaluate(() => window.__tether.desks())).find(d => d.panes.includes(first))!.id
    const deskB = desks.find(d => d !== deskA)!
    await page.evaluate(id => window.__tether.switchDesk(id), deskA)
    const right = await duplicate(page, first, 'right')
    const below1 = await duplicate(page, first, 'below')
    const below2 = await duplicate(page, right, 'below')
    const panes = [first, right, below1, below2]
    for (const id of panes) await running(page, id)

    for (const [i, id] of panes.entries()) await page.evaluate(([id, data]) => window.__tether.inject(id!, data!), [id, content(i)] as const)
    await page.waitForFunction(ids => ids.every(id => window.__tether.text(id).includes('0399')), panes, { timeout: 20_000 })
    await page.waitForFunction(ids => ids.every(id => window.__tether.termOptions(id)?.renderer === 'webgl'), panes, { timeout: 20_000 })
      .catch(() => { throw new Error('the panes in view did not get WebGL: this window cannot show what a release costs') })
    const ligatures = await page.evaluate(ids => ids.map(id => window.__tether.termOptions(id)?.ligatures), panes)
    await sleep(1500)
    await frames(page)

    // ---- the measure: desk B shown, desk A's four terminals leave view ----
    await page.evaluate(() => { window.__ow!.n = 0 })
    const a = await metrics(cdp)
    await page.evaluate(id => window.__tether.switchDesk(id), deskB)
    await sleep(QUIET_MS)
    await frames(page)
    const b = await metrics(cdp)
    const reads = await page.evaluate(() => window.__ow!.n)
    const renderers = await page.evaluate(ids => ids.map(id => window.__tether.termOptions(id)?.renderer), panes)
    const hidden = await page.evaluate(() => {
      type El = { checkVisibility(o: { visibilityProperty: boolean }): boolean; querySelectorAll(s: string): ArrayLike<unknown> }
      const all = Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<El> }).querySelectorAll('.xterm'))
      const out = all.filter(x => !x.checkVisibility({ visibilityProperty: true }))
      return { terminals: out.length, rows: out.reduce((n, x) => n + x.querySelectorAll('.xterm-rows > div').length, 0), spans: out.reduce((n, x) => n + x.querySelectorAll('.xterm-rows span').length, 0) }
    })

    // ---- output while hidden, then back in view: the output is there, WebGL is back and paints ----
    const marker = 'HIDDEN-OUTPUT-MARKER'
    await page.evaluate(([id, m]) => window.__tether.inject(id!, `\r\n${m} => ok\r\n`), [first, marker] as const)
    await sleep(500)
    const hiddenAfterWrite = await page.evaluate(() => {
      const all = Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<{ checkVisibility(o: { visibilityProperty: boolean }): boolean; querySelectorAll(s: string): ArrayLike<unknown> }> }).querySelectorAll('.xterm'))
      return all.filter(x => !x.checkVisibility({ visibilityProperty: true })).reduce((n, x) => n + x.querySelectorAll('.xterm-rows span').length, 0)
    })
    await page.evaluate(id => window.__tether.switchDesk(id), deskA)
    await page.waitForFunction(ids => ids.every(id => window.__tether.termOptions(id)?.renderer === 'webgl'), panes, { timeout: 10_000 })
    await sleep(500)
    await frames(page)
    const back = await page.evaluate(([id, m]) => window.__tether.text(id!).includes(m!), [first, marker] as const)
    const paints = await page.evaluate(ids => ids.map(id => window.__tether.paint(`[data-slot-id="${id}"] .xterm-screen`, 400, 200)?.painted ?? -1), panes)

    const ms = (k: string): string => ((b[k]! - a[k]!) * 1000).toFixed(0)
    const report = [
      `scenario: desk A with ${panes.length} shells x ${LINES} lines (ligatures addon: ${ligatures.join(',')}), all on WebGL; desk B shown`,
      `A. offsetWidth reads from the switch until quiet (${QUIET_MS} ms): ${reads} (limit ${MAX_OFFSET_WIDTH_READS})`,
      `B. hidden terminals: ${hidden.terminals}, DOM row divs ${hidden.rows}, row spans ${hidden.spans} (limit ${MAX_HIDDEN_ROW_SPANS}); after output while hidden: ${hiddenAfterWrite}`,
      `C. LayoutCount +${b.LayoutCount! - a.LayoutCount!}, RecalcStyleCount +${b.RecalcStyleCount! - a.RecalcStyleCount!}, TaskDuration ${ms('TaskDuration')} ms, LayoutDuration ${ms('LayoutDuration')} ms, ScriptDuration ${ms('ScriptDuration')} ms`,
      `   renderers out of view: ${renderers.join(',')}`,
      `D. back in view: output written while hidden ${back ? 'present' : 'MISSING'}; painted px per pane ${paints.join(',')}`,
    ].join('\n')
    console.log(`\n${report}\n`)

    const failed: string[] = []
    if (renderers.some(r => r !== 'dom')) failed.push(`out of view every pane gives WebGL back (${renderers.join(',')})`)
    if (reads > MAX_OFFSET_WIDTH_READS) failed.push(`A: ${reads} offsetWidth reads at hide (≤ ${MAX_OFFSET_WIDTH_READS})`)
    if (hidden.spans > MAX_HIDDEN_ROW_SPANS) failed.push(`B: ${hidden.spans} DOM row spans built in hidden terminals (≤ ${MAX_HIDDEN_ROW_SPANS})`)
    if (hiddenAfterWrite > MAX_HIDDEN_ROW_SPANS) failed.push(`B: ${hiddenAfterWrite} DOM row spans after output while hidden (≤ ${MAX_HIDDEN_ROW_SPANS})`)
    if (!back) failed.push('D: output written while hidden is missing when shown again')
    if (paints.some(p => p < 200)) failed.push(`D: a pane back in view did not paint (${paints.join(',')})`)
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root)
    for (const d of daemons) await killOwned(d, { tree: true })
    await stopPtyd(home)
    try { rmSync(home, { recursive: true, force: true }) } catch { /* daemon files may linger a moment */ }
  }
})
