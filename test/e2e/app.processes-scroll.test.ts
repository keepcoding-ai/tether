// The "Processos" pad keeps where the list was when it redraws (extensions/processes/pad-keep.ts), in both views:
// against the real app built with TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe), a REAL tetherd and a
// REAL tether-procd. Enough processes (each with a port) are started through the CLI to make "Processos" and "Portas"
// scroll; the list is scrolled down and redraws the person did not ask for are fired:
//   - a process event (a use taken and released by another agent): the row changes, the tree is replaced;
//   - the pad hidden and shown again (what the pad does on every show);
// and the position (scrollTop) and the keyboard's place stay put. Each view keeps its own position across a switch.
// The 1-minute clock runs the same `draw()`; it is not waited for here.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.processes-scroll.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { ProcState } from '../../src/daemon/procs.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Box = { top: number; scrollHeight: number; clientHeight: number }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): { visible: boolean; view: string; groups: { rows: { name: string; people: string }[] }[]; ports: { port: number }[] } | null
    processesOpenPad(): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
    togglePad(id: string): void
  }
}
declare const document: { querySelector(s: string): unknown; activeElement: { dataset?: Record<string, string>; closest?(s: string): { dataset: Record<string, string> } | null } | null }

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
const pipe = `\\\\.\\pipe\\tether-procs-scroll-${process.pid}`
const COUNT = 16

/** A process that listens on the port it is given and stays up. */
const FIXTURE = `
import { createServer } from 'node:http'
createServer((q, s) => s.end('ok')).listen(Number(process.argv[2]), 'localhost')
console.log('pronto ' + process.pid)
setInterval(() => {}, 1 << 30)
`

function freePort(): Promise<number> {
  return new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)) }) })
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('processes pad: the list stays where it was on a redraw, in Processos and in Portas', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-scroll-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-scroll-work-'))
  const fixture = join(work, 'proc.mjs')
  writeFileSync(fixture, FIXTURE)
  const daemons: Owned[] = []
  const seen = new Set<number>()
  let app: ElectronApplication | undefined

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const env: NodeJS.ProcessEnv = { ...cleanEnv(), TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_PROCD_PIPE', 'TETHER_CLAUDE_ARGS']) delete env[k]
    return new Promise(res => execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  }
  const ok = async (args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }

  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 520))
    const pad = async () => (await win.evaluate(() => window.__tether.processesPad()))!
    const box = (): Promise<Box | null> => win.evaluate(sel => {
      const b = document.querySelector(`${sel} .pr-body`) as { scrollTop: number; scrollHeight: number; clientHeight: number } | null
      return b ? { top: b.scrollTop, scrollHeight: b.scrollHeight, clientHeight: b.clientHeight } : null
    }, PAD)
    const scrollTo = (top: number): Promise<void> => win.evaluate(([sel, t]) => { (document.querySelector(`${sel} .pr-body`) as { scrollTop: number }).scrollTop = t as number }, [PAD, top] as const)
    /** Tags the tree on screen; a redraw replaces it, so the tag disappearing proves a redraw happened. */
    const tag = (): Promise<void> => win.evaluate(sel => { (document.querySelector(`${sel} .pr-pad-in`) as { dataset: Record<string, string> }).dataset.tag = 'old' }, PAD)
    const redrawn = async (): Promise<boolean> => win.evaluate(sel => (document.querySelector(`${sel} .pr-pad-in`) as { dataset: Record<string, string> }).dataset.tag !== 'old', PAD)
    // The view is a pinned group of the pad's header: its button opens the choices.
    const view = async (v: 'procs' | 'ports'): Promise<void> => {
      await win.locator('#pads section[data-pad="processes.list"] .pad-head .ab-act[data-id="group:processes.view"]').click()
      await win.locator(`#ctx-menu li[data-row-id="processes.view-${v}"]`).click()
    }
    /** Scrolls the current view down, fires the redraws, and checks the position did not move. */
    const holdsAcrossRedraws = async (label: string, fire: () => Promise<void>, wait: () => Promise<unknown>): Promise<number> => {
      const b = (await box())!
      assert.ok(b.scrollHeight > b.clientHeight + 200, `${label}: the list must scroll (scrollHeight ${b.scrollHeight}, clientHeight ${b.clientHeight})`)
      await scrollTo(Math.floor((b.scrollHeight - b.clientHeight) / 2))
      const at = (await box())!.top
      assert.ok(at > 100, `${label}: scrolled down (${at})`)
      await tag()
      await fire()
      await wait()
      await until(`${label}: the tree was redrawn`, redrawn)
      await sleep(300)
      assert.equal((await box())!.top, at, `${label}: the list jumped`)
      return at
    }

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .pr-empty`)
    for (let i = 0; i < COUNT; i++) {
      const port = await freePort()
      await ok(['proc', 'start', `svc-${String(i).padStart(2, '0')}`, '--port', String(port), '--', 'node', fixture, String(port)])
    }
    const procs = JSON.parse(await ok(['proc', 'ls', '--json'])) as ProcState[]
    for (const p of procs) if (p.pid) seen.add(p.pid)
    await until('all rows are up', async () => (await pad()).groups.flatMap(g => g.rows).length === COUNT)

    // ---- Processos: a process event (a use by another agent) and the pad shown again ----
    const procsAt = await holdsAcrossRedraws('Processos, process event',
      () => ok(['proc', 'use', 'svc-00', '10m', 'e2e do scroll', '--as', 'kai']).then(() => undefined),
      () => until('the use shows on the row', async () => (await pad()).groups.flatMap(g => g.rows).find(r => r.name === 'svc-00')?.people.includes('em uso por')))
    await tag()
    await win.evaluate(() => window.__tether.togglePad('processes.list'))
    await until('pad hidden', async () => !(await pad()).visible)
    await win.evaluate(() => window.__tether.processesOpenPad())
    await until('pad shown again', async () => (await pad()).visible)
    await until('the tree was redrawn when shown', redrawn)
    await sleep(300)
    assert.equal((await box())!.top, procsAt, 'Processos: the list jumped when the pad was shown again')

    // ---- the keyboard stays on its control across a redraw ----
    const focusName = 'svc-12'
    await win.locator(`${PAD} .pr-row[data-proc="${focusName}"] button[data-action="output"]`).focus()
    const focused = (): Promise<string> => win.evaluate(() => {
      const a = document.activeElement
      return `${a?.closest?.('.pr-row')?.dataset.proc ?? ''}/${a?.dataset?.action ?? ''}`
    })
    assert.equal(await focused(), `${focusName}/output`)
    const topBefore = (await box())!.top
    await tag()
    await ok(['proc', 'release', 'svc-00', '--as', 'kai'])
    await until('the use ended on the row', async () => (await pad()).groups.flatMap(g => g.rows).find(r => r.name === 'svc-00')?.people.includes('em uso por') === false)
    await until('the tree was redrawn', redrawn)
    assert.equal(await focused(), `${focusName}/output`, 'the focus was lost on a redraw')
    assert.equal((await box())!.top, topBefore, 'the focused control scrolled the list')

    // ---- Portas: its own position, kept across the same redraws ----
    await view('ports')
    await until('ports listed', async () => (await pad()).ports.length >= COUNT)
    assert.equal((await box())!.top, 0, 'the ports view starts at the top, not at the other view\'s position')
    const portsAt = await holdsAcrossRedraws('Portas, process event',
      () => ok(['proc', 'use', 'svc-01', '10m', 'e2e do scroll', '--as', 'kai']).then(() => undefined),
      () => sleep(1500))
    await win.evaluate(() => window.__tether.togglePad('processes.list'))
    await until('pad hidden (ports)', async () => !(await pad()).visible)
    await tag()
    await win.evaluate(() => window.__tether.processesOpenPad())
    await until('pad shown again (ports)', async () => (await pad()).visible)
    await until('the tree was redrawn when shown (ports)', redrawn)
    await sleep(300)
    assert.equal((await box())!.top, portsAt, 'Portas: the list jumped when the pad was shown again')

    // ---- each view keeps its own position across a switch ----
    await view('procs')
    await until('back in Processos', async () => (await pad()).view === 'procs')
    assert.equal((await box())!.top, topBefore, 'Processos did not return to where it was')
    await view('ports')
    await until('back in Portas', async () => (await pad()).view === 'ports')
    assert.equal((await box())!.top, portsAt, 'Portas did not return to where it was')
    await ok(['proc', 'release', 'svc-01', '--as', 'kai'])
  } finally {
    try {
      const h = await cli(['proc', 'host', '--json'])
      const host = h.code === 0 ? JSON.parse(h.stdout) as { pid: number } | null : null
      if (host) seen.add(host.pid)
      await cli(['proc', 'host', 'stop', '--force'])
    } catch { /* tetherd gone: the host goes when its processes are stopped below */ }
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && (daemons.some(d => pidAlive(d.pid)) || [...seen].some(pidAlive)); i++) await sleep(500)
    const left = [...seen].filter(pidAlive)
    for (let i = 0; i < 5; i++) {
      try { rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); break } catch { await sleep(300) }
    }
    assert.deepEqual(left, [], 'processes left after the test')
  }
})
