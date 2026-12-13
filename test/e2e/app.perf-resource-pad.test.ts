// E2E bench of the agent-resources pad mold (app/renderer/resource-pad.ts) with 5,000 records: 25 agents × 200 (1,000 open,
// 4,000 closed), every group open, in a real Chromium (its own Electron, no app, no daemon: resource-pad-probe/). The checks are COUNTS per gesture,
// independent of the machine:
//   A. rows in the DOM ≤ 2 × the rows the viewport shows, at the top and after scrolling to the middle;
//   B. a record that changes in view touches 1 row (one bind, nothing created, nothing moved); one out of view touches none;
//      a burst of 300 changes lands in one render;
//   C. open → detail → the bar's trail back (and Esc) keeps the scroll position, the open groups and the rows in view; the
//      trail names the record;
//   D. a group folds by its header; the list holds only open records; the footer "Fechados N · somem em N dias" opens the
//      closed view (a virtual list too, trail "Fechados"): a row's own action, its ✕ (one release), "Limpar" (all), and the
//      footer hides at zero;
//   E. the requests strip: hidden at zero; "⚠ N pedidos · por tipo" opens the queue (trail "Pedidos"), one group per kind,
//      identical asks merged into one row, a row's button and a group's batch answer with their ids; Esc back.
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
import type { PadCounts, PadRequest, ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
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
  requests(list: PadRequest[]): void
  crumb(): string | undefined
  crumbBack(): void
  answered(): string[]
  closedActs(): string[]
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
  assert.equal(v0.header, '1000 abertas', 'the bar\'s context: the open ones')
  assert.equal(v0.closed, 4000)
  assert.equal(await page.evaluate(() => document.querySelectorAll('.rpad-list .rpad-row[data-state="closed"]').length), 0, 'no closed row in the list')

  await view(true)
  await touched()
  const t0 = Date.now()
  await page.evaluate(() => window.__rpad.scrollTo(20_000))
  await frame()
  const v1 = await view(true)
  console.log(`scroll to the middle: ${Date.now() - t0} ms round trip; ${v1.stats.created} rows created, ${v1.stats.bound} bound, ${v1.stats.released} released, ${v1.stats.renders} renders`)
  assert.equal(v1.scrollTop, 20_000)
  assert.ok(v1.rows <= 2 * v1.visible, `DOM rows ${v1.rows} ≤ 2 × ${v1.visible} after the scroll`)
  assert.ok(v1.stats.created <= 2 * v1.visible, `rows are reused from the pool (${v1.stats.created} created)`)
  const first = Math.floor(20_000 / (await page.evaluate(() => window.__rpad.rowHeight)))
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
  assert.equal(await page.evaluate(() => window.__rpad.crumb()), (await page.evaluate(id => window.__rpad.record(id)!.title, target.slice(2))), 'the trail names the record')
  assert.equal(await page.isVisible('.rpad-detail .rpad-back'), false, 'with a trail in the pad bar, no inner "← voltar"')

  // Changes while the detail is open do not draw the hidden list.
  await hooks((h, id: string) => { const r = h.record(id)!; h.upsert({ ...r, badge: 'meanwhile' }) }, items[Math.floor(items.length / 2) + 1]!.slice(2))
  await frame()
  assert.equal((await view()).stats.renders, 0, 'no render of the list behind the detail')

  await page.evaluate(() => window.__rpad.crumbBack())
  await frame()
  const back = await view(true)
  assert.equal(back.crumb, undefined, 'the list: no trail')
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

test('D. fold a group; the footer opens the closed view: a row\'s action, ✕ releases one, "Limpar" all, the footer hides', async () => {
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
  assert.equal(await page.textContent(`.rpad-row[data-key="g:${owner}"] .rpad-n`), '40', 'the header counts its open records')

  assert.equal(folded.footer, 'Fechados 4000 · somem em 30 dias')
  assert.ok(await page.isVisible('.rpad-foot .rpad-clear'), '"Limpar" on the footer line')
  await page.click('.rpad-foot .rpad-foot-label')
  await page.waitForFunction(() => window.__rpad.view().closedRows > 0)
  const c = await view(true)
  assert.equal(c.mode, 'closed')
  assert.equal(await page.evaluate(() => window.__rpad.crumb()), 'Fechados')
  assert.ok(c.closedRows <= 40, `the closed view is virtual (${c.closedRows} rows for ${c.closed})`)
  const firstRow = await page.evaluate(() => document.querySelector<HTMLElement>('.rpad-closed .rpad-row')!.dataset.key!)
  const sub = await page.textContent(`.rpad-closed .rpad-row[data-key="${firstRow}"] .rpad-sub`)
  assert.match(sub ?? '', /^Agente \d+ · (.+ · )?fechado · /, 'who owned it, what it was, the reason, when')

  // The row's own action and its ✕ show on hover, in the row.
  const row = `.rpad-closed .rpad-row[data-key="${firstRow}"]`
  assert.equal(await page.isVisible(`${row} .rpad-remove`), false, 'actions hidden until hover')
  await page.hover(row)
  await page.click(`${row} .rpad-own-acts [data-act="detail"]`)
  assert.deepEqual(await page.evaluate(() => window.__rpad.closedActs()), [`detail ${firstRow.slice(2)}`])
  const c0 = await page.evaluate(() => window.__rpad.counts())
  await page.hover(row)
  await page.click(`${row} .rpad-remove`)
  await page.waitForFunction(() => window.__rpad.calls().some(x => x.endsWith(' 1') && x.startsWith('release ')))
  await frame()
  assert.equal((await page.evaluate(() => window.__rpad.counts())).reserved, c0.reserved + 1, '✕: one to the reserve')
  assert.equal((await view()).closed, 3999)

  await page.click('.rpad-closed .rpad-clear')
  await page.click('.rpad-confirm .rpad-confirm-act') // "Limpar" asks once (confirmClearClosed) before releasing for good
  await page.waitForFunction(() => window.__rpad.view().closed === 0)
  await frame()
  assert.equal((await page.evaluate(() => window.__rpad.counts())).closed, 0, '"Limpar": every closed one released')
  assert.ok(await page.isVisible('.rpad-closed .rpad-empty'), 'the empty closed view says so')
  await page.keyboard.press('Escape')
  await frame()
  const after = await view()
  assert.equal(after.mode, 'list')
  assert.equal(after.footer, '', 'nothing closed: the footer hides')
  assert.equal(await page.isVisible('.rpad-foot'), false)
})

test('E. the requests strip: hidden at zero; the queue merges identical asks, a row and a batch answer with their ids', async () => {
  assert.equal((await view()).strip, '')
  assert.equal(await page.isVisible('.rpad-strip'), false, 'no request: no strip')
  const list: PadRequest[] = [
    { id: 'a', kind: 'login', owner: 'slot-01', title: 'github.com', key: 'github.com' },
    { id: 'b', kind: 'login', owner: 'slot-02', title: 'github.com', key: 'github.com' },
    { id: 'c', kind: 'login', owner: 'slot-03', title: 'npmjs.com', key: 'npmjs.com', sub: 'publicar o pacote' },
    { id: 'd', kind: 'confirm', owner: 'slot-04', title: 'Baixar arquivo .zip' },
  ]
  await page.evaluate(l => window.__rpad.requests(l), list)
  await frame()
  assert.equal((await view()).strip, '⚠ 4 pedidos · 3 logins · 1 confirmação')
  await page.click('.rpad-strip')
  await frame()
  const q = await view()
  assert.equal(q.mode, 'requests')
  assert.equal(await page.evaluate(() => window.__rpad.crumb()), 'Pedidos')
  assert.deepEqual(q.requests.map(g => [g.title, g.count, g.batch, g.rows.length]), [['Logins', 3, 'Abrir todos', 2], ['Confirmações', 1, 'Recusar todas', 1]])
  assert.deepEqual(q.requests[0]!.rows[0], { title: 'github.com', sub: 'Agente 01, Agente 02', act: 'Entrar uma vez', ids: ['a', 'b'] }, 'two agents, one row')
  await page.click('.rpad-qgrp[data-kind="login"] .rpad-qrow[data-key="github.com"] .rpad-qact')
  await page.click('.rpad-qgrp[data-kind="confirm"] .rpad-qbatch')
  assert.deepEqual(await page.evaluate(() => window.__rpad.answered()), ['one login a,b', 'batch confirm d'])
  await page.keyboard.press('Escape')
  await frame()
  assert.equal((await view()).mode, 'list')
  await page.evaluate(() => window.__rpad.requests([]))
  await frame()
  assert.equal(await page.isVisible('.rpad-strip'), false, 'answered: the strip hides')
})
