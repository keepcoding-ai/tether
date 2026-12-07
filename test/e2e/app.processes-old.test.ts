// The "Processos" pad and stopped processes (the lifecycle of agent resources, app/shared/resource-life.ts): a stopped process
// leaves the board for the closed ones; the footer counts them and says when they go ("somem em 30 dias": tetherd purges a
// stopped process after the retention, `resources.retentionDays`, 30 by default). The closed view lists them; a row's ✕
// takes one out (tetherd forgets it) and "Limpar" takes out the rest; the running one stays on the board. Against the real app (TETHER_TEST_EXTENSIONS=1, hidden window, private home and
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
type PadSnap = { visible: boolean; view: string; mode: string; footer: string; groups: { id: string; collapsed: boolean; count: number; rows: Row[] }[] }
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

test('processes pad: down for more than 7 days says when it expires, "Limpar fechados" clears the stopped ones', { timeout: 300_000 }, async () => {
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
    await until('two stopped, behind the footer', async () => !(await rowOf('old-a')) && !(await rowOf('old-b')) && (await pad()).footer === 'Fechados 2 · somem em 30 dias')
    assert.equal((await rowOf('live'))?.status, 'running', 'the running one stays on the board')
    const names = (): Promise<string[]> => ok(['proc', 'ls', '--json']).then(t => (JSON.parse(t) as { name: string }[]).map(p => p.name).sort())

    // ---- the closed view: the two, with what they were and who stopped them ----
    await win.locator(`${PAD} .rpad-foot-label`).click()
    await until('the closed view', async () => (await pad()).mode === 'closed')
    const row = (n: string) => win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:${n}"]`)
    await row('old-a').waitFor()
    assert.match((await row('old-a').locator('.rpad-sub').textContent()) ?? '', /parado/)
    // aged 8 days, the footer still says when they go
    await ahead(8 * DAY)
    await reshow()

    // ---- ✕ takes one out; "Limpar" the rest ----
    if ((await pad()).mode !== 'closed') await win.locator(`${PAD} .rpad-foot-label`).click()
    await row('old-a').hover()
    await row('old-a').locator('.rpad-remove').click()
    await until('old-a forgotten', async () => !(await names()).includes('old-a'))
    await until('one closed', async () => (await row('old-a').count()) === 0 && (await row('old-b').count()) === 1)
    // "Limpar fechados" asks once (the mold's confirm), then every closed one goes for good.
    await win.locator(`${PAD} .rpad-closed .rpad-clear`).click()
    await win.locator(`${PAD} .rpad-confirm .rpad-confirm-act`).click()
    await until('only the running one', async () => (await names()).join() === 'live')
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')
    await until('no footer', async () => (await pad()).footer === '')
    assert.ok(await rowOf('live'))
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
