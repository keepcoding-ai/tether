// E2E of a screen rebuilt from the host ring: the ring keeps only the last 256k characters, so a program that drew its
// footer once and then only updated a counter in place (fixtures/footer-once.cjs) leaves a ring with no footer. Writing
// that ring into an empty xterm does not bring the footer back; the program must be asked to draw its screen again.
//   1. reload with the pane in view: the rebuilt screen asks the program to redraw exactly once (the pty goes one row
//      less, then back: two signals for one request), and the footer is there;
//   2. reload with the pane in a hidden tab: no redraw while hidden; once shown, exactly one, and the footer is there.
// It counts redraws (the program's log), it does not time them.
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE; every kill by identity; hidden windows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type Page, type ElectronApplication } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { stopPtyd } from './ptyd-driver.ts'

declare const window: {
  tether: { request(b: unknown): Promise<{ t: string }> }
  __tether: { connection(): { pid?: number } | undefined; panelIds(): string[]; activate(id: string): void; text(id: string): string; termMounted(id: string): boolean }
}
declare const document: { querySelectorAll(s: string): { length: number } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const UPDATES = 20_000 // ~17 characters each: ~340k, past the 256k ring

interface Session { app: ElectronApplication; page: Page; home: string; daemons: Owned[] }

async function open(tag: string): Promise<Session> {
  const home = mkdtempSync(join(tmpdir(), `tether-${tag}-`))
  copyFileSync(join(import.meta.dirname, 'fixtures', 'footer-once.cjs'), join(home, 'footer-once.cjs'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('TETHER')) env[k] = v
  env.TETHER_PIPE = `\\\\.\\pipe\\tether-${tag}-${process.pid}`
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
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

/** A pane made as the person makes it ("+ Novo painel") with `profile`. */
async function pane(s: Session, profile: string): Promise<string> {
  const before = await s.page.evaluate(() => window.__tether.panelIds())
  await s.page.click('#btn-new')
  await s.page.waitForSelector('#dlg-new[open]')
  await s.page.fill('#dlg-new .ch-path-input', s.home)
  await s.page.click(`#dlg-new .ch-item[data-id="${profile}"]`)
  await s.page.click('#dlg-new .btn.primary.go')
  await s.page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await s.page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await s.page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

/** Saves the profile "Footer" (a shell whose program is footer-once.cjs); returns its log. */
async function footerProfile(s: Session, name = 'Footer'): Promise<string> {
  const log = join(s.home, `${name}.log`)
  const saved = await s.page.evaluate(([node, script, n, log, name]) => window.tether.request({ t: 'profile-save', profile: { name: name!, agent: 'shell', args: [], shell: { command: node, args: [script, n, log] } } }), [process.execPath, join(s.home, 'footer-once.cjs'), String(UPDATES), log, name] as const)
  assert.equal(saved.t, 'ok', 'the profile was saved')
  await sleep(1000)
  return log
}

const redraws = (log: string): string[] => readFileSync(log, 'utf8').split('\n').map(l => / redraw (\d+x\d+)$/.exec(l)?.[1]).filter((x): x is string => !!x)
/** One redraw asked of the program: the pty goes one row less, then back to its size (two signals, one request). */
function assertOneRequest(seen: string[], what: string): void {
  assert.equal(seen.length, 2, `${what}: one request (two sizes), got ${seen.join(' → ')}`)
  const [c1, r1] = seen[0]!.split('x').map(Number)
  assert.equal(seen[1], `${c1}x${r1! + 1}`, `${what}: one row less, then the real size`)
}
async function waitDone(log: string): Promise<void> {
  const deadline = Date.now() + 30_000
  while (!(existsSync(log) && readFileSync(log, 'utf8').includes(' done')) && Date.now() < deadline) await sleep(100)
  assert.ok(readFileSync(log, 'utf8').includes(' done'), 'the program went past the ring')
}
const hasFooter = (s: Session, id: string): Promise<boolean> => s.page.evaluate(id => window.__tether.text(id).includes('STATUS-FOOTER'), id)

async function reload(s: Session, id: string): Promise<void> {
  await s.page.reload()
  await s.page.waitForSelector('#conn.on', { timeout: 30_000 })
  await s.page.waitForFunction(id => window.__tether.panelIds().includes(id) && window.__tether.termMounted(id), id, { timeout: 30_000 })
}

test('redraw: a screen rebuilt in view asks the program to redraw once, and its footer is back', { timeout: 180_000 }, async () => {
  const s = await open('redraw-view')
  try {
    const log = await footerProfile(s)
    const a = await pane(s, 'footer')
    await waitDone(log)
    await sleep(1500)
    const before = redraws(log)
    await reload(s, a)
    await sleep(3000)
    const after = redraws(log).slice(before.length)
    const footer = await hasFooter(s, a)
    console.log(`in view: sizes after the rebuild ${after.join(' → ')}; footer on screen ${footer}`)
    assert.ok(footer, 'the footer is on the rebuilt screen')
    assertOneRequest(after, 'in view')
  } finally { await close(s) }
})

test('redraw: a screen rebuilt in a hidden tab redraws nothing until shown, then once', { timeout: 180_000 }, async () => {
  const s = await open('redraw-hidden')
  try {
    const log = await footerProfile(s)
    const a = await pane(s, 'footer')
    await waitDone(log)
    await footerProfile(s, 'Other')
    const b = await pane(s, 'other') // the active tab now; a is behind it
    await sleep(2500)
    const before = redraws(log)
    await reload(s, a)
    await sleep(3000)
    const hidden = redraws(log).slice(before.length)
    await s.page.evaluate(id => window.__tether.activate(id), a)
    await sleep(3000)
    const shown = redraws(log).slice(before.length + hidden.length)
    const footer = await hasFooter(s, a)
    console.log(`hidden: sizes while hidden ${hidden.join(' → ')}; once shown ${shown.join(' → ')}; footer on screen ${footer}; other tab ${b}`)
    assert.deepEqual(hidden, [], 'no redraw while hidden')
    assert.ok(footer, 'the footer is on the rebuilt screen once shown')
    assertOneRequest(shown, 'once shown')
  } finally { await close(s) }
})
