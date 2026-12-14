// E2E of the SCOPE of a style recalculation: a change inside a pane must restyle its own neighbourhood, never the workbench
// or a whole dock. In the live window (~16k elements) every node inserted or removed inside a desk was answered by a
// recalculation of the whole document (100+ ms each, forced by the next layout read): a `:has()` anchored on a big ancestor
// (`#workbench`, `.frame-dock`) is re-evaluated on any mutation below it, and Blink keeps ONE invalidation set for `:has()`,
// so that anchor invalidates its whole subtree.
// The window here is small (a few thousand elements), so the test COUNTS, independent of machine speed: for each mutation it
// forces a style recalculation right after it and reads from the trace (devtools.timeline `UpdateLayoutTree`, args.elementCount)
// how many elements were resolved. Scenario: two desks; the first with a frame split in two groups plus a second frame, the
// second with one frame (it is out of view during the measure); the icon strips of the sidebars showing, pads closed;
// ui.dimUnfocused on. Mutations: a node inserted and removed in a tab strip's action bar, in a terminal host and in the hidden
// desk; `hidden` flipped on a button; the focus moved between groups and between frames.
// `STYLE_SCOPE_FAMILIES=1` also prints, per family of `:has()` rules, what the same mutations cost with only that family
// neutralised and with every family but that one neutralised (the stylesheets are rewritten on load, `:has(` → `:is(`).
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE; every kill by identity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type CDPSession, type ElectronApplication, type Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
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
  frameOf(slotId: string): string | undefined
  groupOf(slotId: string): string | undefined
  duplicate(id: string, direction: 'left' | 'right' | 'above' | 'below', level?: 'pane' | 'frame' | 'desk'): void
  sidebars(): { left: { strip: string[]; open?: string }; right: { strip: string[]; open?: string } } | undefined
  signals(): { dimUnfocused: boolean }
}
type El = {
  offsetWidth: number; hidden: boolean; isConnected: boolean
  append(n: unknown): void; remove(): void; focus(): void
  querySelector(s: string): El | null; querySelectorAll(s: string): ArrayLike<El>
}
declare const window: { __tether: Hooks; requestAnimationFrame(cb: (t: number) => void): number }
declare const document: El & { body: El; activeElement: El | null; createElement(tag: string): El }
declare const console: { log(...a: unknown[]): void; error(...a: unknown[]): void; timeStamp(label: string): void }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-perf-style-${process.pid}`
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** Elements one mutation may restyle (both halves of it summed: insert + remove, hide + show). Red is the document's size. */
const MAX_PER_MUTATION = 40
/** A focus move repaints the focus marks of two frames and the tab strips and bodies of their groups: with every `:has()` off it is ~240 here. */
const MAX_PER_FOCUS_MOVE = 400

/** The mutations measured. `where` is resolved in the page; the first match is used. */
const STEPS = [
  { name: 'node in a tab strip action bar', kind: 'node', where: '.desk-layer:not(.inactive) .tab-actions' },
  { name: 'node in a terminal host', kind: 'node', where: '.desk-layer:not(.inactive) .panel .xterm-screen' },
  { name: 'node in a pane body', kind: 'node', where: '.desk-layer:not(.inactive) .dv-content-container' },
  { name: 'node in the hidden desk (action bar)', kind: 'node', where: '.desk-layer.inactive .tab-actions' },
  { name: 'node in the hidden desk (terminal)', kind: 'node', where: '.desk-layer.inactive .panel .xterm-screen' },
  { name: '`hidden` flipped on a button', kind: 'hidden', where: '.desk-layer:not(.inactive) .tab-actions button' },
] as const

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

async function duplicate(page: Page, id: string, direction: 'right' | 'below', level: 'pane' | 'desk'): Promise<string> {
  const before = await page.evaluate(() => window.__tether.panelIds())
  await page.evaluate(([id, d, l]) => window.__tether.duplicate(id, d as 'right' | 'below', l as 'pane' | 'desk'), [id, direction, level] as const)
  await page.waitForFunction(before => window.__tether.panelIds().some(id => !before.includes(id)), before)
  return (await page.evaluate(() => window.__tether.panelIds())).find(id => !before.includes(id))!
}

const running = (page: Page, id: string): Promise<unknown> =>
  page.waitForFunction(id => window.__tether.slots().some(s => s.slotId === id && s.status === 'running'), id, { timeout: 30_000 })

const frames = (page: Page): Promise<void> => page.evaluate(() => new Promise<void>(r => { window.requestAnimationFrame(() => { window.requestAnimationFrame(() => r()) }) }))

type TraceEvent = { name: string; ph: string; ts: number; pid: number; tid: number; args?: { elementCount?: number; data?: { message?: string } } }

/** Records devtools.timeline while `run` drives the page; returns the events. */
async function traced(cdp: CDPSession, run: () => Promise<void>): Promise<TraceEvent[]> {
  const events: TraceEvent[] = []
  const onData = (e: { value: unknown[] }): void => { events.push(...(e.value as TraceEvent[])) }
  cdp.on('Tracing.dataCollected', onData)
  const done = new Promise<void>(r => cdp.once('Tracing.tracingComplete', () => r()))
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } })
  try { await run() } finally { await cdp.send('Tracing.end'); await done; cdp.off('Tracing.dataCollected', onData) }
  return events
}

type Cost = { name: string; elements: number; recalcs: number }

/** Per marked step (console.timeStamp `ss:<name>:b` … `:e`): elements resolved by the style recalculations in between. */
function costs(events: TraceEvent[]): Cost[] {
  const sorted = events.filter(e => e.ts > 0).sort((a, b) => a.ts - b.ts)
  const out: Cost[] = []
  let open: Cost | undefined
  let thread = ''
  for (const e of sorted) {
    const mark = e.name === 'TimeStamp' ? e.args?.data?.message : undefined
    if (mark?.startsWith('ss:') && mark.endsWith(':b')) { open = { name: mark.slice(3, -2), elements: 0, recalcs: 0 }; thread = `${e.pid}:${e.tid}`; continue }
    if (mark?.startsWith('ss:') && mark.endsWith(':e')) { if (open) out.push(open); open = undefined; continue }
    // The count comes on the event's end (`E`) or on a complete event (`X`).
    if (open && e.name === 'UpdateLayoutTree' && `${e.pid}:${e.tid}` === thread && e.args?.elementCount !== undefined) { open.elements += e.args.elementCount; open.recalcs++ }
  }
  return out
}

/** Drives every mutation once, each one bracketed by marks and followed by a forced style recalculation. */
async function mutate(page: Page, focus: { name: string; from: string; to: string }[]): Promise<string[]> {
  const missing: string[] = []
  for (const s of STEPS) {
    const found = await page.evaluate(([name, kind, where]) => {
      const flush = (): void => { void document.body.offsetWidth }
      const el = document.querySelector(where!)
      if (!el) return false
      flush()
      console.timeStamp(`ss:${name}:b`)
      if (kind === 'node') {
        const n = document.createElement('span')
        el.append(n); flush()
        n.remove(); flush()
      } else {
        const was = el.hidden
        el.hidden = !was; flush()
        el.hidden = was; flush()
      }
      console.timeStamp(`ss:${name}:e`)
      return true
    }, [s.name, s.kind, s.where] as const)
    if (!found) missing.push(`${s.name}: no element for ${s.where}`)
  }
  for (const f of focus) {
    const found = await page.evaluate(([name, from, to]) => {
      const flush = (): void => { void document.body.offsetWidth }
      const target = (slot: string): El | null => document.querySelector(`.panel[data-slot-id="${slot}"] .xterm-helper-textarea`)
      const a = target(from!), b = target(to!)
      if (!a || !b) return false
      a.focus(); flush()
      console.timeStamp(`ss:${name}:b`)
      b.focus(); flush()
      console.timeStamp(`ss:${name}:e`)
      return document.activeElement === b
    }, [f.name, f.from, f.to] as const)
    if (!found) missing.push(`${f.name}: the focus did not move`)
    // What the app does after the focus event (focus marks, menus) settles before the next step.
    await sleep(150)
  }
  return missing
}

// ---- families of `:has()` rules (STYLE_SCOPE_FAMILIES=1): each one names the rules it holds by a piece of their selector ----
const FAMILIES: { name: string; file: RegExp; has: RegExp }[] = [
  // The first two are gone from styles.css (classes set by sidebars.ts and desk.ts); they stay named for a base that has them.
  { name: 'workbench (sidebar strip, styles.css)', file: /renderer\/styles\.css$/, has: /#workbench:has\(/ },
  { name: 'frame split (.frame-dock:has(.dv-sash), styles.css)', file: /renderer\/styles\.css$/, has: /\.frame-dock:has\(\.dv-sash\)/ },
  { name: 'leaf view (.dv-view:has(> .dv-groupview), styles.css)', file: /renderer\/styles\.css$/, has: /\.dv-view:has\(> \.dv-groupview\)/ },
  { name: 'group surface (.dv-groupview:has(… .panel), styles.css)', file: /renderer\/styles\.css$/, has: /\.dv-groupview:has\(/ },
  { name: 'dim (body.dim-unfocused:not(:has(…)), styles.css)', file: /renderer\/styles\.css$/, has: /body\.dim-unfocused:not\(:has\(/ },
  { name: 'toolbar (#toolbar:has, styles.css)', file: /renderer\/styles\.css$/, has: /#toolbar[^{]*:has\(/ },
  { name: 'menus (li … :not(:has(> ul.submenu:hover)), styles.css)', file: /renderer\/styles\.css$/, has: /li:is\(:hover, :focus-visible\):not\(:has\(/ },
  { name: 'form options (input:checked, :focus-visible, :disabled; styles.css)', file: /renderer\/styles\.css$/, has: /:has\(input:/ },
  { name: 'dockview.css (vendor)', file: /dist\/dockview\.css$/, has: /:has\(/ },
  { name: 'renderer.css (Monaco)', file: /dist\/renderer\.css$/, has: /:has\(/ },
  { name: 'other sheets (peek, md-editor, extensions)', file: /(peek|md-editor|browser|efforts|regency)\.css$/, has: /:has\(/ },
]

/** Rewrites `:has(` to `:is(` in the rules of the chosen families (a rule = text up to its `{`), so the rule stays and `:has` goes. */
function neutralise(url: string, css: string, off: (family: string) => boolean): { css: string; rules: number } {
  let rules = 0
  const out = css.replace(/[^{}]*\{/g, head => {
    // A comment before the rule comes in the same piece: it does not count (it may speak of `:has()`).
    const selector = head.replace(/\/\*[\s\S]*?\*\//g, '')
    if (!selector.includes(':has(')) return head
    const family = FAMILIES.find(f => f.file.test(url) && f.has.test(selector))
    if (!family) throw new Error(`a :has() rule of no family in ${url}: ${selector.trim().slice(0, 160)}`)
    if (!off(family.name)) return head
    rules++
    return head.replaceAll(':has(', ':is(')
  })
  return { css: out, rules }
}

test('perf: a change inside a pane restyles its neighbourhood, not the document', { timeout: 600_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-style-'))
  const project = join(home, 'project')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser', 'computer'] }, ui: { dimUnfocused: true, dimLevel: 'medium' } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))!.pid!
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const cdp = await page.context().newCDPSession(page)

    // ---- desk A: a frame split in two groups (first | split) and a second frame (other); desk B: one frame ----
    const first = await createShell(page, project)
    await running(page, first)
    await page.keyboard.press('Control+Shift+N')
    await page.waitForFunction(() => window.__tether.desks().length === 2)
    const hiddenPane = await createShell(page, project)
    await running(page, hiddenPane)
    const all = await page.evaluate(() => window.__tether.desks())
    const deskA = all.find(d => d.panes.includes(first))!.id
    await page.evaluate(id => window.__tether.switchDesk(id), deskA)
    const split = await duplicate(page, first, 'right', 'pane')
    const other = await duplicate(page, first, 'right', 'desk')
    for (const id of [split, other]) await running(page, id)
    await sleep(1500)
    await frames(page)

    const shape = await page.evaluate(([first, split, other]) => {
      const t = window.__tether
      const count = (s: string): number => document.querySelectorAll(s).length
      return {
        sameFrame: t.frameOf(first!) === t.frameOf(split!), twoGroups: t.groupOf(first!) !== t.groupOf(split!), otherFrame: t.frameOf(other!) !== t.frameOf(first!),
        splitFrames: count('.desk-layer:not(.inactive) .frame-dock:has(.dv-sash)'), frames: count('.frame-dock'), hiddenLayers: count('.desk-layer.inactive'),
        sidebars: t.sidebars(), dim: t.signals().dimUnfocused, elements: count('*'),
      }
    }, [first, split, other] as const)
    assert.ok(shape.sameFrame && shape.twoGroups && shape.otherFrame, `desk A is a frame split in two groups plus a second frame (${JSON.stringify(shape)})`)
    assert.equal(shape.splitFrames, 1, 'one frame of the desk in view is split in groups')
    assert.ok(shape.hiddenLayers >= 1, 'a desk is out of view and still in the tree')
    assert.ok(shape.dim, 'ui.dimUnfocused is on')
    const strips = `left [${shape.sidebars?.left.strip.join(', ')}]${shape.sidebars?.left.open ? ` open ${shape.sidebars.left.open}` : ''}, right [${shape.sidebars?.right.strip.join(', ')}]${shape.sidebars?.right.open ? ` open ${shape.sidebars.right.open}` : ''}`
    assert.ok((shape.sidebars?.left.strip.length ?? 0) + (shape.sidebars?.right.strip.length ?? 0) > 0, `a sidebar strip is showing (${strips})`)

    const focus = [
      { name: 'focus to the other group of the frame', from: first, to: split },
      { name: 'focus to the other frame', from: split, to: other },
    ]
    const measure = async (): Promise<{ costs: Cost[]; missing: string[] }> => {
      let missing: string[] = []
      const events = await traced(cdp, async () => { missing = await mutate(page, focus) })
      return { costs: costs(events), missing }
    }
    const line = (c: Cost, limit?: number): string => `  ${c.name}: ${c.elements} elements in ${c.recalcs} recalc(s)${limit === undefined ? '' : ` (limit ${limit})`}`
    const limitOf = (name: string): number => (name.startsWith('focus') ? MAX_PER_FOCUS_MOVE : MAX_PER_MUTATION)

    const base = await measure()
    const report = [
      `scenario: ${shape.elements} elements in the document; ${shape.frames} frames (1 split in two groups), ${shape.hiddenLayers} desk(s) out of view; strips: ${strips}; dim on`,
      'elements restyled by the forced recalculation after each mutation:',
      ...base.costs.map(c => line(c, limitOf(c.name))),
    ].join('\n')
    console.log(`\n${report}\n`)

    if (process.env.STYLE_SCOPE_FAMILIES === '1') {
      // The sheets are rewritten as they load (Fetch interception) and the window is reloaded: the flags Blink leaves on the
      // elements a `:has()` walked are then those of the rewritten rules only.
      const reloadWith = async (off: (family: string) => boolean): Promise<number> => {
        let rules = 0
        const onPaused = (e: { requestId: string; request: { url: string } }): void => {
          void (async () => {
            const body = await cdp.send('Fetch.getResponseBody', { requestId: e.requestId })
            const text = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body
            const r = neutralise(e.request.url, text, off)
            rules += r.rules
            await cdp.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/css' }], body: Buffer.from(r.css, 'utf8').toString('base64') })
          })().catch(err => console.error(`stylesheet rewrite failed: ${String(err)}`))
        }
        cdp.on('Fetch.requestPaused', onPaused)
        await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*.css', requestStage: 'Response' }] })
        await page.reload()
        await page.waitForSelector('#conn.on', { timeout: 30_000 })
        await page.waitForFunction(n => window.__tether.panelIds().length === n, 4, { timeout: 30_000 })
        await cdp.send('Fetch.disable')
        cdp.off('Fetch.requestPaused', onPaused)
        await page.evaluate(id => window.__tether.switchDesk(id), deskA)
        await sleep(2500)
        await frames(page)
        return rules
      }
      const show = (title: string, rules: number, m: { costs: Cost[]; missing: string[] }): void => {
        console.log(`${title} [${rules} rule(s) rewritten]\n${m.costs.map(c => line(c)).join('\n')}${m.missing.length ? `\n  missing: ${m.missing.join('; ')}` : ''}\n`)
      }
      show('reloaded, nothing neutralised', await reloadWith(() => false), await measure())
      show('every family neutralised', await reloadWith(() => true), await measure())
      for (const f of FAMILIES) show(`only neutralised: ${f.name}`, await reloadWith(n => n === f.name), await measure())
      for (const f of FAMILIES) show(`only kept: ${f.name}`, await reloadWith(n => n !== f.name), await measure())
    }

    const failed: string[] = [...base.missing]
    for (const c of base.costs) if (c.elements > limitOf(c.name)) failed.push(`${c.name}: ${c.elements} elements restyled (≤ ${limitOf(c.name)})`)
    assert.equal(base.costs.length, STEPS.length + focus.length - base.missing.length, `every mutation was measured\n\n${report}`)
    assert.equal(failed.length, 0, `${failed.length} check(s) failing:\n  ${failed.join('\n  ')}\n\n${report}`)
  } finally {
    if (app) await killElectron(app, root)
    for (const d of daemons) await killOwned(d, { tree: true })
    await stopPtyd(home)
    try { rmSync(home, { recursive: true, force: true }) } catch { /* daemon files may linger a moment */ }
  }
})
