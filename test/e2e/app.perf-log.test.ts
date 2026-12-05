// E2E of the app's perf ruler on the real Electron: with TETHER_APP_PERF_EVERY_MS=1000 the app writes <home>/perf/app.jsonl, and
// from the second line on the Browser process and the app window's renderer carry a finite cpuPct (Electron fills
// cumulativeCPUUsage on this platform), with totalCpuPct and the memory fields as before. Hidden window, private home/pipe.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'

declare const window: { __tether: { connection(): { connected: boolean; pid?: number } | undefined } }

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const daemonMain = join(root, 'src', 'daemon', 'main.ts')
const pipe = `\\\\.\\pipe\\tether-perf-log-${process.pid}`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

type Proc = { type: string; pid: number; privateMB: number; workingSetMB: number; cpuPct?: number; view?: string }
type Line = { t: number; procs: Proc[]; totalPrivateMB: number; totalCpuPct?: number }

async function launch(home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  env.TETHER_E2E_HIDDEN = '1'
  env.TETHER_APP_PERF_EVERY_MS = '1000'
  delete env.TETHER_CLAUDE_ARGS
  const app = await _electron.launch({ executablePath: electronPath, args: [mainPath], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  await page.waitForSelector('#conn.on', { timeout: 30_000 })
  return { app, page }
}

function readLines(file: string): Line[] {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as Line] } catch { return [] } })
}

test('the perf ruler logs cpuPct for the Browser process and the app window', { timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-log-'))
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ extensions: { disabled: ['browser'] } }))
  const daemons: Owned[] = []
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;({ app, page } = await launch(home))
    daemons.push(await claim((await page.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))

    const file = join(home, 'perf', 'app.jsonl')
    const t0 = Date.now()
    while (readLines(file).length < 3 && Date.now() - t0 < 60_000) await sleep(500)
    const lines = readLines(file)
    assert.ok(lines.length >= 3, `expected at least 3 lines, got ${lines.length}`)
    const last = lines[lines.length - 1]!
    console.log(`perf line: totalCpuPct=${last.totalCpuPct} ` + last.procs.map(p => `${p.type}#${p.pid}${p.view ? `(${p.view})` : ''}=${p.cpuPct}%`).join(' '))
    console.log(JSON.stringify(last))

    const finiteNonNeg = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n >= 0
    const browser = last.procs.find(p => p.type === 'Browser')
    const win = last.procs.find(p => p.view === 'window')
    assert.ok(browser, 'a Browser proc')
    assert.ok(win, 'a proc with view "window"')
    assert.ok(finiteNonNeg(browser.cpuPct), `Browser cpuPct: ${browser.cpuPct}`)
    assert.ok(finiteNonNeg(win.cpuPct), `window cpuPct: ${win.cpuPct}`)
    assert.ok(finiteNonNeg(last.totalCpuPct), `totalCpuPct: ${last.totalCpuPct}`)
    assert.equal(typeof last.t, 'number')
    assert.ok(Number.isFinite(last.totalPrivateMB))
    for (const p of last.procs) {
      assert.equal(typeof p.type, 'string')
      assert.ok(Number.isInteger(p.pid))
      assert.ok(Number.isFinite(p.privateMB) && Number.isFinite(p.workingSetMB))
    }
  } finally {
    if (app) await killElectron(app, root).catch(() => {})
    for (const d of daemons) await killOwned(d, { tree: true })
    for (let i = 0; i < 20 && daemons.some(d => pidAlive(d.pid)); i++) await sleep(500)
    for (let i = 0; i < 5; i++) { try { rmSync(home, { recursive: true, force: true }); break } catch { await sleep(300) } }
  }
})
