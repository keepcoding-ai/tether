// E2E of the "Desempenho" screen (extensions/perf-screen) on a private TETHER_HOME and TETHER_USER_DIR, over a history written
// here (six hours of the rulers' files, with the app closed for a while and freezes of every cause) and three real shells:
//   1. ≡ "Desempenho" opens it in the peek card; "Abrir nesta mesa" makes it a tab;
//   2. the numbers on top, the chart, the parts, the freezes in plain words (with the tab to blame) and the programs of the tabs;
//      the period, the reading under the mouse and by the arrows, "Ver todas";
//   3. "Detalhes técnicos" is closed and asks nothing; open, it asks for the ruler and shows its bands; closed again, it stops;
//   4. hidden behind another tab, with the window hidden, or closed, no question reaches the main process (counted there);
//   5. captures, wide and narrow, dark and light, and nothing wider than the screen.
// Screenshots go to TETHER_SHOT_DIR (default test/e2e/artifacts): perf-screen-*.png.
// Kills go through test/kill.ts by identity only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

type Snap = {
  id: string; polls: number; polling: boolean; paints: number; range: number
  model: { state: string; top: Record<string, string>; parts: { name: string }[]; freezes: { duration: string; who: string; cause: string }[]; tabs: { name: string }[] } | null
  tech: { open: boolean; polls: number; polling: boolean; model: { state: string; bands: { id: string }[] } | null }
}
type Hooks = { connection(): { connected: boolean; pid?: number } | undefined; perfScreen(): Snap[]; newTab(): unknown }
type Slot = { slotId: string; memoryMB?: number }
declare const window: { __tether: Hooks; tether: { request(r: object): Promise<{ t: string; slot?: Slot; slots?: Slot[] }> }; innerWidth: number }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const pipe = `\\\\.\\pipe\\tether-perfscreen-${process.pid}`
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const SHOTS = process.env.TETHER_SHOT_DIR ?? join(root, 'test', 'e2e', 'artifacts')
const MIN = 60_000
const NAMES = ['Regente do site', 'Testes da loja', 'Servidor local']

const wave = (m: number, n: number): number => 1 + 0.04 * Math.sin(m / 7 + n) + 0.02 * Math.sin(m / 2.3 + n)
/** Six hours of the rulers, one line a minute; the app is closed from 200 to 150 minutes ago. */
function writeHistory(home: string, now: number): void {
  mkdirSync(join(home, 'perf'), { recursive: true })
  const app: string[] = [], daemon: string[] = [], ptyd: string[] = []
  for (let m = 6 * 60; m >= 1; m--) {
    const t = now - m * MIN
    const spike = m < 110 && m > 80 ? 1.5 : 1
    const proc = (type: string, mb: number, view?: string): object => ({ type, pid: 1, privateMB: Math.round(mb), workingSetMB: Math.round(mb), ...(view ? { view } : {}) })
    if (m > 200 || m < 150) app.push(JSON.stringify({ t, procs: [proc('Tab', 820 * spike * wave(m, 1), 'window'), proc('GPU', 205 * wave(m, 2)), proc('Browser', 139 * wave(m, 3)), proc('Tab', 27, 'webview'), proc('Utility', 12)] }))
    daemon.push(JSON.stringify({ t, mem: { rss: Math.round((430 + (360 - m) * 0.45) * wave(m, 4)) } }))
    ptyd.push(JSON.stringify({ t, mem: { rss: Math.round(110 * wave(m, 5)) } }))
  }
  for (const [name, lines] of [['app', app], ['tetherd', daemon], ['ptyd', ptyd]] as const) writeFileSync(join(home, 'perf', `${name}.jsonl`), `${lines.join('\n')}\n`)
}
/** The freezes, once the slot to blame exists: one line of tetherd's ruler. Two of the list never stopped anything (a wait, the disk), one is too short. */
function writeFreezes(home: string, now: number, slotId: string): void {
  const lag = (m: number, maxMs: number, over: object = {}): object => ({ t: now - m * MIN, kind: 'loop-lag', data: { maxMs, cpuMs: maxMs, machinePct: 30, ...over } })
  const slow = (m: number, ms: number, label: string, over: object = {}): object => ({ t: now - m * MIN, kind: 'slow', data: { ms, label, ...over } })
  const incidents = [
    slow(12, 1400, 'host:data', { slotId }), lag(12, 1390, { label: 'host:data', labelMs: 1400, slotId }), lag(47, 600, { cpuMs: 10, machinePct: 98 }), lag(95, 2600, { label: 'host:data', labelMs: 2590 }),
    lag(98, 1100, { label: 'timer:ronda', labelMs: 1090 }), lag(131, 700), lag(170, 800, { cpuMs: 12, machinePct: 100 }), lag(240, 600, { label: 'store:slot-write', labelMs: 590 }),
    lag(300, 1200, { label: 'net:client-data', labelMs: 1100 }), lag(20, 300), slow(33, 4000, 'req:stop:wall', { wall: true }), { t: now - 35 * MIN, kind: 'slow-io', data: { op: 'stat', ms: 900 } },
  ]
  appendFileSync(join(home, 'perf', 'tetherd.jsonl'), `${JSON.stringify({ t: now - MIN, incidents })}\n`)
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

async function launch(home: string, userDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_USER_DIR = userDir
  env.TETHER_E2E_HIDDEN = '1'
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => console.error(`renderer error: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') console.error(`renderer console: ${m.text()}`) })
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800))
  return { app, page }
}

async function until(what: string, fn: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (await fn()) return; await sleep(100) }
  assert.fail(`never: ${what}`)
}

const snap = async (page: Page): Promise<Snap | undefined> => (await page.evaluate(() => window.__tether.perfScreen()))[0]

/** Counts, in the main process, the questions the screen asks. */
async function countAsks(app: ElectronApplication): Promise<() => Promise<{ history: number; perf: number }>> {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
    const asks = (globalThis as unknown as { __asks: Record<string, number> }).__asks = { 'perf:history': 0, 'perf:get': 0 }
    for (const ch of Object.keys(asks)) {
      const real = handlers.get(ch)!
      handlers.set(ch, (...a) => { asks[ch as keyof typeof asks]!++; return real(...a) })
    }
  })
  return () => app.evaluate(() => { const a = (globalThis as unknown as { __asks: Record<string, number> }).__asks; return { history: a['perf:history']!, perf: a['perf:get']! } })
}

test('app perf screen: memory, freezes and programs in plain words; details on demand; it asks only while seen', async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit' })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-perfscreen-home-'))
  const userDir = mkdtempSync(join(tmpdir(), 'tether-perfscreen-user-'))
  mkdirSync(SHOTS, { recursive: true })
  writeHistory(home, Date.now())
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home, userDir))
    const daemonPid = (await page.evaluate(() => window.__tether.connection()))?.pid
    assert.ok(daemonPid && pidAlive(daemonPid), 'the app spawned a tetherd')
    daemons.push(await claim(daemonPid, { cmdIncludes: daemonMain, what: 'tetherd' }))

    const resize = async (w: number, h: number): Promise<void> => {
      await app!.evaluate(({ BrowserWindow }, z) => { const win = BrowserWindow.getAllWindows()[0]!; win.unmaximize(); win.setContentSize(z.w, z.h) }, { w, h })
      await page.waitForFunction(x => Math.abs(window.innerWidth - x) <= 1, w)
      await sleep(400)
    }
    const slots: string[] = []
    for (const name of NAMES) {
      const r = await page.evaluate(q => window.tether.request(q), { t: 'create', kind: 'shell', cwd: home, name, start: true })
      assert.ok(r.slot, `the shell ${name} was created: ${JSON.stringify(r)}`)
      slots.push(r.slot.slotId)
    }
    writeFreezes(home, Date.now(), slots[1]!)
    await until('the daemon measured the shells', () => page.evaluate(async ids => { const r = await window.tether.request({ t: 'list' }); return ids.every(i => (r.slots?.find(s => s.slotId === i)?.memoryMB ?? 0) > 0) }, slots), 90_000)
    const asks = await countAsks(app)

    // 1. from the menu to a tab.
    await page.click('#btn-menu')
    await page.waitForSelector('#app-menu:not([hidden])')
    await page.click('#app-menu > li.sub[data-submenu="tools"]')
    await page.click('#app-menu li[data-command="perf.show"]')
    await page.waitForSelector('#peek .perf-pane')
    await page.click('#peek .peek-open')
    await page.waitForSelector('#peek', { state: 'hidden' })
    await page.waitForSelector('.tether-tab[data-pane-type="perf"]')

    // 2. what the person reads.
    await until('the screen is ready', async () => (await snap(page))?.model?.state === 'ready')
    await until('the chart is drawn', async () => (await page.locator('.perf-chart svg path').count()) === 4)
    const m = (await snap(page))!.model!
    assert.match(m.top.now!, /^\d,\d GB$/)
    assert.match(m.top.nowSub!, /^há 6 h: \d,\d GB · pico: \d,\d GB, /)
    assert.equal(m.top.who, 'Janela')
    assert.match(m.top.last!, /^(há \d+ min|agora mesmo), por \d+,\d s$/)
    assert.match(m.top.lastSub!, /^\S.+: \S/)
    assert.deepEqual(m.parts.map(p => p.name), ['Janela', 'Serviço do tether', 'Placa de vídeo', 'Núcleo do app', 'Terminais', 'Páginas abertas', 'Auxiliares'])
// The app under test may freeze for real on a loaded machine: what was written here is there, in its order, among those.
    const told = m.freezes.map(f => `${f.duration} ${f.who}: ${f.cause}`)
    const written = ['1,4 s Serviço do tether: Muito texto chegando dos terminais (guia “Testes da loja”)', '0,6 s Computador ocupado: Outros programas usavam quase todo o processador',
      '2,6 s Serviço do tether: Muito texto chegando dos terminais', '1,1 s Serviço do tether: Conferência das rondas dos agentes', '0,7 s Causa desconhecida: A medição não apontou ninguém',
      '0,8 s Computador ocupado: Outros programas usavam quase todo o processador', '0,6 s Serviço do tether: Gravação do estado das guias', '1,2 s Serviço do tether: Muitos pedidos chegando da janela']
    assert.deepEqual(told.slice(-written.length), written)
    assert.deepEqual(m.tabs.map(t => t.name).sort(), [...NAMES].sort())
    assert.match(await page.locator('.perf-tabs .perf-sub').first().innerText(), /fora dos \d,\d GB do tether/)
    assert.ok((await page.locator('.perf-plot').innerText()).includes('janela fechada'), 'the hours with the app closed say so')
    assert.doesNotMatch(await page.locator('.perf-in').innerText(), /host:data|timer:|loop|renderer|p99/i, 'no jargon outside the details')

    const rows = page.locator('.perf-freeze')
    assert.equal(await rows.count(), 7)
    await page.click('.perf-freezes .perf-more')
    assert.equal(await rows.count(), (await snap(page))!.model!.freezes.length)
    await page.click('.perf-freezes .perf-more')
    assert.equal(await rows.count(), 7)

    // Compared between two readings of the history: a new one may redraw it.
    await until('reading the chart does not redraw it', async () => {
      await page.mouse.move(2, 2)
      const paints = (await snap(page))!.paints
      const drawn = await page.locator('.perf-plot').innerHTML()
      await page.locator('.perf-chart').hover({ position: { x: 300, y: 100 } })
      await page.waitForSelector('.perf-tip:not([hidden])')
      const now = await page.locator('.perf-plot').innerHTML()
      if ((await snap(page))!.paints !== paints) return false
      assert.equal(now, drawn)
      return true
    })
    assert.match(await page.locator('.perf-tip').innerText(), /Janela[\s\S]*Serviço do tether[\s\S]*Placa de vídeo[\s\S]*Demais partes/)
    await page.mouse.move(2, 2)
    await page.waitForSelector('.perf-tip', { state: 'hidden' })
    await page.focus('.perf-chart')
    await page.keyboard.press('ArrowLeft')
    await page.waitForSelector('.perf-tip:not([hidden])')
    await page.evaluate('document.activeElement.blur()')

    for (const [hours, head] of [[1, 'em 1 h'], [24, 'em 24 h'], [6, 'em 6 h']] as const) {
      await page.click(`.perf-seg button[data-hours="${hours}"]`)
      await until(`the ${hours} h period`, async () => (await page.locator('.perf-parts [data-delta]').innerText()) === head)
      assert.equal(await page.getAttribute(`.perf-seg button[data-hours="${hours}"]`, 'aria-pressed'), 'true')
      if (hours === 24) assert.ok((await page.locator('.perf-plot').innerText()).includes('sem anotações'), 'the hours before the first note say so')
    }

    // 3. the details, only when asked.
    assert.equal((await asks()).perf, 0, 'closed details never asked for the ruler')
    assert.deepEqual((await snap(page))!.tech, { open: false, polls: 0, polling: false, model: null })
    await page.click('.perf-tech summary')
    await until('the ruler answered twice', async () => { const t = (await snap(page))!.tech; return t.polls >= 2 && t.model?.state === 'ready' }, 12_000)
    assert.deepEqual(await page.locator('.perf-band').evaluateAll(list => list.map(e => (e as unknown as { dataset: Record<string, string> }).dataset.perfBand)), ['history', 'summary', 'renderer', 'memory', 'labels', 'waits'])
    const values = await page.locator('.perf-tech .perf-v').allTextContents()
    assert.ok(values.length >= 10 && values.every(t => t.trim() !== '') && values.some(t => /\d/.test(t)), `cells on screen: ${values.join(' | ')}`)
    assert.match(await page.locator('.perf-band[data-perf-band="waits"]').innerText(), /Encerramento de uma guia[\s\S]*Leitura no disco|Leitura no disco[\s\S]*Encerramento de uma guia/)

    // 5. captures (before 4, which closes the screen).
    const fits = async (what: string): Promise<void> => {
      const over = await page.evaluate("(() => { const p = document.querySelector('.perf-pane'); return [p.scrollWidth - p.clientWidth, ...[...p.querySelectorAll('.perf-in *')].filter(e => !e.closest('.perf-scroll, svg, .perf-tip') && e.getBoundingClientRect().right > p.getBoundingClientRect().right + 1).map(e => e.className || e.tagName)] })()") as unknown[]
      assert.deepEqual(over, [0], `${what}: nothing is wider than the screen`)
    }
    const theme = async (scheme: 'dark' | 'light'): Promise<void> => {
      await page.click('#btn-theme')
      await page.click(`#ctx-menu li[data-row-id="theme.${scheme}"]`)
      await page.waitForFunction(s => (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string> } } }).document.documentElement.dataset.theme === s, scheme)
      await sleep(300)
    }
    const shot = (name: string): Promise<unknown> => page.screenshot({ path: join(SHOTS, `perf-screen-${name}.png`) })
    for (const scheme of ['dark', 'light'] as const) {
      await resize(1280, 1000)
      await theme(scheme)
      if ((await snap(page))!.tech.open) await page.click('.perf-tech summary')
      await page.evaluate("document.querySelector('.perf-pane').scrollTop = 0")
      await fits(`wide, ${scheme}`)
      await shot(`wide-${scheme}`)
      await page.locator('.perf-chart').hover({ position: { x: 820, y: 100 } })
      await shot(`wide-${scheme}-reading`)
      await page.mouse.move(2, 2)
      await page.click('.perf-tech summary')
      await sleep(500)
      await page.evaluate("document.querySelector('.perf-tech').scrollIntoView()")
      await fits(`details, ${scheme}`)
      await shot(`wide-${scheme}-details`)
      await page.click('.perf-tech summary')
      await resize(560, 1000)
      await page.evaluate("document.querySelector('.perf-pane').scrollTop = 0")
      await fits(`narrow, ${scheme}`)
      await shot(`narrow-${scheme}`)
      await page.evaluate("document.querySelector('.perf-pane').scrollTop = 1e6")
      await shot(`narrow-${scheme}-end`)
    }
    await resize(1280, 800)

    // 4. unseen, it asks nothing: two of its own periods (the details, 3 s) and one of the history (30 s) go by in silence.
    await page.click('.perf-tech summary')
    await until('both are asking', async () => { const s = (await snap(page))!; return s.polling && s.tech.polling })
    const silent = async (what: string): Promise<void> => {
      await until(`${what}: both stopped`, async () => { const s = await snap(page); return !s || (!s.polling && !s.tech.polling) })
      const before = await asks()
      await sleep(33_000)
      assert.deepEqual(await asks(), before, `${what}: nothing was asked`)
    }
    const back = async (what: string, from: { history: number; perf: number }): Promise<void> =>
      until(`${what}: it asks again when seen`, async () => { const n = await asks(); return n.history > from.history && n.perf > from.perf })
    await page.evaluate(() => window.__tether.newTab())
    await silent('behind another tab')
    let last = await asks()
    await page.click('.tether-tab[data-pane-type="perf"]')
    await back('tab', last)
    const seeWindow = (state: string): Promise<unknown> => page.evaluate(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${state}' }); document.dispatchEvent(new Event('visibilitychange'))`)
    await seeWindow('hidden')
    await silent('window hidden')
    last = await asks()
    await seeWindow('visible')
    await back('window', last)
    await page.hover('.tether-tab[data-pane-type="perf"]')
    await page.click('.tether-tab[data-pane-type="perf"] [aria-label="Fechar desempenho"]')
    await until('the screen is closed', async () => (await snap(page)) === undefined)
    await silent('closed')
  } finally {
    if (app) await killElectron(app, root).catch(e => console.error(String(e)))
    for (const d of daemons) {
      const r = await killOwned(d, { tree: true })
      if (r === 'not-ours') console.error(`tetherd cleanup: pid ${d.pid} is no longer ours; not killed`)
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && daemons.some(d => pidAlive(d.pid))) await sleep(200)
    for (const dir of [home, userDir]) {
      for (let i = 0; i < 5; i++) {
        try { rmSync(dir, { recursive: true, force: true }); break } catch { await sleep(300) }
      }
    }
  }
})
