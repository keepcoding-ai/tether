// E2E print test of a terminal OUT OF VIEW: what a program writes while its pane is hidden lands in the buffer as it would
// in a pane always in view. The program (fixtures/live-footer.cjs) writes like Claude Code: paragraphs wrapped at the
// terminal's width and a live footer erased and drawn again in place with cursor-up/erase-line on every tick. If the
// xterm and the pty ever disagree on the width while it writes, the erase misses lines and copies of the footer pile up in
// the scrollback (with cut and stitched lines): the defect seen on 06/12, after the window was reloaded with Claude Code
// working in a hidden tab.
//   1. reload with the program writing in a hidden tab: the new pane mounts out of view and cannot measure (display:none);
//      it must not impose a size on the pty (xterm's default 80×24 did, through the attach), and once shown the buffer has
//      no footer copy and every paragraph once, in order;
//   2. a pane on a hidden desk while the window shrinks: out of view it keeps the grid it had (its output is paused, so
//      a reflow now would put the output it missed, made at the old size, over a screen already reflowed: lines of the
//      history were lost); once shown, after that output is written, it takes the grid a pane in view gets. Every
//      paragraph once, in order; the footer lines left are the same the same shrink leaves in view (the program erases
//      by the lines it drew, which the reflow of a shrink makes too few: the program's own, not the pane's).
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE; every kill by identity; hidden windows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { SCROLLBACK_RANGE } from '../../app/shared/terminal-theme.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

type Size = { cols: number; rows: number }
declare const window: {
  tether: { notice(n: unknown): void; request(b: unknown): Promise<{ t: string }> }
  __tether: {
    connection(): { pid?: number } | undefined
    panelIds(): string[]
    activate(id: string): void
    text(id: string): string
    termSize(id: string): Size | undefined
    termMounted(id: string): boolean
    desks(): { id: string; panes: string[] }[]
    switchDesk(id: string): void
    createSlotOn(spec: { deskId: string; kind: string; cwd: string; profileId?: string }): Promise<{ paneId: string } | { error: string }>
  }
}
declare const document: { querySelectorAll(s: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const MS_PER_TICK = 40

interface Session { app: ElectronApplication; page: Page; home: string; daemons: Owned[] }

async function open(tag: string): Promise<Session> {
  const home = mkdtempSync(join(tmpdir(), `tether-${tag}-`))
  copyFileSync(join(import.meta.dirname, 'fixtures', 'live-footer.cjs'), join(home, 'live-footer.cjs'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ terminal: { scrollback: SCROLLBACK_RANGE.max } }))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = `\\\\.\\pipe\\tether-${tag}-${process.pid}`
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_E2E_SCALE = '1.25' // the DOM renderer's cell differs most from WebGL's at a fractional scale
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  const s: Session = { app, page, home, daemons: [] }
  s.daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
  return s
}

async function close(s: Session): Promise<void> {
  await killElectron(s.app, root).catch(e => console.error(String(e)))
  await stopPtyd(s.home).catch(e => console.error(String(e)))
  for (const d of s.daemons) await killOwned(d, { tree: true })
  for (let i = 0; i < 5; i++) { try { rmSync(s.home, { recursive: true, force: true }); break } catch { await sleep(300) } }
}

/** A shell made as the person makes it ("+ Novo painel"), so the layout keeps it across a reload. */
async function shell(s: Session, profile = 'powershell'): Promise<string> {
  const before = await s.page.evaluate(() => window.__tether.panelIds())
  await s.page.click('#btn-new')
  await s.page.waitForSelector('#dlg-new[open]')
  await s.page.fill('#dlg-new .ch-path-input', s.home)
  await s.page.click(`#dlg-new .ch-item[data-id="${profile}"]`)
  await s.page.click('#dlg-new .btn.primary.go')
  await s.page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await s.page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  const id = (await s.page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
  await s.page.waitForSelector(`.panel[data-slot-id="${id}"] .xterm-helper-textarea`, { state: 'attached' })
  return id
}

const size = (s: Session, id: string): Promise<Size | undefined> => s.page.evaluate(id => window.__tether.termSize(id), id)

/** Starts the program in the pane: `ticks` ticks, a paragraph every 5; returns its log file (start, resize, done lines). */
async function runProgram(s: Session, id: string, ticks: number): Promise<string> {
  const log = join(s.home, `footer-${id}.log`)
  await s.page.evaluate(([id, cmd]) => window.tether.notice({ t: 'input', slotId: id, data: cmd }), [id, `cls; node "${join(s.home, 'live-footer.cjs')}" ${ticks} ${MS_PER_TICK} "${log}"\r`] as const)
  const deadline = Date.now() + 15_000
  while (!existsSync(log) && Date.now() < deadline) await sleep(100)
  assert.ok(existsSync(log), 'the program started')
  return log
}

/** The sizes the program was given: its start size, then every resize, as `colsxrows`. */
function sizesSeen(log: string): string[] {
  return readFileSync(log, 'utf8').split('\n').map(l => /^\d+ (?:start|resize) (\d+x\d+)$/.exec(l)?.[1]).filter((x): x is string => !!x)
}

const footerLines = (text: string): string[] => text.split('\n').filter(l => l.includes('FOOTER'))

/** The buffer has no footer left behind and every paragraph once, in order (its END marker), up to the program's DONE. */
function assertPrinted(text: string, paragraphs: number, what: string): void {
  const footers = footerLines(text)
  assert.equal(footers.length, 0, `${what}: ${footers.length} footer line(s) left in the buffer, e.g. ${JSON.stringify(footers.slice(0, 3))}`)
  assertParagraphs(text, paragraphs, what)
}

/** Every paragraph once, in order (its END marker), up to the program's DONE. */
function assertParagraphs(text: string, paragraphs: number, what: string): void {
  const ends = text.match(/END\d{4}/g) ?? []
  const want = Array.from({ length: paragraphs }, (_, i) => `END${String(i + 1).padStart(4, '0')}`)
  assert.deepEqual(ends, want, `${what}: every paragraph once, in order`)
  assert.equal(text.split('DONE').length, 2, `${what}: DONE once`)
}

test('print: a reload with a program writing in a hidden tab leaves its buffer as if it had been in view', { timeout: 240_000 }, async () => {
  const s = await open('print-reload')
  try {
    const a = await shell(s)
    const b = await shell(s) // the active tab now; a is behind it
    await s.page.evaluate(id => window.__tether.activate(id), a)
    await sleep(1500)
    const measured = await size(s, a)
    assert.ok(measured && measured.cols > 100, `the pane measured its grid in view (${JSON.stringify(measured)})`)
    const ticks = 500 // 20 s: it writes through the reload and the hidden time, and ends after the tab is shown
    const log = await runProgram(s, a, ticks)
    await sleep(1500)
    await s.page.evaluate(id => window.__tether.activate(id), b)
    await sleep(2500) // hidden (reported after HIDE_DELAY_MS) and the layout saved
    await s.page.reload()
    await s.page.waitForSelector('#conn.on', { timeout: 30_000 })
    await s.page.waitForFunction(id => window.__tether.panelIds().includes(id) && window.__tether.termMounted(id), a, { timeout: 30_000 })
    await sleep(5000) // the program keeps writing into the hidden tab of the new window
    const hidden = await size(s, a)
    await s.page.evaluate(id => window.__tether.activate(id), a)
    await s.page.waitForFunction(id => window.__tether.text(id).includes('DONE'), a, { timeout: 40_000 })
    await sleep(800)
    const seen = sizesSeen(log)
    const text = await s.page.evaluate(id => window.__tether.text(id), a)
    console.log(`measured ${measured.cols}x${measured.rows}; xterm out of view after the reload ${hidden?.cols}x${hidden?.rows}; sizes the program saw: ${seen.join(' → ')}; footer lines left: ${text.split('\n').filter(l => l.includes('FOOTER')).length}`)
    const want = `${measured.cols}x${measured.rows}`
    assert.deepEqual(seen.filter(x => x !== want), [], `the program only ever saw the measured size ${want} (no size imposed by a pane that had not measured)`)
    assertPrinted(text, ticks / 5, 'after the reload')
  } finally { await close(s) }
})

test('print: a pane on a hidden desk keeps its grid while the window shrinks and takes the new one once shown, after what it missed', { timeout: 240_000 }, async () => {
  const s = await open('print-desk')
  try {
    const a = await shell(s)
    await s.page.keyboard.press('Control+Shift+N')
    await s.page.waitForFunction(() => window.__tether.desks().length === 2)
    const b = await shell(s)
    const desks = await s.page.evaluate(() => window.__tether.desks())
    const deskA = desks.find(d => d.panes.includes(a))!.id
    const deskB = desks.find(d => d.panes.includes(b))!.id
    const shrink = (): Promise<void> => s.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; const [x, y] = w.getSize(); w.setSize(x! - 200, y!) })
    await s.page.evaluate(id => window.__tether.switchDesk(id), deskA)
    await sleep(1500)
    const before = await size(s, a)
    assert.ok(before && before.cols > 100, `the pane measured its grid in view (${JSON.stringify(before)})`)
    const ticks = 400
    const log = await runProgram(s, a, ticks)
    await sleep(1000)
    await s.page.evaluate(id => window.__tether.switchDesk(id), deskB)
    await sleep(1500) // desk A out of view (reported after HIDE_DELAY_MS): its output paused, its WebGL released
    await shrink()
    await sleep(1500)
    const hiddenA = await size(s, a)
    const shownB = await size(s, b)
    await s.page.evaluate(id => window.__tether.switchDesk(id), deskA)
    await s.page.waitForFunction(id => window.__tether.text(id).includes('DONE'), a, { timeout: 40_000 })
    await sleep(800)
    const shownA = await size(s, a)
    const seen = sizesSeen(log)
    const text = await s.page.evaluate(id => window.__tether.text(id), a)
    console.log(`in view ${before.cols}x${before.rows}; after the shrink: hidden pane ${hiddenA?.cols}x${hiddenA?.rows}, pane in view ${shownB?.cols}x${shownB?.rows}, hidden pane once shown ${shownA?.cols}x${shownA?.rows}; sizes the program saw: ${seen.join(' → ')}; footer lines left: ${footerLines(text).length}`)
    assert.deepEqual(hiddenA, before, 'out of view, the pane keeps the grid it had in view (never resized, never unmeasured)')
    assert.deepEqual(shownA, shownB, 'back in view, it takes the grid a pane in view of the same width has')
    assert.deepEqual(seen, [`${before.cols}x${before.rows}`, `${shownA!.cols}x${shownA!.rows}`], 'the program saw the old grid, then the new one once (when the pane was shown)')
    assertParagraphs(text, ticks / 5, 'after a shrink out of view')

    // The same shrink with the pane in view (desk B): the footer lines it leaves are the program's (erase by the lines it
    // drew, too few after the reflow), and a shrink out of view must leave no more than that.
    const inViewTicks = 150
    await s.page.evaluate(id => window.__tether.switchDesk(id), deskB)
    await sleep(1500)
    const logB = await runProgram(s, b, inViewTicks)
    await sleep(2500)
    await shrink()
    await s.page.waitForFunction(id => window.__tether.text(id).includes('DONE'), b, { timeout: 40_000 })
    await sleep(800)
    const textB = await s.page.evaluate(id => window.__tether.text(id), b)
    console.log(`the same shrink in view: sizes the program saw: ${sizesSeen(logB).join(' → ')}; footer lines left: ${footerLines(textB).length}`)
    assertParagraphs(textB, inViewTicks / 5, 'after a shrink in view')
    assert.equal(footerLines(text).length, footerLines(textB).length, 'a shrink out of view leaves the footer lines the same shrink leaves in view')
  } finally { await close(s) }
})

test('print: a new tab whose program writes from the start is born at the grid it shows', { timeout: 240_000 }, async () => {
  const s = await open('print-new')
  try {
    const a = await shell(s)
    await sleep(1500)
    const beside = await size(s, a)
    assert.ok(beside && beside.cols > 100, `the pane beside measured its grid in view (${JSON.stringify(beside)})`)
    // A shell profile whose "shell" is the program itself: it writes from the instant the pty exists.
    const ticks = 100
    const log = join(s.home, 'footer-new.log')
    const saved = await s.page.evaluate(([node, script, log, ticks, ms]) => window.tether.request({ t: 'profile-save', profile: { name: 'Live', agent: 'shell', args: [], shell: { command: node, args: [script, ticks, ms, log] } } }), [process.execPath, join(s.home, 'live-footer.cjs'), log, String(ticks), String(MS_PER_TICK)] as const)
    assert.equal(saved.t, 'ok', 'the profile was saved')
    const b = await shell(s, 'live') // a tab in a's group (the chooser's default place)
    await s.page.waitForFunction(id => window.__tether.text(id).includes('DONE'), b, { timeout: 40_000 })
    await sleep(800)
    const shown = await size(s, b)
    const seen = sizesSeen(log)
    const text = await s.page.evaluate(id => window.__tether.text(id), b)
    console.log(`grid beside ${beside.cols}x${beside.rows}; new tab ${shown?.cols}x${shown?.rows}; sizes the program saw: ${seen.join(' → ')}; footer lines left: ${text.split('\n').filter(l => l.includes('FOOTER')).length}`)
    assert.deepEqual(shown, beside, 'the new tab has the grid of the tab beside it')
    assert.deepEqual(seen, [`${shown!.cols}x${shown!.rows}`], 'the program only ever saw the grid its tab shows (born at it, never resized)')
    assertPrinted(text, ticks / 5, 'new tab')
  } finally { await close(s) }
})

/** Saves the profile "Live" (a shell whose program is live-footer.cjs) and returns the log file it writes. */
async function liveProfile(s: Session, ticks: number): Promise<string> {
  const log = join(s.home, 'footer-live.log')
  const saved = await s.page.evaluate(([node, script, log, ticks, ms]) => window.tether.request({ t: 'profile-save', profile: { name: 'Live', agent: 'shell', args: [], shell: { command: node, args: [script, ticks, ms, log] } } }), [process.execPath, join(s.home, 'live-footer.cjs'), log, String(ticks), String(MS_PER_TICK)] as const)
  assert.equal(saved.t, 'ok', 'the profile was saved')
  await sleep(1000) // the window learns the profile from the daemon's broadcast
  return log
}

for (const placement of ['right', 'below'] as const) test(`print: a pane born as a split (${placement}) of the pane beside is born at the grid it shows`, { timeout: 240_000 }, async () => {
  const s = await open(`print-split-${placement}`)
  try {
    const a = await shell(s)
    await sleep(1500)
    const ticks = 100
    const log = await liveProfile(s, ticks)
    const widths = (): Promise<number[]> => s.page.evaluate(() => Array.from((document as unknown as { querySelectorAll(s: string): ArrayLike<{ clientWidth: number }> }).querySelectorAll('.dv-content-container'), e => e.clientWidth))
    const widthBefore = await widths()
    const before = await s.page.evaluate(() => window.__tether.panelIds())
    await s.page.click('#btn-new')
    await s.page.waitForSelector('#dlg-new[open]')
    await s.page.click('#dlg-new .where-sum')
    await s.page.click(`#dlg-new .placement[data-level="pane"][data-placement="${placement}"]`)
    await s.page.fill('#dlg-new .ch-path-input', s.home)
    await s.page.click('#dlg-new .ch-item[data-id="live"]')
    await s.page.click('#dlg-new .btn.primary.go')
    await s.page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
    await s.page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
    const b = (await s.page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
    await s.page.waitForFunction(id => window.__tether.text(id).includes('DONE'), b, { timeout: 40_000 })
    await sleep(800)
    const shown = await size(s, b)
    const seen = sizesSeen(log)
    console.log(`content widths before ${widthBefore.join(',')} after ${(await widths()).join(',')}`)
    console.log(`split: pane ${shown?.cols}x${shown?.rows}; sizes the program saw: ${seen.join(' → ')}`)
    assert.ok(shown && (placement === 'right' ? shown.cols < 100 : shown.rows < 25), `it is a split (${JSON.stringify(shown)})`)
    assert.equal(seen[0], `${shown!.cols}x${shown!.rows}`, 'the program started at the grid the split shows (not 120x30)')
    assert.equal(a === b, false)
  } finally { await close(s) }
})

test('print: a pane an extension creates in another desk is born at the grid that desk shows', { timeout: 240_000 }, async () => {
  const s = await open('print-other-desk')
  try {
    const a = await shell(s)
    await s.page.keyboard.press('Control+Shift+N')
    await s.page.waitForFunction(() => window.__tether.desks().length === 2)
    const b = await shell(s)
    await sleep(1500)
    const beside = await size(s, b)
    assert.ok(beside && beside.cols > 100, `the pane of the other desk measured its grid in view (${JSON.stringify(beside)})`)
    const desks = await s.page.evaluate(() => window.__tether.desks())
    const deskA = desks.find(d => d.panes.includes(a))!.id
    const deskB = desks.find(d => d.panes.includes(b))!.id
    await s.page.evaluate(id => window.__tether.switchDesk(id), deskA)
    await sleep(1500) // desk B out of view
    const ticks = 100
    const log = await liveProfile(s, ticks)
    const made = await s.page.evaluate(([deskId, cwd]) => window.__tether.createSlotOn({ deskId: deskId!, kind: 'shell', cwd: cwd!, profileId: 'live' }), [deskB, s.home] as const)
    assert.ok('paneId' in made, `created ${JSON.stringify(made)}`)
    const c = (made as { paneId: string }).paneId
    const deadline = Date.now() + 15_000
    while (!existsSync(log) && Date.now() < deadline) await sleep(100)
    assert.ok(existsSync(log), 'the program of the new pane started')
    await s.page.evaluate(id => window.__tether.switchDesk(id), deskB)
    await sleep(2500)
    const shown = await size(s, c)
    const seen = sizesSeen(log)
    console.log(`other desk: neighbour ${beside.cols}x${beside.rows}; new pane ${shown?.cols}x${shown?.rows}; sizes the program saw: ${seen.join(' → ')}`)
    assert.deepEqual(shown, beside, 'the pane has the grid its desk shows')
    assert.equal(seen[0], `${beside.cols}x${beside.rows}`, 'the program started at that grid (not 120x30)')
  } finally { await close(s) }
})
