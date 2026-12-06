// E2E bench of the agent-resources pad mold (app/renderer/resource-pad.ts) with 5,000 records: 25 agents × 200, every group
// open, in a real Chromium (its own Electron, no app, no daemon: resource-pad-probe/). The checks are COUNTS per gesture,
// independent of the machine:
//   A. rows in the DOM ≤ 2 × the rows the viewport shows, at the top and after scrolling to the middle;
//   B. a record that changes in view touches 1 row (one bind, nothing created, nothing moved); one out of view touches none;
//      a burst of 300 changes lands in one render;
//   C. open → detail → "← voltar" (and Esc) keeps the scroll position, the open groups and the rows in view;
//   D. a group folds by its header; "Liberar" sends its closed records to the reserve; the Lixeira lists the reserve as a
//      virtual list too, "Restaurar" brings one back and "Esvaziar agora" (inline confirm) empties it.
// Times (setRecords of 5,000, a scroll's render) are printed, never asserted.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import type { ResourcePadTestView } from '../../app/renderer/resource-pad.ts'
import type { PadCounts, ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import { removeHome } from '../unit/daemon.helpers.ts'
import { killElectron } from './electron.ts'

type Hooks = {
  rowHeight: number
  setMs: number
  frame(): Promise<void>
  view(reset?: boolean): ResourcePadTestView
  touched(): number
  record(id: string): ResourceRecord | undefined
  upsert(r: ResourceRecord): void
  burst(list: ResourceRecord[]): void
  domScroll(): number
  scrollTo(top: number): void
  details(): { open: number; disposed: number; id?: string }
  counts(): Promise<PadCounts>
  calls(): string[]
}
declare const window: { __rpad: Hooks }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as unknown as string
const probe = join(import.meta.dirname, 'resource-pad-probe')
// Inside the checkout (git-ignored), fixed names (each run overwrites them): the main's command line names the checkout,
// which is how killElectron claims it.
const artifacts = join(import.meta.dirname, 'artifacts', 'resource-pad')
const mainBundle = join(artifacts, 'main.cjs')
const pageBundle = join(artifacts, 'page.js')
const pageHtml = join(artifacts, 'page.html')

let home = ''
let app: ElectronApplication | undefined
let page: Page

const hooks = <T>(fn: (h: Hooks, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  page.evaluate(([src, a]) => (new Function('h', 'a', `return (${src})(h, a)`) as (h: Hooks, a: unknown) => T)(window.__rpad, a), [fn.toString(), arg] as const)
const frame = (): Promise<void> => page.evaluate(() => window.__rpad.frame())
const view = (reset = false): Promise<ResourcePadTestView> => page.evaluate(r => window.__rpad.view(r), reset)
const touched = (): Promise<number> => page.evaluate(() => window.__rpad.touched())

before(async () => {
  mkdirSync(artifacts, { recursive: true })
  await build({ entryPoints: [join(probe, 'main.ts')], outfile: mainBundle, bundle: true, platform: 'node', format: 'cjs', target: 'es2024', external: ['electron'], logLevel: 'warning' })
  await build({ entryPoints: [join(probe, 'page.ts')], outfile: pageBundle, bundle: true, platform: 'browser', format: 'iife', target: 'es2024', loader: { '.svg': 'text' }, logLevel: 'warning' })
  const css = (p: string): string => `<link rel="stylesheet" href="${pathToFileURL(join(root, p)).href}">`
  writeFileSync(pageHtml, `<!doctype html><html lang="pt-BR" data-theme="dark"><head><meta charset="utf-8">${css('app/renderer/tokens.css')}${css('app/renderer/resource-pad.css')}
<style>html,body{margin:0;height:100%;background:var(--frame-bg)} #host{height:600px;width:340px}</style></head>
<body><div id="host"></div><script src="page.js"></script></body></html>`)
  home = mkdtempSync(join(tmpdir(), 'tether-rpad-'))
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(ELECTRON_|CLAUDE|TETHER_)/i.test(k)) env[k] = v
  Object.assign(env, { TETHER_HOME: home, TETHER_PIPE: `\\\\.\\pipe\\tether-rpad-${process.pid}` })
  app = await _electron.launch({ executablePath: electronPath, args: [mainBundle, `--page=${pageHtml}`, `--user-data=${join(home, 'user-data')}`], env })
  page = await app.firstWindow()
  await page.waitForFunction(() => typeof (window as unknown as { __rpad?: unknown }).__rpad === 'object')
  await frame()
})

after(async () => {
  if (app) await killElectron(app, root)
  if (home) removeHome(home)
})

test('A. 5,000 records: the DOM holds the rows in view (×2 at most), at the top and in the middle', async () => {
  const v0 = await view()
  const setMs = await page.evaluate(() => window.__rpad.setMs)
  console.log(`setRecords(5000): ${setMs.toFixed(1)} ms; viewport ${v0.viewport}px, ${v0.visible} rows visible, ${v0.rows} in the DOM`)
  assert.ok(v0.visible > 10, `the viewport shows rows (${v0.visible})`)
  assert.ok(v0.rows > 0 && v0.rows <= 2 * v0.visible, `DOM rows ${v0.rows} ≤ 2 × ${v0.visible}`)
  assert.equal(v0.expanded.length, 25)
  assert.match(v0.header, /^1000 abertas · 4000 fechadas · 30 reservadas · /)

  await view(true)
  await touched()
  const t0 = Date.now()
  await page.evaluate(() => window.__rpad.scrollTo(70_000))
  await frame()
  const v1 = await view(true)
  console.log(`scroll to the middle: ${Date.now() - t0} ms round trip; ${v1.stats.created} rows created, ${v1.stats.bound} bound, ${v1.stats.released} released, ${v1.stats.renders} renders`)
  assert.equal(v1.scrollTop, 70_000)
  assert.ok(v1.rows <= 2 * v1.visible, `DOM rows ${v1.rows} ≤ 2 × ${v1.visible} after the scroll`)
  assert.ok(v1.stats.created <= 2 * v1.visible, `rows are reused from the pool (${v1.stats.created} created)`)
  const first = Math.floor(70_000 / (await page.evaluate(() => window.__rpad.rowHeight)))
  assert.ok(v1.keys.length > 0)
  assert.ok(v1.keys.length >= v1.visible && v1.keys.length <= v1.visible + 12, `the window around row ${first}: the screen and the overscan`)
  const count = await page.evaluate(() => document.querySelectorAll('.rpad-list .rpad-row').length)
  assert.equal(count, v1.rows, 'what the mold counts is what the DOM has')
})

test('B. one change in view touches 1 row; out of view, none; a burst of 300 is one render', async () => {
  const v = await view(true)
  await touched()
  const inView = v.keys.find(k => k.startsWith('r:'))!.slice(2)
  await hooks((h, id: string) => { const r = h.record(id)!; h.upsert({ ...r, title: `${r.title} (editado)` }) }, inView)
  await frame()
  const s1 = await view(true)
  assert.equal(await touched(), 1, 'one row touched')
  assert.deepEqual([s1.stats.bound, s1.stats.created, s1.stats.moved, s1.stats.renders], [1, 0, 0, 1], 'bound, created, moved, renders')
  const title = await page.evaluate(id => document.querySelector(`.rpad-row[data-key="r:${id}"] .rpad-title`)?.textContent, inView)
  assert.match(title ?? '', /\(editado\)$/)

  // The same record again: nothing at all.
  await hooks((h, id: string) => { h.upsert({ ...h.record(id)! }) }, inView)
  await frame()
  assert.equal(await touched(), 0, 'an unchanged record touches nothing')

  const outOfView = 'o0-r150'
  assert.ok(!v.keys.includes(`r:${outOfView}`))
  await hooks((h, id: string) => { const r = h.record(id)!; h.upsert({ ...r, sub: 'https://outro.test/' }) }, outOfView)
  await frame()
  assert.equal(await touched(), 0, 'a change out of view touches no row')
  assert.equal((await view(true)).stats.bound, 0)

  // A burst: 299 changes out of view and one in view, in one task.
  await hooks((h, id: string) => {
    const list: ResourceRecord[] = []
    for (let n = 1; n < 300; n++) { const r = h.record(`o1-r${n % 200}`)!; list.push({ ...r, badge: `#${n}` }) }
    const r = h.record(id)!
    list.push({ ...r, badge: 'burst' })
    h.burst(list)
  }, inView)
  await frame()
  const s2 = await view(true)
  assert.equal(s2.stats.renders, 1, 'one render for the burst')
  assert.equal(await touched(), 1, 'only the row in view')
})

test('C. open → detail → back (button and Esc) keeps the scroll, the open groups and the rows', async () => {
  const before = await view(true)
  const scroll = await page.evaluate(() => window.__rpad.domScroll())
  // A row in the middle of the window (the first and last few are the overscan, out of view).
  const items = before.keys.filter(k => k.startsWith('r:'))
  const target = items[Math.floor(items.length / 2)]!
  await page.click(`.rpad-row[data-key="${target}"]`)
  const opened = await page.evaluate(() => window.__rpad.details())
  assert.equal(opened.id, target.slice(2))
  assert.equal((await view(true)).mode, 'detail')
  assert.ok(await page.isVisible('.probe-detail'), 'the pad\'s detail is drawn')
  assert.ok(!(await page.isVisible('.rpad-list')), 'the list is behind')

  // Changes while the detail is open do not draw the hidden list.
  await hooks((h, id: string) => { const r = h.record(id)!; h.upsert({ ...r, badge: 'meanwhile' }) }, items[Math.floor(items.length / 2) + 1]!.slice(2))
  await frame()
  assert.equal((await view()).stats.renders, 0, 'no render of the list behind the detail')

  await page.click('.rpad-detail .rpad-back')
  await frame()
  const back = await view(true)
  assert.equal(back.mode, 'list')
  assert.equal(await page.evaluate(() => window.__rpad.domScroll()), scroll, 'the scroller is where it was')
  assert.equal(back.scrollTop, before.scrollTop)
  assert.deepEqual(back.keys, before.keys, 'the same rows in view')
  assert.deepEqual(back.expanded, before.expanded, 'the same groups open')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-key')), target, 'the focus is back on the row')
  const closed = await page.evaluate(() => window.__rpad.details())
  assert.deepEqual([closed.open, closed.disposed, closed.id], [1, 1, undefined])

  // Esc goes back the same way.
  await page.click(`.rpad-row[data-key="${target}"]`)
  await page.keyboard.press('Escape')
  await frame()
  const esc = await view(true)
  assert.equal(esc.mode, 'list')
  assert.equal(await page.evaluate(() => window.__rpad.domScroll()), scroll)
  assert.deepEqual(esc.keys, before.keys)
})

test('D. fold a group, "Liberar" to the reserve, the Lixeira: restore one, empty now with confirm', async () => {
  await page.evaluate(() => window.__rpad.scrollTo(0))
  await frame()
  // The first group's header is the first row; folding it shows the next group's header right after.
  const top = await view(true)
  const owner = top.keys[0]!.slice(2)
  await page.click(`.rpad-row[data-key="g:${owner}"] .rpad-owner`)
  await frame()
  const folded = await view(true)
  assert.ok(!folded.expanded.includes(owner))
  assert.ok(folded.keys[1]!.startsWith('g:'), 'the next row is the next group\'s header')
  assert.ok(folded.rows <= 2 * folded.visible)

  const c0 = await page.evaluate(() => window.__rpad.counts())
  await page.mouse.move(0, 0)
  assert.equal(await page.isVisible(`.rpad-row[data-key="g:${owner}"] .rpad-release`), true, '"Liberar" is in view without a hover')
  await page.click(`.rpad-row[data-key="g:${owner}"] .rpad-release`)
  await page.waitForFunction(o => window.__rpad.calls().some(c => c.startsWith(`release ${o}`)), owner)
  await frame()
  await frame()
  const c1 = await page.evaluate(() => window.__rpad.counts())
  assert.equal(c1.reserved, c0.reserved + 160, 'the group\'s 160 closed went to the reserve')
  assert.equal(c1.active, c0.active)
  const header = (await view()).header
  assert.match(header, new RegExp(`· ${c1.reserved} reservadas · `), 'the header shows the new numbers')
  assert.equal(await page.isVisible(`.rpad-row[data-key="g:${owner}"] .rpad-release`), false, 'nothing left to release')

  await page.click('.rpad-trash-btn')
  await page.waitForFunction(() => window.__rpad.view().trashRows > 0)
  const t = await view()
  assert.equal(t.mode, 'trash')
  const trashRows = await page.evaluate(() => document.querySelectorAll('.rpad-trash .rpad-row').length)
  assert.ok(trashRows <= 2 * t.visible, `the Lixeira is virtual too (${trashRows} rows for ${c1.reserved})`)

  await page.click('.rpad-trash .rpad-row .rpad-restore')
  await page.waitForFunction(() => window.__rpad.calls().some(c => c.startsWith('restore ')))
  await frame()
  const c2 = await page.evaluate(() => window.__rpad.counts())
  assert.equal(c2.reserved, c1.reserved - 1)
  assert.equal(c2.closed, c1.closed + 1, 'restored: closed again')

  await page.click('.rpad-empty-now')
  assert.match((await page.textContent('.rpad-confirm-text')) ?? '', new RegExp(`^Apagar ${c2.reserved} reservadas para sempre\\?$`))
  await page.click('.rpad-confirm .rpad-danger')
  await page.waitForFunction(() => window.__rpad.calls().includes('empty'))
  await frame()
  assert.equal((await page.evaluate(() => window.__rpad.counts())).reserved, 0)
  assert.equal(await page.evaluate(() => document.querySelectorAll('.rpad-trash .rpad-row').length), 0)
  assert.ok(await page.isVisible('.rpad-trash .rpad-empty'), 'the empty Lixeira says so')

  await page.keyboard.press('Escape')
  await frame()
  assert.equal((await view()).mode, 'list')
})
