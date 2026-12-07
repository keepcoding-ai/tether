// The common pieces of the management pads (modelo das pranchetas de gestão, M1) in the three pads that wear the mold —
// Guias ("Browser"), Computador and Processos — against the real app built with TETHER_TEST_EXTENSIONS=1 (hidden window,
// private home and pipe, its own tetherd). Each pad has closed resources written into the home before the app opens (closed
// tabs, closed computer sessions, stopped processes) and no request. In each pad:
//   1. the requests strip is hidden (no request);
//   2. the list holds no closed row; the footer is one line "Fechados N · somem em 30 dias" with "Limpar";
//   3. a click on the footer opens the closed view: the pad bar's name becomes the trail "‹ <Pad> / Fechados", one row per
//      closed resource with who owned it, and Esc goes back to the list (the trail gone);
//   4. the trail's ‹ and the pad's name go back too.
// The closed view takes the whole pad: nothing the pad draws around the mold (its state line, its memory line) shows.
// Screenshots of each pad (list, closed view) go to TETHER_PAD_SHOTS=<dir>, when set.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { ProcCard, ProcEvent } from '../../src/daemon/procs.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { seedSessions } from './computer-sessions-seed.ts'
import { killElectron } from './electron.ts'
import { daemonMain, inBrowser, launchHidden, root, sleep } from './browser-kit.ts'

declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    browserPadOpen(): void
    computerPadOpen(): void
  }
}

const pipe = `\\\\.\\pipe\\tether-rpadm1-${process.pid}`
const PADS = [
  { id: 'browser.tabs', title: 'Browser', closed: 3, owner: 'Fechador' },
  { id: 'computer.control', title: 'Computador', closed: 2, owner: 'Antigo' },
  { id: 'processes.list', title: 'Processos', closed: 2, owner: 'agente-m1' },
] as const

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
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

/** Closed tabs of an agent (as the browser process reads them at start), stopped processes of another. */
function seedHome(home: string, work: string): void {
  const now = Date.now()
  mkdirSync(join(home, 'browser'), { recursive: true })
  const items = [0, 1, 2].map(n => ({ id: `closed-${n}`, ownerSlotId: 'closer-0', ownerName: 'Fechador', title: `Fechada ${n}`, url: `https://site.test/p/${n}`, closedAt: now - n * 60_000, by: 'agent' }))
  writeFileSync(join(home, 'browser', 'closed-tabs.json'), JSON.stringify({ v: 1, items }))
  const dir = join(home, 'procs')
  mkdirSync(dir, { recursive: true })
  for (let i = 0; i < 2; i++) {
    const name = `m1-${i}`
    const iso = (ms: number): string => new Date(now - ms).toISOString()
    const by = { kind: 'agent' as const, name: 'agente-m1' }
    const card: ProcCard = { v: 1, name, command: 'node', args: ['server.mjs'], cwd: work, env: {}, ports: [], stopGraceMs: 5000, info: {}, registeredBy: by, createdAt: iso(600_000), owner: 'agente-m1', purpose: `serviço ${i}` }
    const events: ProcEvent[] = [
      { v: 1, ts: iso(600_000), kind: 'registered', by },
      { v: 1, ts: iso(590_000), kind: 'started', by, run: 1, pid: 1 },
      { v: 1, ts: iso(300_000 - i * 1000), kind: 'ended', run: 1, code: 0, at: iso(300_000 - i * 1000), memoryMB: 40, cause: 'requested' },
    ]
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(card))
    writeFileSync(join(dir, `${name}.jsonl`), events.map(e => JSON.stringify(e)).join('\n') + '\n')
  }
}

test('M1 mold in the three pads: no strip at zero, the closed footer, the closed view with its trail, Esc and ‹ back', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const site = await serve()
  const home = mkdtempSync(join(tmpdir(), 'tether-rpadm1-'))
  const work = join(home, 'work')
  mkdirSync(work, { recursive: true })
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { browser: { localNetwork: 'allow' } } }))
  seedHome(home, work)
  const HOUR = 3_600_000
  seedSessions(home, [0, 1].map(i => ({ slotId: 'antigo-m1', name: 'Antigo', startedAt: Date.now() - (i + 2) * HOUR, actions: 4, failAt: [], shotsAt: [] })))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1400, 900) })
    const shotsDir = process.env.TETHER_PAD_SHOTS
    const shot = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await sleep(400)
      const b64 = await app!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(b64, 'base64'))
    }
    // One open tab of an agent, so the Guias list has a row.
    await inBrowser(app, new Function('_e', 'a', 'return globalThis.__browserTabs.create(a.owner, a.url).then(r => r.tabId)') as never, { owner: 'ghost-m1', url: `${site.base}/aberta` })

    for (const pad of PADS) {
      const P = `#pads [data-pad="${pad.id}"]`
      if (pad.id === 'browser.tabs') await win.evaluate(() => window.__tether.browserPadOpen())
      else if (pad.id === 'computer.control') await win.evaluate(() => window.__tether.computerPadOpen())
      else await win.click(`.sb-icon[data-pad="${pad.id}"]`)
      await until(`${pad.title}: the closed footer`, async () => win.locator(`${P} .rpad-foot`).isVisible())

      // 1. No request: no strip.
      assert.equal(await win.locator(`${P} .rpad-strip`).isVisible(), false, `${pad.title}: the requests strip is hidden at zero`)
      // 2. The footer's one line; the list holds no closed row.
      const foot = await until(`${pad.title}: the footer's count`, async () => {
        const t = { label: await win.textContent(`${P} .rpad-foot-label`), n: await win.textContent(`${P} .rpad-foot .rpad-n`), fade: await win.textContent(`${P} .rpad-foot .rpad-fade`) }
        return t.n === String(pad.closed) && t
      })
      assert.deepEqual(foot, { label: 'Fechados', n: String(pad.closed), fade: 'somem em 30 dias' }, `${pad.title}: the footer`)
      assert.ok(await win.locator(`${P} .rpad-foot .rpad-clear`).isVisible(), `${pad.title}: "Limpar" on the footer`)
      assert.equal(await win.locator(`${P} .rpad-list .rpad-row[data-state="closed"]`).count(), 0, `${pad.title}: no closed row in the list`)
      assert.equal(await win.locator(`${P} .pad-crumb-back`).count(), 0, `${pad.title}: the list has no trail`)
      await shot(`${pad.id}-list`)

      // 3. The closed view with its trail; Esc back.
      await win.click(`${P} .rpad-foot-label`)
      await until(`${pad.title}: the closed view`, async () => (await win.locator(`${P} .rpad[data-mode="closed"] .rpad-closed .rpad-row`).count()) === pad.closed)
      const trail = { back: await win.textContent(`${P} .pad-head .pad-crumb-back`), name: await win.textContent(`${P} .pad-head .pad-title`), sep: await win.textContent(`${P} .pad-head .pad-crumb-sep`), item: await win.textContent(`${P} .pad-head .pad-crumb-item`) }
      assert.deepEqual(trail, { back: '‹', name: pad.title, sep: '/', item: 'Fechados' }, `${pad.title}: the trail`)
      const subs = await win.locator(`${P} .rpad-closed .rpad-row .rpad-sub`).allTextContents()
      assert.ok(subs.every(s => s.startsWith(pad.owner)), `${pad.title}: each closed row says whose it was (${JSON.stringify(subs)})`)
      assert.equal(await win.locator(`${P} .rpad-closed .rpad-bar`).isVisible(), false, `${pad.title}: no inner "← voltar" under the trail`)
      const around = await win.evaluate(sel => [...document.querySelectorAll(`${sel} .pad-body > * > :not(.rpad)`)].filter(e => (e as HTMLElement).checkVisibility()).map(e => e.className), P)
      assert.deepEqual(around, [], `${pad.title}: the closed view takes the whole pad (nothing of the pad's own shows around it)`)
      await win.hover(`${P} .rpad-closed .rpad-row >> nth=0`)
      assert.ok(await win.locator(`${P} .rpad-closed .rpad-row >> nth=0 >> .rpad-remove`).isVisible(), `${pad.title}: ✕ on hover`)
      assert.ok(await win.locator(`${P} .rpad-closed .rpad-row >> nth=0 >> :is(.rpad-closed-act, .rpad-reopen) >> nth=0`).isVisible(), `${pad.title}: the pad's own action on hover`)
      await shot(`${pad.id}-closed`)
      await win.locator(`${P} .rpad-closed`).focus()
      await win.keyboard.press('Escape')
      await until(`${pad.title}: Esc back to the list`, async () => (await win.locator(`${P} .rpad[data-mode="list"]`).count()) === 1)
      assert.equal(await win.locator(`${P} .pad-crumb-back`).count(), 0, `${pad.title}: the trail is gone`)
      assert.equal(await win.textContent(`${P} .pad-head .pad-title`), pad.title)

      // 4. The trail's ‹ and the pad's name go back too.
      await win.click(`${P} .rpad-foot-label`)
      await until(`${pad.title}: closed again`, async () => (await win.locator(`${P} .rpad[data-mode="closed"]`).count()) === 1)
      await win.click(`${P} .pad-head .pad-crumb-back`)
      await until(`${pad.title}: ‹ back`, async () => (await win.locator(`${P} .rpad[data-mode="list"]`).count()) === 1)
      await win.click(`${P} .rpad-foot-label`)
      await until(`${pad.title}: closed once more`, async () => (await win.locator(`${P} .rpad[data-mode="closed"]`).count()) === 1)
      await win.click(`${P} .pad-head .pad-title`)
      await until(`${pad.title}: the name back`, async () => (await win.locator(`${P} .rpad[data-mode="list"]`).count()) === 1)
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true }).catch(() => {})
    site.server.close()
    try { rmSync(home, { recursive: true, force: true }) } catch { /* the home of a test */ }
  }
})
