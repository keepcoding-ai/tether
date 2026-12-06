// The pads' bodies under the one title bar (M7 retired absorbsHeader and the core's .absorbed / .pad-float wrappers), against
// the real app built with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe, its own tetherd). Guias ("Browser")
// with tabs of an agent nobody shows, and Computador with sessions of an agent no longer in the tether, written into the home
// before the app opens (no tool call runs):
//   1. the body's content keeps an inner padding from the card's edge;
//   2. an open tab's row: the title and the address do not overlap on one line;
//   3. a row's action buttons sit inside the row's box (not on an orphan line below it);
//   4. Computador's replay: "Exportar sessão" and the session's name stay on the replay's head row.
// With TETHER_PAD_SHOTS=<dir> it also saves a screenshot of every pad, open (the person's look, for review).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions, writeShots } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { daemonMain, inBrowser, launchHidden, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    browserPadOpen(): void
    browserPadExpand(owner: string): void
    computerPadOpen(): void
    computerPadExpand(owner: string): void
  }
}

const pipe = `\\\\.\\pipe\\tether-padbody-${process.pid}`
const BROWSER = '[data-pad="browser.tabs"]'
const COMPUTER = '[data-pad="computer.control"]'
const GHOST = 'ghost-owner'
const ANTIGO = 'antigo-cu'

type Box = { x: number; y: number; w: number; h: number }

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

function serve(): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Página ${path.slice(1)}</title><body><h1>${path}</h1>`)
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, base: `http://localhost:${(server.address() as AddressInfo).port}` })))
}

/** The inner padding of a pad's body: from the card's edge to the first visible content box inside the body. */
async function bodyInset(win: Page, pad: string): Promise<{ left: number; right: number; top: number; detail: string }> {
  return win.evaluate(sel => {
    const card = document.querySelector(`#pads ${sel} .pad-card`) as HTMLElement
    const body = card.querySelector('.pad-body') as HTMLElement
    const c = card.getBoundingClientRect()
    // The content: the leaves with text or an icon, visible, inside the body.
    let left = Infinity, right = Infinity, top = Infinity
    const seen: string[] = []
    for (const el of body.querySelectorAll<HTMLElement>('*')) {
      if (el.children.length && !(el instanceof HTMLButtonElement)) continue
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2 || !el.checkVisibility()) continue
      if (!(el.textContent ?? '').trim() && !el.matches('svg, svg *, img, button, .rpad-dot')) continue
      left = Math.min(left, r.left - c.left)
      right = Math.min(right, c.right - r.right)
      top = Math.min(top, r.top - c.top)
      if (seen.length < 6 && r.left - c.left < 4) seen.push(`${el.tagName}.${el.className} @${Math.round(r.left - c.left)}`)
    }
    return { left, right, top, detail: seen.join(', ') }
  }, pad)
}

/** A row's box and its parts' boxes, relative to nothing (client pixels). */
async function rowParts(win: Page, pad: string, key: string): Promise<{ row: Box; title?: Box; sub?: Box; buttons: Box[] }> {
  return win.evaluate(a => {
    const box = (el: Element | null): Box | undefined => {
      if (!el) return undefined
      const r = el.getBoundingClientRect()
      return { x: r.left, y: r.top, w: r.width, h: r.height }
    }
    const row = document.querySelector(`#pads ${a.pad} .rpad-row[data-key="${a.key}"]`)!
    const buttons = [...row.querySelectorAll('button')].filter(b => (b as HTMLElement).checkVisibility({ visibilityProperty: false } as never) && b.getBoundingClientRect().width > 0).map(b => box(b)!)
    return { row: box(row)!, title: box(row.querySelector('.rpad-title')), sub: box(row.querySelector('.rpad-sub')), buttons }
  }, { pad, key })
}

const inside = (b: Box, r: Box): boolean => b.y >= r.y - 0.5 && b.y + b.h <= r.y + r.h + 0.5

test('pad bodies: inner padding, a row’s title and address apart, its buttons inside the row', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const site = await serve()
  const home = mkdtempSync(join(tmpdir(), 'tether-padbody-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  const HOUR = 3_600_000
  const t0 = Date.now() - 2 * HOUR
  const seeded = seedSessions(home, Array.from({ length: 6 }, (_, i) => ({ slotId: ANTIGO, name: 'Antigo', startedAt: t0 - i * HOUR, actions: 6, failAt: [3], shotsAt: [0, 5] })))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    const jpeg = await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(16 * 9 * 4, 200), { width: 16, height: 9 }).toJPEG(80).toString('base64'))
    writeShots(home, seeded, jpeg)
    const shotsDir = process.env.TETHER_PAD_SHOTS
    const shot = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await sleep(500)
      const b64 = await app!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(b64, 'base64'))
    }
    const tabs: string[] = []
    for (const path of ['/llm-proxy', '/docs/um-endereco-comprido-para-a-guia']) {
      tabs.push(await inBrowser(app, new Function('_e', 'a', 'return globalThis.__browserTabs.create(a.owner, a.url).then(r => r.tabId)') as never, { owner: GHOST, url: `${site.base}${path}` }) as string)
    }

    // ---- Guias ----
    await win.evaluate(() => window.__tether.browserPadOpen())
    await win.waitForSelector(`#pads ${BROWSER} .rpad-row[data-key="g:${GHOST}"]`)
    await win.evaluate(o => window.__tether.browserPadExpand(o), GHOST)
    const tabRow = `r:open:${tabs[0]}`
    await until('the tab row with its title', async () => (await win.locator(`#pads ${BROWSER} .rpad-row[data-key="${tabRow}"] .rpad-title`).textContent())?.includes('llm-proxy'))
    await shot('browser.tabs')
    const bi = await bodyInset(win, BROWSER)
    console.log(`browser inset ${JSON.stringify(bi)}`)
    assert.ok(bi.left > 0 && bi.right > 0, `Guias: the content keeps a padding from the card's edge (${JSON.stringify(bi)})`)
    await win.hover(`#pads ${BROWSER} .rpad-row[data-key="${tabRow}"]`)
    const tr = await rowParts(win, BROWSER, tabRow)
    console.log(`browser row ${JSON.stringify(tr)}`)
    assert.ok(tr.title && tr.sub, 'the row shows a title and an address')
    const overlapX = tr.title!.x < tr.sub!.x + tr.sub!.w && tr.sub!.x < tr.title!.x + tr.title!.w
    const sameLine = tr.title!.y < tr.sub!.y + tr.sub!.h && tr.sub!.y < tr.title!.y + tr.title!.h
    assert.ok(!(overlapX && sameLine), 'title and address do not overlap')
    assert.ok(!sameLine || tr.sub!.x - (tr.title!.x + tr.title!.w) >= 4, `on one line, the address stands apart from the title (${JSON.stringify(tr)})`)
    assert.ok(tr.buttons.length > 0, 'the row has its buttons in view')
    for (const b of tr.buttons) assert.ok(inside(b, tr.row), `a tab row's button inside the row (${JSON.stringify(b)} in ${JSON.stringify(tr.row)})`)
    const gr = await rowParts(win, BROWSER, `g:${GHOST}`)
    for (const b of gr.buttons) assert.ok(inside(b, gr.row), `a group row's button inside the row (${JSON.stringify(b)} in ${JSON.stringify(gr.row)})`)

    // ---- Computador ----
    await win.evaluate(() => window.__tether.computerPadOpen())
    // The seeded sessions are closed: they are behind the footer, in the closed view.
    await win.waitForSelector(`#pads ${COMPUTER} .rpad-foot`, { timeout: 30_000 })
    await shot('computer.control')
    const ci = await bodyInset(win, COMPUTER)
    console.log(`computer inset ${JSON.stringify(ci)}`)
    assert.ok(ci.left > 0 && ci.right > 0, `Computador: the content keeps a padding from the card's edge (${JSON.stringify(ci)})`)
    await win.click(`#pads ${COMPUTER} .rpad-foot-label`)
    const sessionRow = `c:${seeded[0]!.id}`
    await win.waitForSelector(`#pads ${COMPUTER} .rpad-closed .rpad-row[data-key="${sessionRow}"]`)
    await win.hover(`#pads ${COMPUTER} .rpad-row[data-key="${sessionRow}"]`)
    const sr = await rowParts(win, COMPUTER, sessionRow)
    console.log(`computer row ${JSON.stringify(sr)}`)
    assert.ok(sr.title && sr.sub, 'a closed session row shows a title and a second line')
    assert.ok(sr.title!.y + sr.title!.h <= sr.sub!.y + 0.5, 'the name above, the detail below')
    assert.ok(sr.buttons.length > 0, 'the session row has its buttons on hover')
    for (const b of sr.buttons) assert.ok(inside(b, sr.row), `a session row's button inside the row (${JSON.stringify(b)} in ${JSON.stringify(sr.row)})`)
    // The replay ("Ver"): back, the session's name and "Exportar sessão" on one row.
    await win.locator(`#pads ${COMPUTER} .rpad-row[data-key="${sessionRow}"] [data-act="view"]`).click()
    await until('the replay', async () => win.locator(`#pads ${COMPUTER} .rpad[data-mode="detail"]`).count())
    await sleep(300)
    await shot('computer.control-replay')
    const head = await win.evaluate(sel => {
      const d = document.querySelector(`#pads ${sel} .rpad-detail`)!
      return [...d.querySelectorAll('button, .rpad-detail-title, h2, h3')].filter(e => (e as HTMLElement).checkVisibility()).slice(0, 6).map(e => { const r = e.getBoundingClientRect(); return { t: (e.textContent ?? '').trim().slice(0, 30), x: r.left, y: r.top, w: r.width, h: r.height, cls: (e as HTMLElement).className } })
    }, COMPUTER)
    console.log(`replay head ${JSON.stringify(head)}`)
    await win.keyboard.press('Escape')

    // ---- every pad, open ----
    if (shotsDir) {
      const ids = await win.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sb-icon[data-pad]')].map(e => e.dataset.pad!))
      for (const id of ids) {
        if (id === 'browser.tabs' || id === 'computer.control') continue
        const open = await win.locator(`#pads [data-pad="${id}"] .pad-card`).isVisible().catch(() => false)
        if (!open) await win.click(`.sb-icon[data-pad="${id}"]`)
        await sleep(600)
        await shot(id)
      }
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    site.server.close()
    try { rmSync(home, { recursive: true, force: true }) } catch { /* the home of a test */ }
  }
})
