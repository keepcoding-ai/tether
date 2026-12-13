// The pad "Browser" (Tether Browser E10 + E11, design §5.2, §5.3, §12a; R3: on the agent-resources mold), against the real app
// built with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe, real tetherd, loopback only). Two real agents (inert
// "soul" slots) named Sonda and Beta, and a third owner nobody shows (its pane is gone: "encerrado"):
//   1. the tabs by agent (a group each, collapsed, its number of open tabs; an ended owner "· encerrado"), the header's pinned actions
//      ("Pausar" ↔ "Retomar", one slot), the counts; an open group shows each tab's title, address and ONE state word, the
//      agent's fresh action in the detail; the actions are in the row, not only on the right-click: each group's "⋯", each open
//      tab's bar (✕ Fechar, 👁 Espiar, ⋯) on the mold's;
//   2. "Ver guias do ‹agente›" in the agent pane's tab menu: the pad filtered to that agent, and "Mostrar todas";
//   3. a taken tab says "com você" and the icon counts it; a tab on another desk says "Em ‹mesa›"; a click on a row goes where
//      the tab is (its desk); a click on the agent's name goes to the agent;
//   4. "Pausar" / "Retomar" (all the tabs), and an agent group's own pause / resume (its "⋯", its right-click);
//   5. the agent ends: its group says "encerrado", and the header's "Limpar N" (the mold's) closes only those tabs, which leave the
//      list for the footer "Fechados 2"; in the closed view a row's ↺ reopens it with the person; the footer's "Limpar" asks and
//      erases them all for good (the footer hides);
//   6. the app reopens: the open groups are kept; a restored tab not loaded yet can be paused and resumed (E12);
//   7. a row's "✕" closes its tab; "Fechar tudo" of each group; the empty state; a closed row's ✕ takes that one tab out of the
//      closed view;
//   8. an agent acts on a tab (the row is "em uso"): its ✕ asks (the mold's box, saying what the agent loses), "Manter" keeps it,
//      the act closes it and "Desfazer" brings it back. TETHER_PAD_SHOTS=<dir> saves group-hover.png, confirm.png and undo.png
//      at the pad's real width (330 px).
// E12: an agent that lives with its pane closed is not "encerrado" (the slot's life decides, not the open panes).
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
import { EMPTY_HELP } from '../../extensions/browser/rules.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { confirmComputerOff, turnComputerOff } from './computer-off.ts'
import { revealCtxItem } from './ctx-menu-helpers.ts'
import { padShot } from './pad-shots.ts'
import { killElectron } from './electron.ts'
import { FAKE_SOUL_CMD as FAKE_SOUL, daemonMain, launchHidden, pidAlive, rawCdp, root, sleep, inBrowser } from './browser-kit.ts'

type Act = { pin: string; label: string }
type Row = { key: string; kind: string; owner?: string; name?: string; count?: string; summary?: string; open?: boolean; id?: string; state?: string; title?: string; sub?: string; badge?: string; use?: string; agentLink?: boolean; acts?: string[] }
type PadView = {
  state: string; emptyText: string; filter: string; header: string; footer: string; rows: Row[]
  view: { expanded: string[]; mode: string; closed: number; closedRows: number }
  badge: { count: number; attention: boolean; tooltip: string } | null
}
type Pane = { id: string; tabId?: string; owner?: string; chip: string; place?: string; control: string; controlText: string; action: string; state?: string }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    slots(): SlotState[]
    openSlot(id: string): Promise<void>
    desks(): { id: string }[]
    activeDesk(): string
    createDesk(where: string, ref: string): Promise<string>
    switchDesk(id: string): void
    movePaneToDesk(id: string, deskId: string): void
    browserPanes(): Pane[]
    browserPad(): PadView | undefined
    browserPadOpen(): void
    browserClick(tabId: string, where: string): void
    browserReveal(id: string): void
    detachPane(slotId: string): void
  }
  tether: { request(r: unknown): Promise<{ t: string; slot?: SlotState }> }
}
type Tabs = {
  create(owner: string, url: string, ticket?: boolean): Promise<{ tabId: string }>
  control: { control(id: string): string; pause(id: string): void }
  registry: { list(): { tabId: string; ownerSlotId: string }[] }
  gate(): Promise<{ port: number } | null>
}

const pipe = `\\\\.\\pipe\\tether-brpad-${process.pid}`
const PAD = '[data-pad="browser.tabs"]'
/** A row's detail without its lease ("até 15:40", M3): what this test checks is the address and the place. */
const noLease = (s: string | undefined): string | undefined => s?.replace(/ · até \d\d:\d\d( · prorrogada \d+×)?/, '')

function serve(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Página ${path.slice(1)}</title><body><h1>${path}</h1><input id=i>`)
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

test('browser pad: tabs by agent, filter, taken, pause, ended, closed and reopened, Lixeira, relaunch, close', { timeout: 420_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const site = await serve()
  const home = mkdtempSync(join(tmpdir(), 'tether-brpad-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  // The computer extension registers a real system-wide shortcut (Ctrl+Alt+Esc): off, or the test takes it from the person.
  turnComputerOff(home)
  const keysDir = join(home, 'browser', 'keys')
  mkdirSync(keysDir, { recursive: true })
  process.env.TETHER_SOUL_CMD = FAKE_SOUL
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  let spy: Awaited<ReturnType<typeof rawCdp>> | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    await confirmComputerOff(home)
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    const B = <R>(fn: (t: Tabs, a: any) => R | Promise<R>, a?: unknown): Promise<R> =>
      inBrowser(app!, new Function('_e', 'a', `return (${fn.toString()})(globalThis.__browserTabs, a)`) as never, a) as Promise<R>
    /** The pad as the person sees it (the hook reads the mold's rows in the DOM). */
    const pad = async (): Promise<PadView> => (await win.evaluate(() => window.__tether.browserPad()))!
    const group = (v: PadView, owner: string): Row | undefined => v.rows.find(r => r.key === `g:${owner}`)
    const item = (v: PadView, id: string): Row | undefined => v.rows.find(r => r.id === id)
    const panes = (): Promise<Pane[]> => win.evaluate(() => window.__tether.browserPanes())
    const row = (key: string) => win.locator(`#pads ${PAD} .rpad-row[data-key="${key}"]`)
    /** Opens an agent's group by a click on its header, as the person does (a click on an open one would close it). */
    const openGroup = async (owner: string): Promise<void> => {
      if (group(await pad(), owner)?.open) return
      await row(`g:${owner}`).click()
      await until(`${owner} open`, async () => group(await pad(), owner)?.open)
    }
    /** The pad header's pinned actions (the core's bar over the content). */
    const header = (): Promise<Act[]> => win.locator(`${PAD} .pad-head .ab-act[data-label]`).evaluateAll(els => els.map(e => ({ pin: (e as HTMLElement).dataset.pin ?? '', label: (e as HTMLElement).dataset.label ?? '' })))
    const headerClick = async (label: string): Promise<void> => { await win.locator(`${PAD} .pad-head .ab-act[data-label="${label}"]`).click() }
    /** A row of the pad header's "⋯" menu. */
    const headerMenu = async (label: string): Promise<void> => {
      await win.locator(`${PAD} .pad-head .ab-more`).click()
      await win.waitForSelector('#ctx-menu')
      await win.click(`#ctx-menu li:has-text("${label}")`)
    }
    /** A row of an agent group's menu (its right-click). */
    const groupMenu = async (owner: string, label: string): Promise<void> => {
      await row(`g:${owner}`).click({ button: 'right' })
      await win.waitForSelector('#ctx-menu')
      await win.click(`#ctx-menu li:has-text("${label}")`)
    }
    /** A row of an agent group's menu, from its "⋯" in view. */
    const groupMore = async (owner: string, label: string): Promise<void> => {
      await row(`g:${owner}`).locator('[data-act="group-menu"]').click()
      await win.waitForSelector('#ctx-menu')
      await win.click(`#ctx-menu li:has-text("${label}")`)
    }
    const shotsDir = process.env.TETHER_E2E_SHOTS
    const shot = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await sleep(400)
      const b64 = await app!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(b64, 'base64'))
    }
    const control = (id: string): Promise<string> => B((t, a) => t.control.control(a), id)
    const [d1] = await win.evaluate(() => window.__tether.desks().map(d => d.id)) as [string]

    const agent = async (name: string): Promise<string> => {
      const slot = await win.evaluate(async a => {
        const r = await window.tether.request({ t: 'create', kind: 'soul', cwd: a.cwd, name: a.name, start: true })
        await window.__tether.openSlot(r.slot!.slotId)
        return r.slot!.slotId
      }, { cwd: home, name })
      await until(`${name} runs`, async () => (await win.evaluate(() => window.__tether.slots())).find(s => s.slotId === slot)?.status === 'running', 20_000)
      return slot
    }
    const sonda = await agent('Sonda')
    const beta = await agent('Beta')
    const GHOST = 'ghost-owner'
    const mk = async (owner: string, path: string): Promise<string> => (await B((t, a) => t.create(a.owner, a.url), { owner, url: `${site.base}${path}` })).tabId
    const a1 = await mk(sonda, '/a1')
    const b1 = await mk(beta, '/b1')
    const a2 = await mk(sonda, '/a2')
    const g1 = await mk(GHOST, '/g1')
    await until('four panes', async () => (await panes()).length === 4)
    await win.evaluate(() => window.__tether.browserPadOpen())
    await win.waitForSelector(`#pads ${PAD} .rpad`)
    const port = new URL(site.base).port

    // ---- 1. the tabs by agent ----
    let v = await until('three groups', async () => { const x = await pad(); return x.header === '4 abertas' && x.rows.length === 3 ? x : undefined })
    assert.deepEqual(v.rows.map(r => [r.owner, r.name, r.count, r.open]), [
      [GHOST, 'Agente · encerrado', '1', false], [beta, 'Beta', '1', false], [sonda, 'Sonda', '2', false],
    ], 'a group per agent, collapsed, by name, with its number; the ended owner says so')
    assert.equal(v.footer, '', 'nothing closed: no footer')
    assert.deepEqual(v.rows.map(r => [r.owner, r.agentLink, r.acts]), [
      [GHOST, false, ['group-menu']], [beta, true, ['group-menu']], [sonda, true, ['group-menu']],
    ], 'each group with open tabs has its "⋯" in view; the name of a known agent is a link')
    assert.equal(v.state, 'list')
    assert.deepEqual(await header(), [{ pin: 'highlight', label: 'Limpar 1' }, { pin: 'primary', label: 'Mostrar todas' }, { pin: 'primary', label: 'Pausar' }, { pin: 'icon', label: 'Nova guia' }], 'the abandoned tab of the owner nobody shows: the mold’s "Limpar 1"; there is something to brake: "Pausar" ("Mostrar todas" in place, disabled)')
    assert.deepEqual([v.badge?.count, v.badge?.attention], [3, false], 'the icon counts the open tabs of the live agents (the one rule of the rail), neutral: nobody asks')
    await win.locator(`${PAD} .pad-head .ab-more`).click()
    await win.waitForSelector('#ctx-menu')
    const panelMenu = await win.locator('#ctx-menu li[role=menuitem]').allTextContents()
    assert.ok(panelMenu.some(t => t.includes('Sair de todas as contas')), `the panel menu: ${panelMenu.join(' | ')}`)
    assert.ok(!panelMenu.some(t => /lixeira|Fechar as guias de agentes encerrados/.test(t)), 'the close and the clean are the mold\u2019s: no trash, no "agentes encerrados" item')
    await win.keyboard.press('Escape')
    await win.waitForSelector('#ctx-menu', { state: 'detached' })
    await openGroup(sonda)
    v = await until('Sonda open with its titles', async () => { const x = await pad(); return item(x, `open:${a1}`)?.title === 'Página a1' && item(x, `open:${a2}`) ? x : undefined })
    // Born beside its agent's pane (not on the Browser desk): the row says where.
    const born = (await panes()).find(p => p.tabId === a1)!.place!
    assert.deepEqual([item(v, `open:${a1}`)!.state, noLease(item(v, `open:${a1}`)!.sub)], ['active', `localhost:${port} · Em ${born}`], 'an idle agent: the domain and where, no state word')
    assert.match(item(v, `open:${a1}`)!.badge ?? '', /^[0-9]{2}:[0-9]{2}$/, 'the value is the time, with no request')
    assert.equal(item(v, `open:${a1}`)!.use, 'free', 'idle: free (the mark dims)')
    assert.deepEqual(item(v, `open:${a1}`)!.acts, ['resource.close', 'browser.peek', 'more'], 'an open tab: the mold\u2019s bar, ✕ Fechar, 👁 Espiar, ⋯')
    assert.equal(group(v, sonda)!.open, true)

    // the agent's last action, in words (the gatekeeper's activity)
    const gate = (await B(t => t.gate()))!
    const KEY = 'padPADpadPADpadPADpadPADpadPAD12345'
    writeFileSync(join(keysDir, `${sonda}.key`), KEY)
    spy = await rawCdp(gate.port, KEY)
    const bs = (await spy.call('Target.attachToBrowserTarget')).result.sessionId as string
    const targets = (await spy.call('Target.getTargets', {}, bs)).result.targetInfos as { targetId: string; url: string }[]
    const t1 = targets.find(t => t.url.endsWith('/a1'))!
    const sid = (await spy.call('Target.attachToTarget', { targetId: t1.targetId, flatten: true })).result.sessionId as string
    await spy.call('Input.insertText', { text: 'x' }, sid)
    await until('"digitando em localhost" in the detail, the row in use', async () => { const r = item(await pad(), `open:${a1}`); return r?.sub?.includes(`digitando em localhost:${port}`) && r.use === 'use' })
    await until('the word goes stale, the row is free again', async () => { const r = item(await pad(), `open:${a1}`); return r?.sub?.includes('digitando') === false && r.use === 'free' }, 12_000)
    spy.close(); spy = undefined

    // ---- 2. "Ver guias do ‹agente›" in the agent pane's tab menu ----
    await win.locator('.tether-tab', { hasText: 'Beta' }).first().click({ button: 'right' })
    await win.waitForSelector('#ctx-menu')
    // The row lives in the "Agente ›" submenu of the tab menu: revealed (opened) like the person does.
    const seeRow = await revealCtxItem(win, 'Ver guias do Beta')
    assert.equal(await seeRow.count(), 1, `the menu: ${(await win.locator('#ctx-menu li').allTextContents()).join(' | ')}`)
    await seeRow.click()
    v = await until('filtered to Beta, its group open', async () => { const x = await pad(); return x.filter === 'Só as guias do Beta' && item(x, `open:${b1}`) ? x : undefined })
    assert.deepEqual(v.rows.filter(r => r.kind === 'group').map(r => r.owner), [beta])
    assert.ok((await header()).some(h => h.label === 'Mostrar todas' && h.pin === 'primary'))
    await headerClick('Mostrar todas')
    v = await until('all again', async () => { const x = await pad(); return x.filter === '' && x.rows.filter(r => r.kind === 'group').length === 3 ? x : undefined })

    // ---- 3. taken: "com você", counted; a click on a row goes where the tab is ----
    await win.evaluate(id => window.__tether.browserReveal(`web:${id}`), a1) // the bar of a pane out of sight is not painted until it appears
    await win.waitForSelector(`.br-web[data-tab="${a1}"] .br-web-actions .ab-act[data-pin="highlight"]`, { state: 'visible' })
    await win.evaluate(id => window.__tether.browserClick(id, 'bar'), a1) // "Assumir"
    await until('taken', async () => (await control(a1)) === 'user')
    await until('the row says "com você"', async () => item(await pad(), `open:${a1}`)?.sub?.includes(' · com você') === true)
    await shot('1-com-voce')
    await until('the icon counts it', async () => (await pad()).badge?.count === 3)
    assert.equal((await pad()).badge!.attention, false, 'a take is not a help request')
    assert.equal(await win.locator(`.sb-icon${PAD} .sb-badge`).textContent(), '3')
    const d2 = await win.evaluate(d => window.__tether.createDesk('after', d), d1)
    await win.evaluate(([id, to]) => window.__tether.movePaneToDesk(id, to), [`web:${a1}`, d2] as const)
    await until('a1 moved', async () => (await panes()).find(p => p.tabId === a1)?.place !== undefined)
    assert.equal((await panes()).find(p => p.tabId === a1)!.owner, sonda, 'the owner follows the tab')
    const place = (await panes()).find(p => p.tabId === a1)!.place!
    await until('the row says where it lives', async () => noLease(item(await pad(), `open:${a1}`)?.sub) === `localhost:${port} · com você · Em ${place}`)
    await win.evaluate(d => window.__tether.switchDesk(d), d1)
    await row(`r:open:${a1}`).click()
    await until('a click on the row goes to its desk', async () => (await win.evaluate(() => window.__tether.activeDesk())) === d2)
    // b1 is Beta's: it was born on Beta's desk (d1), so the click brings the person there from another desk.
    // "Ver guias do Beta" opened its group already: it stays open.
    assert.equal(group(await pad(), beta)?.open, true)
    await openGroup(beta)
    await row(`r:open:${b1}`).click()
    await until("a click on b1 goes to its owner's desk", async () => (await win.evaluate(() => window.__tether.activeDesk())) === d1)
    // A click on the agent's name goes to the agent (its pane is on d1); the group does not fold.
    await win.evaluate(d => window.__tether.switchDesk(d), d2)
    await row(`g:${sonda}`).locator('.rpad-owner').click()
    await until("a click on Sonda's name goes to its pane's desk", async () => (await win.evaluate(() => window.__tether.activeDesk())) === d1)
    assert.equal(group(await pad(), sonda)?.open, true, 'the name is not the fold')

    // ---- 4. pause all / resume all; the agent's own (its group's right-click) ----
    await headerClick('Pausar')
    await until('all paused but the held one', async () => (await control(a2)) === 'paused' && (await control(b1)) === 'paused' && (await control(a1)) === 'user')
    v = await until('rows say pausada', async () => { const x = await pad(); return item(x, `open:${a2}`)?.sub?.includes(' · pausada') && item(x, `open:${b1}`)?.sub?.includes(' · pausada') ? x : undefined })
    assert.ok(item(v, `open:${a1}`)!.sub?.includes(' · com você'), 'pausing does not take the tab from her hands')
    await until('the header offers "Retomar" highlighted', async () => (await header()).some(a => a.label === 'Retomar' && a.pin === 'highlight'))
    await shot('2-guia-pausada')
    await headerClick('Retomar')
    await until('all resumed', async () => (await control(a2)) === 'agent' && (await control(b1)) === 'agent')
    await groupMore(beta, 'Pausar as guias do Beta')
    await until('Beta paused, Sonda not', async () => (await control(b1)) === 'paused' && (await control(a2)) === 'agent')
    await groupMenu(beta, 'Retomar as guias do Beta')
    await until('Beta resumed', async () => (await control(b1)) === 'agent')

    // ---- 4b. E12: the pane of a LIVE agent is closed; it is not "encerrado" ----
    await win.evaluate(id => window.__tether.detachPane(id), sonda)
    await until('the pane of Sonda is gone', async () => (await win.locator(`.tether-tab[data-slot="${sonda}"]`).count()) === 0)
    await sleep(500)
    assert.equal(group(await pad(), sonda)!.name, 'Sonda', 'a closed pane does not end a live agent')
    assert.equal((await panes()).find(p => p.tabId === a2)!.controlText, 'Sonda usando', "the tab's own bar agrees")
    await win.evaluate(id => window.__tether.openSlot(id), sonda)
    await until('the pane of Sonda is back', async () => (await win.locator(`.tether-tab[data-slot="${sonda}"]`).count()) === 1)

    // ---- 5. the agent ends: "encerrado"; the header closes only the ended agents' tabs, into the closed history ----
    void win.evaluate(id => window.tether.request({ t: 'stop', slotId: id }), beta)
    await until('Beta ended', async () => group(await pad(), beta)?.name === 'Beta · encerrado', 50_000)
    await shot('3-agente-encerrado')
    await row(`g:${beta}`).hover()
    await padShot(app!, win, process.env.TETHER_PAD_SHOTS, PAD, 'group-hover')
    // An ended agent's tabs close with it (closed-rules tabsToCloseOnEnd): b1 may already be closed; g1 (an owner nobody shows) is not.
    // "Limpar N": the mold's, pinned in the pad bar, with the number of abandoned tabs (the ended agents' that she does not hold).
    await win.locator(`${PAD} .pad-head .ab-act[data-label^="Limpar "]`).click()
    v = await until('only Sonda has open tabs', async () => { const x = await pad(); return x.header === '2 abertas' && x.view.closed === 2 ? x : undefined })
    assert.deepEqual((await B(t => t.registry.list())).map(t => t.tabId).sort(), [a1, a2].sort(), 'main closed the tabs too')
    assert.ok(!group(v, GHOST) && !group(v, beta), 'agents with no open tab have no group in the list')
    assert.equal(v.footer, 'Fechados 2 · somem em 30 dias')
    // The closed view: a row says whose it was; its "Reabrir" (on hover) reopens it, held by the person
    await win.locator(`${PAD} .rpad-foot-label`).click()
    await until('the closed view', async () => (await pad()).view.closedRows === 2)
    const b1Row = win.locator(`${PAD} .rpad-closed .rpad-row`, { hasText: 'Página b1' })
    assert.match((await b1Row.locator('.rpad-sub').textContent()) ?? '', /^Beta · /)
    await b1Row.hover()
    await b1Row.locator('[data-act="reopen"]').click() // ↺
    v = await until('b1 reopened', async () => { const x = await pad(); return x.header === '3 abertas' && x.view.closed === 1 ? x : undefined })
    const reopened = (await B(t => t.registry.list())).find(t => t.ownerSlotId === beta)!
    assert.ok(reopened, 'a new tab of the same owner')
    await until('held by the person', async () => (await control(reopened.tabId)) === 'user')
    await win.locator(`${PAD} .rpad-closed`).focus()
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).view.mode === 'list')
    // The footer's "Limpar": it asks (it does not come back), then every closed tab goes for good; the footer hides
    await win.locator(`${PAD} .rpad-foot .rpad-clear`).click()
    await win.locator(`${PAD} .rpad-confirm .rpad-confirm-act`).click()
    await until('nothing closed left', async () => { const x = await pad(); return x.view.closed === 0 && x.footer === '' })

    // ---- 6. the app reopens: the open groups are kept; an unloaded tab can be paused ----
    await sleep(1500) // the layout's debounced save
    const expanded = (await pad()).view.expanded.sort()
    await killElectron(app, root)
    app = undefined
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    await win.evaluate(() => window.__tether.browserPadOpen())
    await win.waitForSelector(`#pads ${PAD} .rpad`)
    v = await until('the pad after reopening', async () => { const x = await pad(); return x.header === '3 abertas' ? x : undefined })
    assert.deepEqual(v.view.expanded.sort(), expanded, 'the open groups are kept')
    const unloaded = (await panes()).find(p => p.tabId === a2)!
    assert.equal(unloaded.state, 'not-loaded', 'a2 came back from layout.json without loading')
    await until('a live agent is not ended after the reopening', async () => group(await pad(), sonda)?.name === 'Sonda')
    await until('the header offers the brake', async () => (await header()).some(h => h.label === 'Pausar'))
    await headerClick('Pausar')
    await until('the unloaded tab is paused in main', async () => (await control(a2)) === 'paused')
    await win.evaluate(id => window.__tether.browserReveal(`web:${id}`), a2) // seen, the pane loads and its bar is painted (out of sight it is not)
    await until('and its bar says so', async () => { const p = (await panes()).find(q => q.tabId === a2)!; return p.controlText === 'Pausada' && p.action === 'Retomar' })
    await headerClick('Retomar')
    await until('resumed while not loaded', async () => (await control(a2)) === 'agent')

    // ---- 7. a row's "✕"; close each group's tabs; the empty state ----
    await openGroup(sonda)
    await row(`r:open:${a1}`).hover()   // a row's bar shows on hover
    await row(`r:open:${a1}`).locator('[data-ract="resource.close"]').click()
    await until('a1 closed by its "✕"', async () => !(await B(t => t.registry.list())).some(t => t.tabId === a1))
    for (const owner of [sonda, beta]) await groupMenu(owner, 'Fechar tudo')
    // The empty state is drawn with the pad's sync, the mold's footer at its next frame: both are waited for.
    v = await until('the empty state', async () => { const x = await pad(); return x.state === 'empty' && x.view.closed === 3 ? x : undefined })
    assert.equal(v.emptyText, EMPTY_HELP)
    assert.equal(v.badge, null)
    assert.equal((await panes()).length, 0)
    // A closed row's ✕: that one tab leaves the closed view
    await win.locator(`${PAD} .rpad-foot-label`).click()
    await until('the closed view again', async () => (await pad()).view.closedRows === 3)
    const firstClosed = win.locator(`${PAD} .rpad-closed .rpad-row`).first()
    await firstClosed.hover()
    await firstClosed.locator('.rpad-remove').click()
    await until('one taken out', async () => (await pad()).view.closed === 2)
    await win.locator(`${PAD} .rpad-closed`).focus()
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).view.mode === 'list')

    // ---- 8. an agent acts on a tab: its ✕ asks, Manter keeps it, the act closes it, Desfazer brings it back ----
    const u1 = await mk(sonda, '/u1')
    await until('the new tab’s row', async () => group(await pad(), sonda))
    await openGroup(sonda)
    const gate2 = (await B(t => t.gate()))!
    spy = await rawCdp(gate2.port, KEY)
    const bs2 = (await spy.call('Target.attachToBrowserTarget')).result.sessionId as string
    const targets2 = (await spy.call('Target.getTargets', {}, bs2)).result.targetInfos as { targetId: string; url: string }[]
    const sid2 = (await spy.call('Target.attachToTarget', { targetId: targets2.find(t => t.url.endsWith('/u1'))!.targetId, flatten: true })).result.sessionId as string
    const act = async (): Promise<void> => { await spy!.call('Input.insertText', { text: 'x' }, sid2) }
    const u1Row = row(`r:open:${u1}`)
    await act()
    await until('the row is in use', async () => item(await pad(), `open:${u1}`)?.use === 'use')
    await u1Row.hover()
    await u1Row.locator('[data-ract="resource.close"]').click()
    const box = win.locator(`${PAD} .rpad-confirm-box`)
    await box.waitFor()
    assert.match((await box.textContent()) ?? '', /Sonda.*usando[^]*Sonda perde o que estava fazendo/, 'it says what the agent loses')
    await padShot(app!, win, process.env.TETHER_PAD_SHOTS, PAD, 'confirm')
    await box.locator('.rpad-confirm-keep-btn').click()
    await box.waitFor({ state: 'detached' })
    assert.ok((await B(t => t.registry.list())).some(t => t.tabId === u1), 'Manter: the tab stays open')
    await act()
    await until('in use again', async () => item(await pad(), `open:${u1}`)?.use === 'use')
    await u1Row.hover()
    await u1Row.locator('[data-ract="resource.close"]').click()
    await win.locator(`${PAD} .rpad-confirm .rpad-confirm-act`).click()
    await until('u1 closed by the confirm', async () => !(await B(t => t.registry.list())).some(t => t.tabId === u1))
    const undo = win.locator(`${PAD} .rpad-undo`)
    await undo.waitFor()
    assert.match((await undo.locator('.rpad-undo-text').textContent()) ?? '', /^Fechado: Página u1/)
    await padShot(app!, win, process.env.TETHER_PAD_SHOTS, PAD, 'undo')
    await undo.locator('.rpad-undo-btn').click()
    await until('Desfazer brings it back', async () => (await B(t => t.registry.list())).some(t => t.ownerSlotId === sonda && t.tabId !== u1))
  } finally {
    spy?.close()
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    site.server.close()
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
  }
})
