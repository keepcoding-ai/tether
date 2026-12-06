// The "Processos" pad and processes stopped long ago (the lifecycle of agent resources, app/shared/resource-life.ts): a process
// down for more than 7 days stays on the board, in its agent's group after the running ones, and its row says when it expires
// ("expira em 22 dias": tetherd purges a stopped process after the retention, `resources.retentionDays`, 30 by default);
// "Liberar" on the group's header sends that agent's stopped processes to the Lixeira (the running one stays), and the
// Lixeira lists them to restore or empty. Against the real app (TETHER_TEST_EXTENSIONS=1, hidden window, private home and
// pipe), a REAL tetherd and tether-procd; the renderer's clock is moved ahead to age the stopped processes.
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

type Row = { name: string; status: string; when: string }
type PadSnap = { visible: boolean; view: string; mode: string; trash: string; summary: string; groups: { id: string; collapsed: boolean; count: number; rows: Row[] }[] }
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

test('processes pad: down for more than 7 days says when it expires, "Liberar" sends the stopped ones to the Lixeira', { timeout: 300_000 }, async () => {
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
    const rowOf = async (name: string): Promise<Row | undefined> => {
      await win.evaluate(() => window.__tether.processesPadExpand())
      return (await pad()).groups.flatMap(g => g.rows).find(r => r.name === name)
    }
    const groupOf = async (name: string): Promise<string | undefined> => { await rowOf(name); return (await pad()).groups.find(g => g.rows.some(r => r.name === name))?.id }
    const reshow = async (): Promise<void> => {
      await win.evaluate(() => window.__tether.togglePad('processes.list'))
      await until('pad hidden', async () => !(await pad()).visible)
      await win.evaluate(() => window.__tether.processesOpenPad())
      await until('pad shown', async () => (await pad()).visible)
    }
    const ahead = (ms: number): Promise<void> => win.evaluate(d => { const real = window.Date.now; window.Date.now = () => real.call(window.Date) + d }, ms)

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list .rpad-empty:not([hidden])`)
    for (const n of ['old-a', 'old-b', 'live']) await ok(['proc', 'start', n, '--', 'node', join(work, 'stay.mjs')])
    await until('all running', async () => { for (const n of ['old-a', 'old-b', 'live']) if ((await rowOf(n))?.status !== 'running') return false; return true })
    for (const p of JSON.parse(await ok(['proc', 'ls', '--json'])) as { pid?: number }[]) if (p.pid) seen.add(p.pid)
    for (const n of ['old-a', 'old-b']) await ok(['proc', 'stop', n])
    await until('two stopped', async () => (await rowOf('old-a'))?.status === 'stopped' && (await rowOf('old-b'))?.status === 'stopped')
    const owner = (await groupOf('live'))!
    assert.equal(await groupOf('old-a'), owner, 'one agent, one group')

    // ---- 6 days down: no expiry yet ----
    await ahead(6 * DAY)
    await reshow()
    assert.doesNotMatch((await rowOf('old-a'))!.when, /expira/)

    // ---- 8 days down: still on the board, after the running one, saying when it expires ----
    await ahead(2 * DAY)
    await reshow()
    await until('the expiry on the row', async () => /^parado .* · expira em 22 dias$/.test((await rowOf('old-a'))?.when ?? ''))
    assert.doesNotMatch((await rowOf('live'))!.when, /expira/, 'a running process never expires')
    const order = (await pad()).groups.find(g => g.id === owner)!.rows.map(r => r.name)
    assert.deepEqual(order, ['live', 'old-a', 'old-b'], 'the running one first, then the stopped ones')

    // ---- "Liberar": the stopped ones go to the Lixeira; the running one stays ----
    const release = win.locator(`${PAD} .rpad-row.rpad-group[data-key="g:${owner}"] .rpad-release`)
    await win.mouse.move(0, 0)
    assert.ok(await release.isVisible(), '"Liberar" is in view without a hover')
    await release.click()
    await until('the stopped ones left the board', async () => !(await rowOf('old-a')) && !(await rowOf('old-b')))
    assert.ok(await rowOf('live'), 'the running one stays')
    assert.deepEqual((JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string }[]).map(p => p.name), ['live'])
    await until('the Lixeira counts them', async () => (await pad()).trash === 'Lixeira · 2')

    // ---- the Lixeira lists them; Restaurar brings one back, Esvaziar agora ends the other ----
    await win.locator(`${PAD} .rpad-trash-btn`).click()
    await win.locator(`${PAD} .rpad-trash .rpad-row`, { hasText: 'old-a' }).locator('.rpad-restore').click()
    await until('old-a restored', async () => (JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string }[]).some(p => p.name === 'old-a'))
    await win.locator(`${PAD} .rpad-empty-now`).click()
    await win.locator(`${PAD} .rpad-confirm .rpad-danger`).click()
    await until('the Lixeira is empty', async () => (await pad()).trash === 'Lixeira')
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')
    await until('old-a back on the board', async () => (await rowOf('old-a'))?.status === 'stopped')
    assert.equal(await rowOf('old-b'), undefined)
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
