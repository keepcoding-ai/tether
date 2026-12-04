// The "Processos" board puts a process down for more than 7 days into "Antigos": last, collapsed by default (the header
// expands it), with "Esquecer todos" in its header (a confirmation there, then the per-process forget once for each).
// Against the real app (TETHER_TEST_EXTENSIONS=1, hidden window, private home and pipe), a REAL tetherd and tether-procd;
// the renderer's clock is moved ahead to age the stopped processes.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.processes-old.test.ts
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

type Row = { name: string; status: string }
type PadSnap = { visible: boolean; view: string; groups: { id: string; collapsed: boolean; count: number; rows: Row[] }[] }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): PadSnap | null
    processesOpenPad(): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
    togglePad(id: string): void
  }
  Date: { now: () => number }
}

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
const pipe = `\\\\.\\pipe\\tether-procs-old-${process.pid}`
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

test('processes pad: down for more than 7 days goes to a collapsed "Antigos" group, and "Esquecer todos" empties it', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-old-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-old-work-'))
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
    const rowOf = async (name: string): Promise<Row | undefined> => (await pad()).groups.flatMap(g => g.rows).find(r => r.name === name)
    const groupOf = async (name: string): Promise<string | undefined> => (await pad()).groups.find(g => g.rows.some(r => r.name === name))?.id
    const reshow = async (): Promise<void> => {
      await win.evaluate(() => window.__tether.togglePad('processes.list'))
      await until('pad hidden', async () => !(await pad()).visible)
      await win.evaluate(() => window.__tether.processesOpenPad())
      await until('pad shown', async () => (await pad()).visible)
    }

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .pr-empty`)
    for (const n of ['old-a', 'old-b', 'live']) await ok(['proc', 'start', n, '--', 'node', join(work, 'stay.mjs')])
    await until('all running', async () => (await pad()).groups.find(g => g.id === 'running')?.rows.length === 3)
    for (const p of JSON.parse(await ok(['proc', 'ls', '--json'])) as { pid?: number }[]) if (p.pid) seen.add(p.pid)
    for (const n of ['old-a', 'old-b']) await ok(['proc', 'stop', n])
    await until('two stopped', async () => (await groupOf('old-a')) === 'stopped' && (await groupOf('old-b')) === 'stopped')

    // ---- 6 days down: still "Parados" ----
    await win.evaluate(d => { const real = window.Date.now; window.Date.now = () => real.call(window.Date) + d }, 6 * DAY)
    await reshow()
    assert.equal(await groupOf('old-a'), 'stopped')

    // ---- 8 days down: "Antigos", last, collapsed (header only) ----
    await win.evaluate(d => { const real = window.Date.now; window.Date.now = () => real.call(window.Date) + d }, 2 * DAY)
    await reshow()
    const groups = (await pad()).groups
    assert.deepEqual(groups.map(g => g.id), ['running', 'old'])
    assert.deepEqual([groups[1]!.collapsed, groups[1]!.count, groups[1]!.rows.length], [true, 2, 0])

    // ---- expand by the header ----
    await win.locator(`${PAD} .pr-group[data-group="old"] .pr-group-head`).click()
    await until('expanded', async () => { const g = (await pad()).groups.find(x => x.id === 'old'); return g && !g.collapsed && g.rows.length === 2 })

    // ---- batch forget: confirm first, nothing is forgotten until then ----
    await win.locator(`${PAD} .pr-group[data-group="old"] button[data-keep="forget-old"]`).click()
    await win.waitForSelector(`${PAD} .pr-group[data-group="old"] [data-role="confirm"]`)
    assert.equal(JSON.parse(await ok(['proc', 'ls', '--json'])).length, 3)
    await win.locator(`${PAD} .pr-group[data-group="old"] button[data-keep="forget-old-yes"]`).click()
    await until('Antigos gone', async () => !(await pad()).groups.some(g => g.id === 'old'))
    const left = JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string }[]
    assert.deepEqual(left.map(p => p.name), ['live'])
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
