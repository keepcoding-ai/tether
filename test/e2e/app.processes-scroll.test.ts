// The "Processos" pad keeps where the list was when something changes (the mold's virtual list, app/renderer/resource-pad.ts:
// a change rebinds its own row, nothing else), in both views: against the real app built with TETHER_TEST_EXTENSIONS=1
// (hidden window, private home and pipe), a REAL tetherd and a REAL tether-procd. Enough processes (each with a port) are
// started through the CLI to make "Processos" and "Portas" scroll; the list is scrolled down and changes the person did not
// ask for come:
//   - a process event (another agent notes what the process is for: the row's tip changes): its row changes, the list stays;
//   - the pad hidden and shown again;
// and the position (scrollTop) and the keyboard's place stay put, even on the row that changed. Each view keeps its own
// position across a switch. The minute's clock writes the time cells only (app.perf-processes-pad counts it).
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
    processesPad(): { visible: boolean; view: string; groups: { rows: { name: string; people: string }[] }[]; ports: { port: number }[]; stats: { stats: { bound: number; created: number } } } | null
    processesOpenPad(): void
    processesPadExpand(owner?: string): void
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
    /** The scroller of the view in front: the mold's list, or the ports' table. */
    const scroller = async (): Promise<string> => `${PAD} ${(await pad()).view === 'ports' ? '.pr-ports-view' : '.rpad-list .rpad-scroller'}`
    const box = async (): Promise<Box | null> => win.evaluate(sel => {
      const b = document.querySelector(sel) as { scrollTop: number; scrollHeight: number; clientHeight: number } | null
      return b ? { top: b.scrollTop, scrollHeight: b.scrollHeight, clientHeight: b.clientHeight } : null
    }, await scroller())
    const scrollTo = async (top: number): Promise<void> => { await win.evaluate(([sel, t]) => { (document.querySelector(sel as string) as { scrollTop: number }).scrollTop = t as number }, [await scroller(), top] as const) }
    const rowOf = async (name: string): Promise<{ name: string; title: string } | undefined> => (await pad()).groups.flatMap(g => g.rows).find(r => r.name === name)
    /** "Portas" is a toggle of the pad's header. */
    const view = async (v: 'procs' | 'ports'): Promise<void> => {
      if ((await pad()).view === v) return
      await win.locator('#pads section[data-pad="processes.list"] .pad-head .ab-act[data-id="processes.ports"]').click()
      await until(`the ${v} view`, async () => (await pad()).view === v)
    }
    /** Scrolls the current view down, lets the change come, and checks the position did not move. */
    const holdsAcross = async (label: string, fire: () => Promise<void>, wait: () => Promise<unknown>): Promise<number> => {
      const b = (await box())!
      assert.ok(b.scrollHeight > b.clientHeight + 200, `${label}: the list must scroll (scrollHeight ${b.scrollHeight}, clientHeight ${b.clientHeight})`)
      await scrollTo(Math.floor((b.scrollHeight - b.clientHeight) / 2))
      await sleep(300)
      const at = (await box())!.top
      assert.ok(at > 100, `${label}: scrolled down (${at})`)
      await fire()
      await wait()
      await sleep(300)
      assert.equal((await box())!.top, at, `${label}: the list jumped`)
      return at
    }
    /** A row in the middle of the ones drawn (the edges are overscan, out of view). */
    const middleRow = async (but = ''): Promise<string> => {
      const names = (await pad()).groups.flatMap(g => g.rows).map(r => r.name).filter(n => n !== but)
      return names[Math.floor(names.length / 2)]!
    }
    /** The keyboard on a row's "Ver saída", as the keyboard gets there (no scroll of its own): the row first (its actions show
     *  while it holds the focus, modelo das pranchetas), then Tab to the button. */
    const focusOutput = (name: string): Promise<void> => win.evaluate(n => {
      type F = { focus(o: object): void; closest(s: string): F | null; querySelector(s: string): F | null }
      const box = document.querySelector(`#pads div[data-pad="processes.list"] .pr-r[data-proc="${n}"]`) as unknown as F
      box.closest('.rpad-row')!.focus({ preventScroll: true })
      box.querySelector('button[data-action="output"]')!.focus({ preventScroll: true })
    }, name)
    const focused = (): Promise<string> => win.evaluate(() => {
      const a = document.activeElement
      return `${a?.closest?.('.pr-r')?.dataset.proc ?? ''}/${a?.dataset?.action ?? ''}`
    })

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list .rpad-empty:not([hidden])`)
    for (let i = 0; i < COUNT; i++) {
      const port = await freePort()
      await ok(['proc', 'start', `svc-${String(i).padStart(2, '0')}`, '--port', String(port), '--', 'node', fixture, String(port)])
    }
    const procs = JSON.parse(await ok(['proc', 'ls', '--json'])) as ProcState[]
    for (const p of procs) if (p.pid) seen.add(p.pid)
    await win.evaluate(() => window.__tether.processesPadExpand())
    await until('the rows are up', async () => (await pad()).groups.flatMap(g => g.rows).length > 0 && (await box())!.scrollHeight > COUNT * 40)

    // ---- Processos: a process event (a use by another agent) on a row in view, and the pad shown again ----
    let changed = ''
    const procsAt = await holdsAcross('Processos, process event', async () => {
      changed = await middleRow()
      await focusOutput(changed)
      await ok(['proc', 'note', changed, '--purpose', 'e2e do scroll', '--as', 'kai'])
    }, async () => {
      await until('the note shows on the row', async () => (await rowOf(changed))?.title === 'e2e do scroll')
      assert.equal(await focused(), `${changed}/output`, 'the keyboard stayed on the row that changed')
    })
    await win.evaluate(() => window.__tether.togglePad('processes.list'))
    await until('pad hidden', async () => !(await pad()).visible)
    await win.evaluate(() => window.__tether.processesOpenPad())
    await until('pad shown again', async () => (await pad()).visible)
    await sleep(400)
    assert.equal((await box())!.top, procsAt, 'Processos: the list jumped when the pad was shown again')
    assert.ok((await pad()).groups.flatMap(g => g.rows).length > 0, 'shown again, the rows in view are drawn')

    // ---- the keyboard stays on its control while another row changes ----
    const other = await middleRow(changed)
    await focusOutput(other)
    assert.equal(await focused(), `${other}/output`)
    const topBefore = (await box())!.top
    await ok(['proc', 'note', changed, '--purpose', 'e2e do scroll, de novo', '--as', 'kai'])
    await until('the second note on the row', async () => (await rowOf(changed))?.title === 'e2e do scroll, de novo')
    assert.equal(await focused(), `${other}/output`, 'the focus was lost on a change')
    assert.equal((await box())!.top, topBefore, 'the focused control scrolled the list')

    // ---- Portas: its own position, kept across the same changes ----
    await view('ports')
    await until('ports listed', async () => (await pad()).ports.length >= COUNT)
    assert.equal((await box())!.top, 0, 'the ports view starts at the top, not at the other view\'s position')
    const portsAt = await holdsAcross('Portas, process event',
      () => ok(['proc', 'use', 'svc-01', '10m', 'e2e do scroll', '--as', 'kai']).then(() => undefined),
      () => sleep(1500))
    await win.evaluate(() => window.__tether.togglePad('processes.list'))
    await until('pad hidden (ports)', async () => !(await pad()).visible)
    await win.evaluate(() => window.__tether.processesOpenPad())
    await until('pad shown again (ports)', async () => (await pad()).visible)
    await sleep(400)
    assert.equal((await box())!.top, portsAt, 'Portas: the list jumped when the pad was shown again')

    // ---- each view keeps its own position across a switch ----
    await view('procs')
    await sleep(400)
    assert.equal((await box())!.top, topBefore, 'Processos did not return to where it was')
    await view('ports')
    await sleep(400)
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
