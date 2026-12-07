// E2E bench of the pad "Browser" on the resources mold (extensions/browser/renderer.ts, resource-adapter.ts), against the real app
// built with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe, real tetherd, loopback only): 500 closed tabs in the
// history (10 owners × 50, seeded in closed-tabs.json) and 40 open tabs (4 owners × 10). The checks are COUNTS per gesture,
// independent of the machine:
//   A. rows in the pad's DOM ≤ 2 × the rows its viewport shows, with every group open, at the top, the middle and the end;
//   B. a tab the person takes (one record's state word changes to "com você") binds at most 2 rows and creates none;
//   C. the 500 closed tabs are out of the list, behind the footer "Fechados 500": the closed view is virtual too (its DOM holds
//      the rows in view), a row's ✕ releases that one tab, and Esc goes back to the list.
// Times (the pad's first fill, the gestures) are printed, never asserted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { ResourcePadTestView } from '../../app/renderer/resource-pad.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'
import { daemonMain, inBrowser, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Row = { key: string; kind: string; owner?: string; name?: string; summary?: string; open?: boolean; id?: string; state?: string; title?: string; sub?: string; badge?: string }
type PadView = { state: string; header: string; footer: string; view: ResourcePadTestView; rows: Row[] }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    browserPanes(): { id: string; tabId?: string }[]
    browserPad(reset?: boolean): PadView | undefined
    browserPadOpen(): void
    browserPadExpand(owner: string): void
  }
}

const pipe = `\\\\.\\pipe\\tether-perf-brpad-${process.pid}`
const PAD = '#pads [data-pad="browser.tabs"]'
const CLOSED_OWNERS = 10, PER_CLOSED = 50, OPEN_OWNERS = 4, PER_OPEN = 10

function serve(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Página ${path.slice(1)}</title><body><h1>${path}</h1>`)
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, base: `http://localhost:${(server.address() as AddressInfo).port}` })))
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(100)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('perf: the Browser pad with 500 closed and 40 open tabs keeps the DOM to the rows in view', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const site = await serve()
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-brpad-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  turnComputerOff(home)
  // The closed history as the browser process reads it at start: newest first, recent (well inside the retention).
  const now = Date.now()
  const items = []
  for (let n = 0; n < PER_CLOSED; n++) {
    for (let o = 0; o < CLOSED_OWNERS; o++) {
      const i = n * CLOSED_OWNERS + o
      items.push({ id: `closed-${o}-${n}`, ownerSlotId: `closer-${o}`, ownerName: `Fechador ${o}`, title: `Fechada ${n} de ${o}`, url: `https://site${o}.test/p/${n}`, closedAt: now - i * 1000, by: 'agent' })
    }
  }
  mkdirSync(join(home, 'browser'), { recursive: true })
  writeFileSync(join(home, 'browser', 'closed-tabs.json'), JSON.stringify({ v: 1, items }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    await confirmComputerOff(home)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const B = <R>(fn: (t: any, a: any) => R | Promise<R>, a?: unknown): Promise<R> =>
      inBrowser(app!, new Function('_e', 'a', `return (${fn.toString()})(globalThis.__browserTabs, a)`) as never, a) as Promise<R>
    const pad = async (reset = false): Promise<PadView> => (await win.evaluate(r => window.__tether.browserPad(r), reset))!

    let t0 = Date.now()
    const openIds: string[] = []
    for (let o = 0; o < OPEN_OWNERS; o++) {
      for (let n = 0; n < PER_OPEN; n++) openIds.push((await B((t, a) => t.create(a.owner, a.url), { owner: `opener-${o}`, url: `${site.base}/o${o}/${n}` })).tabId)
    }
    await until('40 panes', async () => (await win.evaluate(() => window.__tether.browserPanes())).length === OPEN_OWNERS * PER_OPEN, 120_000)
    console.log(`40 tabs opened in ${Date.now() - t0} ms`)

    t0 = Date.now()
    let last: PadView | undefined
    await win.evaluate(() => window.__tether.browserPadOpen())
    await win.waitForSelector(`${PAD} .rpad`)
    let v = await until('40 open in the list, 500 closed behind the footer, one row per agent', async () => {
      const x = await pad()
      last = x
      return x.header === '40 abertas' && x.view.closed === 500 && x.view.rows === OPEN_OWNERS ? x : undefined
    }).catch(e => { throw new Error(`${(e as Error).message}: ${JSON.stringify({ header: last?.header, view: last?.view })}`) })
    console.log(`pad filled in ${Date.now() - t0} ms: ${v.header}`)
    assert.equal(v.view.rows, OPEN_OWNERS, 'collapsed by default: one row per agent with open tabs')
    assert.equal(v.rows[0]!.kind, 'group')
    assert.ok(!v.rows.some(r => r.owner?.startsWith('closer-')), 'an agent with only closed tabs has no group in the list')
    assert.equal(v.footer, 'Fechados 500 · somem em 30 dias')

    // ---- A. every group open: the DOM holds the rows in view, wherever the scroll is ----
    for (const r of v.rows) await win.evaluate(o => window.__tether.browserPadExpand(o), r.owner!)
    v = await until('every group open', async () => { const x = await pad(); return x.view.expanded.length === OPEN_OWNERS && x.view.rows > OPEN_OWNERS ? x : undefined })
    const total = OPEN_OWNERS + OPEN_OWNERS * PER_OPEN
    const scrollTo = async (where: 'middle' | 'end'): Promise<void> => {
      await win.evaluate(w => {
        const s = document.querySelector<HTMLElement>('#pads [data-pad="browser.tabs"] .rpad-list > .rpad-scroller')!
        s.scrollTop = w === 'end' ? s.scrollHeight : Math.round(s.scrollHeight / 2)
      }, where)
    }
    const check = (x: PadView, where: string): void => {
      console.log(`${where}: ${x.view.rows} rows in the DOM, ${x.view.visible} visible, of ${total}`)
      assert.ok(x.view.visible > 0, `${where}: the viewport shows rows`)
      assert.ok(x.view.rows <= 2 * x.view.visible, `${where}: ${x.view.rows} rows in the DOM for ${x.view.visible} visible`)
    }
    check(v, 'top')
    // The rows are 48 px now and the pad measures itself with its first frames: let it settle before the scroll is set.
    await sleep(500)
    await scrollTo('middle')
    v = await until('scrolled to the middle', async () => { const x = await pad(); return x.view.scrollTop > 0 ? x : undefined })
    check(v, 'middle')
    const middle = v.view.scrollTop
    await scrollTo('end')
    v = await until('scrolled to the end', async () => { const x = await pad(); return x.view.scrollTop > middle ? x : undefined })
    check(v, 'end')
    const dom = await win.locator(`${PAD} .rpad-row`).count()
    assert.ok(dom <= 2 * v.view.visible, `the document holds ${dom} rows`)

    // ---- B. one tab taken: one record changes, one row bound ----
    await win.evaluate(() => { const s = document.querySelector<HTMLElement>('#pads [data-pad="browser.tabs"] .rpad-list > .rpad-scroller')!; s.scrollTop = 0 })
    await until('back at the top', async () => (await pad()).view.scrollTop === 0)
    await sleep(300)
    await pad(true)
    const taken = openIds[0]!
    t0 = Date.now()
    // The take main applies on "Assumir" (an owner nobody shows has no live agent to take it from on the bar).
    await B((t, id) => t.control.take(id), taken)
    v = await until('the row says "com você"', async () => { const x = await pad(); return x.rows.some(r => r.id === `open:${taken}` && r.sub?.includes(' · com você')) ? x : undefined })
    console.log(`take: ${Date.now() - t0} ms, stats ${JSON.stringify(v.view.stats)}`)
    await sleep(300)
    const takeStats = (await pad()).view.stats
    assert.equal(takeStats.created, 0, 'no row created for a change in place')
    assert.ok(takeStats.bound <= 2, `a take binds ${takeStats.bound} rows`)

    // ---- C. the closed view: virtual, ✕ releases one, Esc back ----
    t0 = Date.now()
    await win.locator(`${PAD} .rpad-foot-label`).click()
    v = await until('the closed view lists them', async () => { const x = await pad(); return x.view.mode === 'closed' && x.view.closedRows > 0 ? x : undefined })
    console.log(`closed view: ${Date.now() - t0} ms, ${v.view.closedRows} rows in the DOM for ${v.view.closed}`)
    assert.ok(v.view.closedRows <= 2 * v.view.visible + 2, `the closed view holds ${v.view.closedRows} rows for ${v.view.closed}`)
    const first = win.locator(`${PAD} .rpad-closed .rpad-row`).first()
    await first.hover()
    await first.locator('.rpad-remove').click()
    await until('one released', async () => (await pad()).view.closed === 499)
    assert.equal((await B(t => t.registry.list())).length, OPEN_OWNERS * PER_OPEN, 'the open tabs are not touched')
    await win.locator(`${PAD} .rpad-closed`).focus()
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).view.mode === 'list')
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    site.server.close()
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
