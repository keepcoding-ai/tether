// E2E of what an agent's tether:// link opens (linkBirth / linkManner / signAgentOpened), against the real tetherd on a private
// home/pipe, hidden window. The agent is a shell slot (a pane on a desk is all the daemon needs to place by); the link reaches the
// app as the OS hands it: main's `second-instance`. Without `front=1` it is quiet: born in the agent's desk, behind, the active
// tab and the desk on the screen unmoved, a sign on the tab (the core seal, `Aberto por <agente>`) and on the desk pill; with it,
// the note comes forward as ever.
//   1. a note with the slot of an agent on the desk on the screen: born there, the active tab and the desk stay, there is a sign;
//   2. the same with `front=1`: the note is the active tab;
//   3. an agent in another desk: the note is born there, the desk on the screen stays, the pill of that desk signs;
//   4. `--pad` link without front: the side bar stays closed and the desk does not change.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { noteUrl, tabUrl } from '../../app/shared/tether-url.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Note = { id: string; path: string; text: string }
type Hooks = {
  panelIds(): string[]
  slots(): SlotState[]
  text(id: string): string
  connection(): { connected: boolean; pid?: number } | undefined
  activeId(): string | undefined
  currentPane(): string | undefined
  activate(id: string): void
  activeDesk(): string
  deskOf(slotId: string): string | undefined
  switchDesk(id: string): void
  createDesk(side: 'before' | 'after', relativeTo?: string): string
  drawer(): { open: boolean; panes: string[] }
  movePaneToDrawer(slotId: string): void
  togglePad(id: string): void
  sidebars(): { left: { open?: string }; right: { open?: string }; views?: { shown: boolean }[] } | undefined
  padFrames(): { pad: string; desk?: string; panes: string[]; shown: boolean }[]
  openSlotInPad(slotId: string, padId: string): void
  detachPane(slotId: string): void
  openFile(path: string): Promise<void>
  notes(): Note[]
  runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  screenPos(id: string, needle: string): { row: number; col: number } | undefined
  cellSize(id: string): { width: number; height: number } | undefined
}
type El = { textContent: string | null; getAttribute(n: string): string | null; closest(s: string): El | null; getBoundingClientRect(): { x: number; y: number; width: number; height: number } }
declare const window: { __tether: Hooks; tether: { notice(n: unknown): void; request(r: unknown): Promise<{ t: string; slot?: SlotState }> } }
declare const document: { activeElement: El | null; querySelector(s: string): El | null; querySelectorAll(s: string): { length: number }; elementFromPoint(x: number, y: number): El | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const artifacts = join(root, 'test', 'e2e', 'artifacts')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-agbg-${process.pid}`
const DESK_PAD = 'frame-pads.desk'
const GLOBAL_PAD = 'frame-pads.global'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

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
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

const ids = (page: Page) => page.evaluate(() => window.__tether.panelIds())
const activeDesk = (page: Page) => page.evaluate(() => window.__tether.activeDesk())

/** A PowerShell in the visible desk through the chooser; returns its slot id once it runs. */
async function createShell(page: Page, cwd: string): Promise<string> {
  const before = await ids(page)
  await page.click('#btn-new')
  await page.waitForSelector('#dlg-new[open]')
  await page.fill('#dlg-new .ch-path-input', cwd)
  await page.click('#dlg-new .ch-item[data-id="powershell"]')
  await page.click('#dlg-new .btn.primary.go') // two steps: the click selects, the button opens
  await page.waitForFunction(() => document.querySelectorAll('#dlg-new[open]').length === 0)
  await page.waitForFunction(n => window.__tether.panelIds().length === n, before.length + 1)
  const id = (await ids(page)).find(x => !before.includes(x))!
  await page.waitForFunction(id => window.__tether.slots().find(s => s.slotId === id)?.status === 'running', id, { timeout: 20_000 })
  return id
}

/** A running shell the daemon knows, with no pane anywhere. */
async function bareShell(page: Page, cwd: string): Promise<string> {
  const reply = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), cwd)
  assert.equal(reply.t, 'ok')
  return reply.slot!.slotId
}

/** The OS handing a followed link to the running instance: a second launch with the link in argv. */
async function follow(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(({ app }, url) => { app.emit('second-instance', {}, [process.execPath, url], process.cwd()) }, url)
}

/** The pane has the keyboard, and the point at its middle is that pane (its place is open and on top). */
async function expectUp(page: Page, id: string): Promise<void> {
  await page.waitForFunction(id => {
    const el = document.querySelector(`.panel[data-slot-id="${id}"]`)
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (r.width < 50 || r.height < 50) return false
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.panel')?.getAttribute('data-slot-id')
    const focused = document.activeElement?.closest('.panel')?.getAttribute('data-slot-id')
    return hit === id && focused === id
  }, id)
}

async function clipboardText(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ clipboard }) => clipboard.readText())
}


const noteIn = (page: Page, path: string) => page.evaluate(p => window.__tether.notes().find(n => n.path.toLowerCase() === p.toLowerCase()), path)
const snapshot = (page: Page) => page.evaluate(() => ({ desk: window.__tether.activeDesk(), active: window.__tether.activeId(), sidebars: { left: window.__tether.sidebars()?.left, right: window.__tether.sidebars()?.right, viewsShown: window.__tether.sidebars()?.views?.filter(v => v.shown).length }, shown: window.__tether.padFrames().filter(f => f.shown).map(f => f.pad) }))

test('agent links: without front a note is born behind in the agent\'s desk and signs; with front it comes forward; a pad link stays closed', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  mkdirSync(artifacts, { recursive: true })
  const home = mkdtempSync(join(tmpdir(), 'tether-ab-'))
  const base = mkdtempSync(join(tmpdir(), 'tether-abf-'))
  const files = ['um', 'dois', 'tres', 'quatro'].map(n => join(base, `${n}.md`))
  for (const f of files) writeFileSync(f, `# ${f}\n`)
  const [fOne, fFront, fOther, fPad] = files as [string, string, string, string]
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    // desk 1 (on the screen): the agent and another shell, the other one active. desk 2: another agent.
    const desk1 = await activeDesk(page)
    const agent1 = await createShell(page, base)
    const other = await createShell(page, base)
    const desk2 = await page.evaluate(d => window.__tether.createDesk('after', d), desk1)
    await page.evaluate(d => window.__tether.switchDesk(d), desk2)
    const agent2 = await createShell(page, base)
    await page.evaluate(d => window.__tether.switchDesk(d), desk1)
    await page.evaluate(id => window.__tether.activate(id), other)
    await page.waitForFunction(id => window.__tether.activeId() === id, other)
    assert.equal(await page.evaluate(id => window.__tether.deskOf(id), agent1), desk1)
    await sleep(1500) // the desk map reaches tetherd asynchronously; the placement answer reads it
    const calm = await snapshot(page)

    // ---- 1. no front, the agent's desk is the one on the screen ----
    console.log('step 1')
    await follow(app, noteUrl(fOne, undefined, agent1))
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const n1 = (await noteIn(page, fOne))!
    assert.equal(await page.evaluate(id => window.__tether.deskOf(id), n1.id), desk1, 'born in the agent\'s desk')
    await sleep(400)
    assert.deepEqual(await snapshot(page), calm, 'the active tab, the desk and the side bars did not move')
    await page.waitForFunction(d => document.querySelector(`#desk-switch .seg[data-desk="${d}"] .cnt.desk-badge`)?.textContent === '1', desk1)
    assert.deepEqual(await snapshot(page), calm, 'the sign moved nothing')
    // The seal goes out when the note is seen.
    await page.evaluate(id => window.__tether.activate(id), n1.id)
    await page.waitForFunction(d => !document.querySelector(`#desk-switch .seg[data-desk="${d}"] .cnt.desk-badge`), desk1)
    await page.evaluate(id => window.__tether.activate(id), other)
    await page.waitForFunction(id => window.__tether.activeId() === id, other)

    // ---- 2. front=1, the same agent: the note is the active tab ----
    console.log('step 2')
    await follow(app, noteUrl(fFront, undefined, agent1, true))
    const n2 = await page.waitForFunction(p => window.__tether.notes().find(n => n.path.toLowerCase() === p.toLowerCase())?.id, fFront).then(h => h.jsonValue())
    await page.waitForFunction(id => window.__tether.activeId() === id, n2)
    assert.equal(await activeDesk(page), desk1)
    await sleep(300)
    assert.equal(await page.locator(`#desk-switch .seg[data-desk="${desk1}"] .cnt.desk-badge`).count(), 0, 'in front: no sign')

    // ---- 3. an agent in another desk, no front: born there, the desk on the screen stays, that desk's pill signs ----
    console.log('step 3')
    await follow(app, noteUrl(fOther, undefined, agent2))
    const n3 = await page.waitForFunction(p => window.__tether.notes().find(n => n.path.toLowerCase() === p.toLowerCase())?.id, fOther).then(h => h.jsonValue())
    assert.equal(await page.evaluate(id => window.__tether.deskOf(id!), n3), desk2, 'born in the agent desk')
    await page.waitForFunction(d => document.querySelector(`#desk-switch .seg[data-desk="${d}"] .cnt.desk-badge`)?.textContent === '1', desk2)
    await sleep(300)
    assert.equal(await activeDesk(page), desk1, 'the desk on the screen did not change')
    assert.equal(await page.evaluate(() => window.__tether.activeId()), n2, 'the active tab did not change')

    // ---- 4. a pad link without front: the pad is mounted, nothing opens, the desk stays ----
    console.log('step 4')
    const before = await snapshot(page)
    await follow(app, noteUrl(fPad, { scope: 'desk', slot: agent1 }))
    await page.waitForFunction(p => window.__tether.padFrames().some(f => f.panes.length > 0) || window.__tether.notes().some(n => n.path.toLowerCase() === p.toLowerCase()), fPad)
    await sleep(500)
    assert.deepEqual(await snapshot(page), before, 'no side bar opened, no desk switched, nothing took the front')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const dir of [home, base]) for (let i = 0; i < 5; i++) {
      try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
