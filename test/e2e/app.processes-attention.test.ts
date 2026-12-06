// The "Processos" board keeps a process with an UNSEEN notice on the list (in its owner's group, a badge on the pad, never a
// pile of its own), shows when it ended as a relative date once it is not today, and says who stopped a process and why. Against the real app (TETHER_TEST_EXTENSIONS=1, hidden window, private
// home and pipe), a REAL tetherd and a REAL tether-procd:
//   - a process that ends by itself while the pad is hidden: the board opens with it still on the list, in its owner's group
//     (there is no "Pedem atenção" group; showing the pad clears nothing), and stays there; "Ver saída" (the detail inside the pad) is the look that moves
//     it to the closed ones (the footer's "Fechados") and clears the badge;
//   - the renderer's clock moved 3 days ahead: the end time reads "há 3 dias" instead of a clock time;
//   - a process stopped with a reason shows "parado por <quem>" and "motivo: <por quê>" on its row in the closed view.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.processes-attention.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Row = { name: string; status: string; when: string; people: string }
type PadSnap = { visible: boolean; view: string; mode: string; footer: string; badge: { count: number } | null; groups: { id: string; rows: Row[] }[] }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): PadSnap | null
    processesOpenPad(): void
    processesPadExpand(owner?: string): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
    togglePad(id: string): void
  }
  Date: { now: () => number }
}

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
const pipe = `\\\\.\\pipe\\tether-procs-attention-${process.pid}`
const DAY = 86_400_000

/** Stays up until stopped. */
const STAY = `console.log('pronto ' + process.pid); setInterval(() => {}, 1 << 30)`
/** Ends by itself, with a code, after a moment (the pad is hidden by then). */
const QUICK = `console.log('some'); setTimeout(() => process.exit(3), 2500)`

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('processes pad: attention is an unseen notice, old ends show a relative date, a stop shows who and why', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-attention-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-attention-work-'))
  writeFileSync(join(work, 'stay.mjs'), STAY)
  writeFileSync(join(work, 'quick.mjs'), QUICK)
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
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 820))
    const pad = async (): Promise<PadSnap> => (await win.evaluate(() => window.__tether.processesPad()))!
    /** The groups are folded by default: every group open (as a click on each header), then the rows in view. */
    const rowOf = async (name: string): Promise<Row | undefined> => {
      await win.evaluate(() => window.__tether.processesPadExpand())
      return (await pad()).groups.flatMap(g => g.rows).find(r => r.name === name)
    }
    const groupOf = async (name: string): Promise<string | undefined> => { await rowOf(name); return (await pad()).groups.find(g => g.rows.some(r => r.name === name))?.id }
    const statusOf = async (name: string): Promise<string | undefined> => (await rowOf(name))?.status
    const reshow = async (): Promise<void> => {
      await win.evaluate(() => window.__tether.togglePad('processes.list'))
      await until('pad hidden', async () => !(await pad()).visible)
      await win.evaluate(() => window.__tether.processesOpenPad())
      await until('pad shown', async () => (await pad()).visible)
    }

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list .rpad-empty:not([hidden])`)
    // the pad hidden while the process ends by itself: nobody looked
    await ok(['proc', 'start', 'quick', '--', 'node', join(work, 'quick.mjs')])
    await ok(['proc', 'start', 'stay', '--', 'node', join(work, 'stay.mjs')])
    await until('quick is running', async () => (await statusOf('quick')) === 'running')
    await win.evaluate(() => window.__tether.togglePad('processes.list'))
    await until('pad hidden', async () => !(await pad()).visible)
    await until('quick ended by itself', async () => { const p = JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string; status: string; pid?: number }[]; return p.find(x => x.name === 'quick')?.status === 'exited' })
    for (const p of JSON.parse(await ok(['proc', 'ls', '--json'])) as { pid?: number }[]) if (p.pid) seen.add(p.pid)

    // ---- the board opens with the unseen notice still on the list, in its owner's group, and keeps it ----
    await win.evaluate(() => window.__tether.processesOpenPad())
    await until('pad shown', async () => (await pad()).visible)
    const owner = await until('quick still on the list', async () => groupOf('quick'))
    assert.equal(owner, await groupOf('stay'), "in its owner's group, with the other process of the same owner")
    assert.ok(!(await pad()).groups.some(g => g.id === 'attention'), 'no "Pedem atenção" group')
    await sleep(1500)
    assert.equal(await groupOf('quick'), owner, 'showing the pad must not clear the notice')
    assert.equal((await pad()).badge?.count, 1)
    assert.match((await rowOf('quick'))!.when, /^encerrou sozinho \d\d:\d\d \(3\)$/)

    // ---- not today: a relative date (the renderer's clock 3 days ahead) ----
    await win.evaluate(d => { const real = window.Date.now; window.Date.now = () => real.call(window.Date) + d }, 3 * DAY)
    await reshow()
    assert.equal((await rowOf('quick'))!.when, 'encerrou sozinho há 3 dias (3)')
    assert.equal(await groupOf('quick'), owner)

    // ---- "Ver saída" is the look: the row moves to the closed ones, the badge clears ----
    // The row's actions show on hover, in the same row (modelo das pranchetas).
    await win.locator(`${PAD} .pr-r[data-proc="quick"]`).hover()
    await win.locator(`${PAD} .pr-r[data-proc="quick"] button[data-action="output"]`).click()
    await until('the detail of quick', async () => (await pad()).mode === 'detail')
    await until('badge cleared', async () => (await pad()).badge === null)
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')
    await until('moved to the closed ones', async () => (await groupOf('quick')) === undefined && (await pad()).footer.startsWith('Fechados 1 '))
    assert.ok(!(await pad()).groups.some(g => g.id === 'attention'), 'nothing unseen: no "Pedem atenção"')

    // ---- who stopped it and why: the closed view's rows ----
    await ok(['proc', 'stop', 'stay', '--reason', 'liberar a porta para o teste', '--as', 'kai'])
    await until('stay stopped', async () => (JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string; status: string }[]).find(x => x.name === 'stay')?.status === 'stopped')
    await until('two closed', async () => (await pad()).footer.startsWith('Fechados 2 '))
    await win.locator(`${PAD} .rpad-foot-label`).click()
    const closedSub = (name: string): Promise<string | null> => win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:${name}"] .rpad-sub`).textContent()
    const stay = await until('who and why on the row', async () => { const t = await closedSub('stay'); return t?.includes('motivo:') ? t : undefined })
    assert.match(stay, /parado por .*kai/)
    assert.match(stay, /motivo: liberar a porta para o teste/)
    const quick = (await closedSub('quick')) ?? ''
    assert.ok(quick.includes('caiu e o agente não religou'), `how it ended (${quick})`)
    assert.doesNotMatch(quick, /parado por/, 'a process that ended by itself has no one who stopped it')
    await win.locator(`${PAD} .rpad-closed`).focus()
    await win.keyboard.press('Escape')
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
