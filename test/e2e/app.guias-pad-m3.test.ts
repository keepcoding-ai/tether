// The Guias pad, M3 of the management pads (modelo das pranchetas de gestão, conceito.html "Guias"), against the real app built
// with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe, real tetherd, loopback only). Two tabs of hers, three
// inert agents (Alfa and Beta ask to log in to the same site, Gama only works):
//   1. "Suas" comes first and open, as navigation: a click on her tab brings it to the front and lights its row;
//   2. the agents' tabs grouped by agent: the groups with a request open come right after hers, open, with their one line
//      ("⚠ 1 login"); Gama's group stays folded; a row shows the letter or favicon, the host and the lease ("até HH:MM");
//   3. the requests strip counts the asks ("⚠ 2 pedidos · 2 logins"); the queue merges the same site into ONE row "Entrar uma vez";
//   4. a tab of hers closed: the footer's closed view shows it with "Reabrir", which brings it back; closed again, Ctrl+Shift+T
//      brings it back too.
// TETHER_PAD_SHOTS=<dir> saves list.png (one row hovered), queue.png and closed.png there, at the pad's real width (330 px).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { killElectron } from './electron.ts'
import { padShot } from './pad-shots.ts'
import { FAKE_SOUL_CMD as FAKE_SOUL, daemonMain, inBrowser, launchHidden, root, sleep } from './browser-kit.ts'

type Row = { key: string; kind: string; owner?: string; name?: string; summary?: string; open?: boolean; id?: string; title?: string; sub?: string; badge?: string; current?: boolean; fav?: string }
type PadView = {
  rows: Row[]
  view: { mode: string; strip: string; footer: string; requests: { kind: string; count: number; rows: { title: string; act: string; ids: string[] }[] }[] }
}
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    slots(): SlotState[]
    openSlot(id: string): Promise<void>
    browserPanes(): { id: string; tabId?: string }[]
    browserPad(): PadView | undefined
    browserPadOpen(): void
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> }
}

const pipe = `\\\\.\\pipe\\tether-guias-m3-${process.pid}`
const PAD = '#pads [data-pad="browser.tabs"]'

function serve(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Página ${path.slice(1)}</title><body><h1>${path}</h1>`)
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, base: `http://localhost:${(server.address() as AddressInfo).port}` })))
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('Guias: Suas first, agents grouped (asking first), strip and merged login, Reabrir and Ctrl+Shift+T', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const site = await serve()
  const home = mkdtempSync(join(tmpdir(), 'tether-guias-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  turnComputerOff(home)
  process.env.TETHER_SOUL_CMD = FAKE_SOUL
  const shotsDir = process.env.TETHER_PAD_SHOTS
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    await confirmComputerOff(home)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    const B = <R>(fn: (t: any, a: any) => R | Promise<R>, a?: unknown): Promise<R> =>
      inBrowser(app!, new Function('_e', 'a', `return (${fn.toString()})(globalThis.__browserTabs, a)`) as never, a) as Promise<R>
    const pad = async (): Promise<PadView> => (await win.evaluate(() => window.__tether.browserPad()))!
    const shot = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await sleep(500)
      const b64 = await app!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(b64, 'base64'))
    }
    const agent = async (name: string): Promise<string> => {
      const slot = await win.evaluate(async a => {
        const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: a.cwd, name: a.name, start: true })
        await window.__tether.openSlot(r.slot!.slotId)
        return r.slot!.slotId
      }, { cwd: home, name })
      await until(`${name} runs`, async () => (await win.evaluate(() => window.__tether.slots())).find(s => s.slotId === slot)?.status === 'running', 20_000)
      return slot
    }
    const alfa = await agent('Alfa')
    const beta = await agent('Beta')
    const gama = await agent('Gama')
    const mk = async (owner: string, path: string): Promise<string> => (await B((t, a) => t.create(a.owner, a.url), { owner, url: `${site.base}${path}` })).tabId
    const mine1 = await mk('person', '/minha-1')
    const mine2 = await mk('person', '/minha-2')
    const a1 = await mk(alfa, '/login')
    const b1 = await mk(beta, '/login')
    await mk(gama, '/docs')
    await until('five panes', async () => (await win.evaluate(() => window.__tether.browserPanes())).length === 5)
    // Alfa and Beta ask her to log in to the same site.
    for (const [tabId, owner] of [[a1, alfa], [b1, beta]] as const) {
      await B((t, a) => { t.control.ask(a.tabId, a.owner, { message: 'entrar para seguir', kind: 'login', timeoutMs: 600_000 }); return true }, { tabId, owner })
    }
    await win.evaluate(() => window.__tether.browserPadOpen())
    await win.waitForSelector(`${PAD} .rpad`)

    // ---- 1 + 2: Suas first and open; the asking groups next, open; Gama folded with its own line ----
    const groups = await until('groups in order', async () => {
      const v = await pad()
      const g = v.rows.filter(r => r.kind === 'group')
      return g.length === 4 && v.view.strip !== '' ? g : undefined
    })
    assert.equal(groups[0]!.key, 'g:person', `Suas first (${groups.map(g => g.key).join(', ')})`)
    assert.equal(groups[0]!.name, 'Suas')
    assert.ok(groups[0]!.open, 'Suas open by default')
    assert.deepEqual(new Set(groups.slice(1, 3).map(g => g.owner)), new Set([alfa, beta]), 'the groups asking come right after hers')
    for (const g of groups.slice(1, 3)) {
      assert.ok(g.open, `${g.name}: an asking group opens by itself`)
      assert.equal(g.summary, '⚠ 1 login', `${g.name}: its line`)
    }
    assert.equal(groups[3]!.owner, gama)
    assert.equal(groups[3]!.open, false, 'a group without request stays folded')
    const v1 = await pad()
    const alfaRow = v1.rows.find(r => r.id === `open:${a1}`)!
    assert.equal(alfaRow.badge, 'login')
    assert.match(alfaRow.sub ?? '', /^localhost:\d+ · até \d\d:\d\d/, `domain and lease below (${alfaRow.sub})`)
    assert.ok(alfaRow.fav, 'a favicon or a letter leads the row')
    const mineRow = v1.rows.find(r => r.id === `open:${mine1}`)!
    assert.doesNotMatch(mineRow.sub ?? '', /até/, 'her own tabs have no lease')

    // Her tab as navigation: a click brings it to the front, and its row is lit.
    await win.locator(`${PAD} .rpad-row[data-key="r:open:${mine1}"] .rpad-title`).click()
    // The reveal may close a floating pad: open it again to read its rows.
    await win.evaluate(() => window.__tether.browserPadOpen())
    await until('her tab lit', async () => (await pad()).rows.find(r => r.id === `open:${mine1}`)?.current)
    assert.equal((await pad()).rows.find(r => r.id === `open:${mine2}`)?.current, false)
    await win.locator(`${PAD} .rpad-row[data-key="r:open:${a1}"]`).hover()
    await padShot(app, win, shotsDir, PAD, 'list')

    // ---- 3: the strip and the queue: the same site is one row "Entrar uma vez" ----
    assert.equal((await pad()).view.strip, '⚠ 2 pedidos · 2 logins')
    await win.locator(`${PAD} .rpad-strip`).click()
    const q = await until('the queue', async () => { const v = await pad(); return v.view.mode === 'requests' ? v.view.requests : undefined })
    assert.equal(q.length, 1)
    assert.equal(q[0]!.kind, 'login')
    assert.equal(q[0]!.count, 2)
    assert.equal(q[0]!.rows.length, 1, 'one site, one row')
    assert.equal(q[0]!.rows[0]!.act, 'Entrar uma vez')
    assert.equal(q[0]!.rows[0]!.ids.length, 2)
    assert.equal(await win.locator(`${PAD} .rpad-qrow .rpad-qact`).first().textContent(), 'Entrar uma vez')
    await padShot(app, win, shotsDir, PAD, 'queue')
    await win.locator(`${PAD} .rpad-requests`).focus()
    await win.keyboard.press('Escape')
    await until('back to the list', async () => (await pad()).view.mode === 'list')

    // ---- 4: a tab of hers closed comes back with "Reabrir", and with Ctrl+Shift+T ----
    const row = win.locator(`${PAD} .rpad-row[data-key="r:open:${mine2}"]`)
    await row.hover()
    await row.locator('[data-ract="resource.close"]').click()
    await until('her tab closed', async () => !(await win.evaluate(() => window.__tether.browserPanes())).some(p => p.id.endsWith('minha-2') || false) && (await pad()).view.footer !== '')
    await win.locator(`${PAD} .rpad-foot-label`).click()
    const closedRow = win.locator(`${PAD} .rpad-closed .rpad-row`).filter({ hasText: 'minha-2' })
    await until('the closed row', async () => (await closedRow.count()) === 1)
    await padShot(app, win, shotsDir, PAD, 'closed')
    await closedRow.hover()
    await closedRow.locator('button[data-act="reopen"]').click()
    const reopened = await until('Reabrir brings it back', async () => {
      const t = (await B(t => t.registry.list())) as { tabId: string; ownerSlotId: string; url: string }[]
      return t.find(x => x.ownerSlotId === 'person' && x.url.endsWith('/minha-2'))
    })
    await until('its pane', async () => (await win.evaluate(() => window.__tether.browserPanes())).some(p => p.tabId === reopened.tabId))
    // Closed again (the pad's ✕), then Ctrl+Shift+T. The pad may have closed with the reveal: open it, then back to its list.
    if (!(await win.locator(`${PAD} .rpad`).isVisible())) await win.evaluate(() => window.__tether.browserPadOpen())
    if ((await pad()).view.mode !== 'list') { await win.locator(`${PAD} .rpad-closed`).focus(); await win.keyboard.press('Escape') }
    await until('back in the list', async () => (await pad()).view.mode === 'list' && (await pad()).rows.some(r => r.id === `open:${reopened.tabId}`))
    const row2 = win.locator(`${PAD} .rpad-row[data-key="r:open:${reopened.tabId}"]`)
    await row2.hover()
    await row2.locator('[data-ract="resource.close"]').click()
    await until('closed again', async () => !((await B(t => t.registry.list())) as { tabId: string }[]).some(x => x.tabId === reopened.tabId))
    await until('in the closed history', async () => (await pad()).view.footer !== '')
    await win.locator(`${PAD} .rpad-scroller`).first().focus()
    await win.keyboard.press('Control+Shift+T')
    await until('Ctrl+Shift+T brings it back', async () => {
      const t = (await B(t => t.registry.list())) as { tabId: string; ownerSlotId: string; url: string }[]
      return t.some(x => x.ownerSlotId === 'person' && x.url.endsWith('/minha-2'))
    })
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    site.server.close()
    try { rmSync(home, { recursive: true, force: true }) } catch { /* the home of a test */ }
  }
})
