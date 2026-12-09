// E2E of the invariant "a pane never enters its own panel pad" (frame-pads.panel@<id> holding <id>): a pane inside its own
// pad sits in no desk, so no list, move or link finds it again. Three doors, real tetherd on a private home/pipe, hidden
// window, CLAUDE* stripped:
//   a. dragging the focused terminal's tab into its own panel pad (shown on the side bar): refused, it stays on the desk;
//      a drop on the pad group's top edge (a split) is refused too;
//   b. "Mover…" for the focused terminal does not offer its own panel pad;
//   c. `tether focus <note> --pad panel --slot <the note's own id>` is refused with the cause and the next step, and the
//      note stays on the desk.
// Every kill goes through test/kill.ts (pid + creation time).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { noteUrl } from '../../app/shared/tether-url.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  slots(): SlotState[]
  connection(): { connected: boolean; pid?: number } | undefined
  openSlot(id: string): void
  activatePanel(id: string): void
  focusablePanel(): string | undefined
  togglePad(id: string): void
  padFrames(): { pad: string; desk?: string; panes: string[]; shown: boolean }[]
  deskOf(slotId: string): string | undefined
  moveTree(paneId?: string): { id: string; kind: string }[]
  notes(): { id: string }[]
}
declare const window: { __tether: Hooks; tether: { request(body: unknown): Promise<{ t: string; slot?: SlotState }> } }
declare const document: { querySelector(sel: string): { getBoundingClientRect(): { x: number; y: number; width: number; height: number } } | null }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-padself-${process.pid}`
const PANEL_PAD = 'frame-pads.panel'

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const tab = (id: string): string => `.tether-tab[data-slot="${id}"]`
const groupContent = (id: string, scope = ''): string => `${scope} .dv-groupview:has(${tab(id)}) .dv-content-container`.trim()

type Pt = { x: number; y: number }
async function point(page: Page, selector: string, fx = 0.5, fy = 0.5): Promise<Pt> {
  const r = await page.evaluate(sel => { const b = document.querySelector(sel)?.getBoundingClientRect(); return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined }, selector)
  assert.ok(r, `nothing at ${selector}`)
  return { x: r.x + r.width * fx, y: r.y + r.height * fy }
}

/** A real mouse drag (HTML5 drag and drop through Chromium). */
async function drag(page: Page, from: Pt, to: Pt): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 3 })
  await page.mouse.move(to.x, to.y, { steps: 15 })
  await sleep(120)
  await page.mouse.up()
  await sleep(400) // the move runs once the drag is over
}

/** Waits until `selector`'s box is laid out and holds still across a few frames. */
async function settled(page: Page, selector: string): Promise<void> {
  await page.waitForFunction(sel => {
    const w = window as unknown as { __settle?: { key: string; n: number } }
    const r = document.querySelector(sel)?.getBoundingClientRect()
    if (!r || r.width < 100 || r.height < 100) return false
    const key = `${r.x},${r.y},${r.width},${r.height}`
    w.__settle = w.__settle?.key === key ? { key, n: w.__settle.n + 1 } : { key, n: 0 }
    return w.__settle.n >= 3
  }, selector, { polling: 'raf', timeout: 5000 })
}

test('a pane never enters its own panel pad: drag, Mover and link refused', { timeout: 240_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-padself-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser', 'explorer'] } }))
  const repo = mkdtempSync(join(tmpdir(), 'tether-padself-repo-'))
  mkdirSync(join(repo, '.git'))
  const file = join(repo, 'todo.md')
  writeFileSync(file, '# Todo: prova\n')
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
    env.TETHER_PIPE = pipe
    env.TETHER_HOME = home
    env.TETHER_E2E_HIDDEN = '1'
    delete env.TETHER_CLAUDE_ARGS
    app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await page.waitForSelector('#conn.on', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const follow = (url: string) => app!.evaluate(({ app }, url) => { app.emit('second-instance', {}, [process.execPath, url], process.cwd()) }, url)
    // Each door is checked on its own and all are told at the end, so one refusal missing does not hide the others.
    const fails: string[] = []
    const check = (ok: boolean, msg: string): void => { if (!ok) fails.push(msg) }
    const inPanelPad = (id: string) => page.evaluate(([p, id]) => window.__tether.padFrames().some(f => f.pad === p && f.panes.includes(id!)), [PANEL_PAD, id] as const)

    // A shell on the desk, in focus: the panel pad follows it.
    const reply = await page.evaluate(cwd => window.tether.request({ t: 'create', kind: 'shell', cwd, start: true }), repo)
    assert.equal(reply.t, 'ok')
    const a = reply.slot!.slotId
    await page.waitForFunction(id => typeof window.__tether.slots().find(s => s.slotId === id)?.pid === 'number', a, { timeout: 20_000 })
    await page.evaluate(id => window.__tether.openSlot(id), a)
    await page.waitForSelector(tab(a))
    await page.evaluate(id => window.__tether.activatePanel(id), a)
    await page.waitForFunction(id => window.__tether.focusablePanel() === id, a)
    const desk = await page.evaluate(id => window.__tether.deskOf(id), a)
    assert.ok(desk, 'the shell starts on a desk')

    // ---- b. "Mover…" for the owner does not offer its own panel pad (the desk pad is still offered) ----
    const scopes = (await page.evaluate(id => window.__tether.moveTree(id), a)).map(s => s.id)
    assert.ok(scopes.includes('pad:frame-pads.desk@' + desk), `the desk pad is offered: ${scopes.join(', ')}`)
    check(!scopes.includes(`pad:${PANEL_PAD}@${a}`), `b. its own panel pad is offered: ${scopes.join(', ')}`)

    // ---- a. the owner's tab dragged into its own panel pad, open on the side bar ----
    await page.evaluate(id => window.__tether.togglePad(id), PANEL_PAD)
    await page.waitForFunction(p => window.__tether.padFrames().some(f => f.pad === p && f.shown && f.panes.length > 0), PANEL_PAD)
    const seed = (await page.evaluate(p => window.__tether.padFrames().find(f => f.pad === p && f.shown)!, PANEL_PAD)).panes[0]!
    await settled(page, groupContent(seed, '.pad-frames'))
    await drag(page, await point(page, tab(a)), await point(page, groupContent(seed, '.pad-frames')))
    const middle = !(await inPanelPad(a)) && (await page.evaluate(id => window.__tether.deskOf(id), a)) === desk
    check(middle, 'a. dropped in the middle of its own pad: the owner entered it')
    if (middle) {
      // On the group's top edge (a split above, the shape the defect left in layout.json).
      await settled(page, groupContent(seed, '.pad-frames'))
      await drag(page, await point(page, tab(a)), await point(page, groupContent(seed, '.pad-frames'), 0.5, 0.08))
      check(!(await inPanelPad(a)) && (await page.evaluate(id => window.__tether.deskOf(id), a)) === desk, 'a. dropped on the top edge of its own pad: the owner entered it')
    }

    // ---- c. focus <note> --pad panel --slot <the note itself> ----
    await follow(noteUrl(file))
    await page.waitForFunction(() => window.__tether.notes().length === 1)
    const note = (await page.evaluate(() => window.__tether.notes()))[0]!.id
    assert.ok(await page.evaluate(id => window.__tether.deskOf(id), note), 'the note starts on a desk')
    await follow(noteUrl(file, { scope: 'panel', slot: note }))
    const dlg = page.locator('dialog.ask[data-dialog="file-open-failed"][open]')
    const shown = await dlg.waitFor({ timeout: 8_000 }).then(() => true, () => false)
    const text = shown ? (await dlg.textContent()) ?? '' : ''
    check(shown && text.includes(note) && text.includes(`${PANEL_PAD}@${note}`) && text.includes('--pad desk'), `c. no refusal naming the pane, the pad and the next step (dialog: ${shown ? text : 'none'})`)
    check(!(await inPanelPad(note)) && !!(await page.evaluate(id => window.__tether.deskOf(id), note)), 'c. the note entered its own pad')
    assert.deepEqual(fails, [])
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) await killOwned(d, { tree: true })
  }
})
