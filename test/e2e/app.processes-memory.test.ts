// The "Processos" board under memory pressure (P6), against the real app (TETHER_TEST_EXTENSIONS=1, hidden window, private
// home and pipe), a REAL tetherd and tether-procd: the header says how much memory the machine has free; every running
// process shows on its row what it uses, and a stopped one (in the closed view) what it used when it last ran, in its detail's
// ficha ("(última leitura)"); "Memória" in the pad's one filter icon (the mold's sort) puts the heaviest first; "Pode liberar
// memória" (the process' card, in its pane: the row keeps one line, modelo das pranchetas) shows ONLY on a running service
// (declares a port) with no wait request, and a task without a port or a process someone asked to wait for never gets it
// (lifting the wait brings it).
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test --test-concurrency=1 test/e2e/app.processes-memory.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Row = { name: string; status: string; memory: string; suggest: string }
type PadSnap = { visible: boolean; view: string; mode: string; detail: string | null; ficha: string; footer: string; sort: string; sysmem: string; sysmemFreeMB: number; groups: { id: string; rows: Row[] }[] }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): PadSnap | null
    processesOpenPad(): void
    processesPadExpand(owner?: string): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
    processesMenuRun(name: string, action: string): void
    processesOutput(name: string): { card: string } | null
    closePanel(id: string): void
  }
}

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
/** The pad's bar lives in its section, around the body. */
const HEAD = '#pads section[data-pad="processes.list"] .pad-head'
const pipe = `\\\\.\\pipe\\tether-procs-mem-${process.pid}`

/** Stays up and light. */
const LIGHT = `console.log('pronto ' + process.pid); setInterval(() => {}, 1 << 30)`
/** Stays up holding ~300 MB it has touched (the working set sees it). */
const HEAVY = `const b = Buffer.alloc(300 * 1024 * 1024, 1); console.log('pronto ' + b.length); setInterval(() => {}, 1 << 30)`

const freePort = (): Promise<number> => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)) }) })
/** "310 MB" / "usou 1,5 GB" as MB. */
const mb = (text: string): number => {
  const m = /(\d+(?:,\d+)?)\s*(MB|GB)/.exec(text)
  return m ? Number(m[1]!.replace(',', '.')) * (m[2] === 'GB' ? 1024 : 1) : NaN
}

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 45_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(200)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

test('processes board: free memory in the header, memory per process (and the last one of a stopped), sort by memory, "Pode liberar memória" only where it is safe', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-mem-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-mem-work-'))
  writeFileSync(join(work, 'light.mjs'), LIGHT)
  writeFileSync(join(work, 'heavy.mjs'), HEAVY)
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
    const rows = async (): Promise<Row[]> => { await win.evaluate(() => window.__tether.processesPadExpand()); return (await pad()).groups.flatMap(g => g.rows) }
    const rowOf = async (name: string): Promise<Row | undefined> => (await rows()).find(r => r.name === name)
    /** The running rows in the order the pad shows them (a group keeps its running ones first). */
    const order = async (): Promise<string[]> => (await rows()).filter(r => r.status === 'running').map(r => r.name)
    /** "Pode liberar memória" on the process' card, in its pane ("Abrir em guia": the row keeps one line, the pad's detail the
     *  ficha): opened, read, closed. */
    const suggestOf = async (name: string): Promise<string> => {
      await win.evaluate(n => window.__tether.processesMenuRun(n, 'pane'), name)
      const card = await until(`${name}'s pane`, async () => (await win.evaluate(n => window.__tether.processesOutput(n), name))?.card)
      await win.evaluate(n => window.__tether.closePanel(`process:${n}`), name)
      await until(`${name}'s pane closed`, async () => (await win.evaluate(n => window.__tether.processesOutput(n), name)) === null)
      return card.includes('Pode liberar memória') ? 'Pode liberar memória' : ''
    }
    /** The sort lives behind the header's "Buscar e filtrar…" (a pin, or a row of its "⋯"): a click there, a click on the choice. */
    const sortBy = async (label: 'Nome' | 'Memória', id: string): Promise<void> => {
      const pin = win.locator(`${HEAD} [data-id="processes.pad-filter"]`)
      if (await pin.count()) await pin.click()
      else {
        await win.locator(`${HEAD} .pad-more`).click()
        await win.locator('#ctx-menu li[role^=menuitem]', { hasText: 'Buscar e filtrar…' }).click()
      }
      await win.locator(`${PAD} .rpad-pop .rpad-opt`, { hasText: label }).click()
      await win.keyboard.press('Escape')
      await until(`sorted by ${label}`, async () => (await pad()).sort === id)
    }

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list .rpad-empty:not([hidden])`)

    // ---- the header: the machine's free memory, read from tetherd ----
    const head = await until('free memory in the header', async () => { const p = await pad(); return /^memória livre .+ de .+/.test(p.sysmem) ? p : undefined })
    assert.ok(head.sysmemFreeMB > 0, `free ${head.sysmemFreeMB}`)

    // ---- processes: three services (a port), one task (no port), one service somebody asked to wait for ----
    const [pa, pb, ph, pw] = [await freePort(), await freePort(), await freePort(), await freePort()]
    await ok(['proc', 'start', 'svc-a', '--port', String(pa), '--', 'node', join(work, 'light.mjs')])
    await ok(['proc', 'start', 'svc-b', '--port', String(pb), '--', 'node', join(work, 'light.mjs')])
    await ok(['proc', 'start', 'zz-heavy', '--port', String(ph), '--', 'node', join(work, 'heavy.mjs')])
    await ok(['proc', 'start', 'job', '--', 'node', join(work, 'light.mjs')])
    await ok(['proc', 'start', 'held', '--port', String(pw), '--', 'node', join(work, 'light.mjs')])
    await ok(['proc', 'wait', 'held', '--as', 'kai', '--reason', 'e2e do checkout'])
    for (const p of JSON.parse(await ok(['proc', 'ls', '--json'])) as { pid?: number }[]) if (p.pid) seen.add(p.pid)
    const NAMES = ['svc-a', 'svc-b', 'zz-heavy', 'job', 'held']
    await until('every running process measured', async () => { const rows = await Promise.all(NAMES.map(rowOf)); return rows.every(r => r && r.status === 'running' && /\d+ (MB|GB)/.test(r.memory)) })

    // ---- the suggestion: a running, reversible service nobody asked to wait for; nothing else ----
    for (const n of ['svc-a', 'svc-b', 'zz-heavy']) assert.equal(await suggestOf(n), 'Pode liberar memória', n)
    assert.equal(await suggestOf('job'), '', 'a task without a port is not reversible')
    assert.equal(await suggestOf('held'), '', 'somebody asked to wait')
    await ok(['proc', 'unwait', 'held', '--as', 'kai'])
    await until('the wait lifted brings the suggestion', async () => (await suggestOf('held')) === 'Pode liberar memória')

    // ---- sort: by name first, then by memory (the heavy one rises) ----
    assert.equal((await pad()).sort, 'name')
    assert.deepEqual(await order(), ['held', 'job', 'svc-a', 'svc-b', 'zz-heavy'])
    await sortBy('Memória', 'size')
    const byMemory = await until('the heavy one rises', async () => { const o = await order(); return o[0] === 'zz-heavy' ? o : undefined })
    assert.equal(byMemory[0], 'zz-heavy', `heaviest first: ${byMemory.join(',')}`)
    const used = await Promise.all(byMemory.map(async n => mb((await rowOf(n))!.memory)))
    assert.ok(used.every((m, i) => i === 0 || m <= used[i - 1]!), `descending: ${used.join(',')}`)
    assert.ok(used[0]! >= 250, `the heavy one shows its ~300 MB (${used[0]})`)
    const heavyMB = used[0]!

    // ---- a stopped process leaves the list for the closed ones; its detail says what it used, and no suggestion ----
    await ok(['proc', 'stop', 'zz-heavy'])
    await until('heavy stopped: off the list, behind the footer', async () => !(await rowOf('zz-heavy')) && (await pad()).footer.startsWith('Fechados 1 '))
    await win.locator(`${PAD} .rpad-foot-label`).click()
    const closedRow = win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:zz-heavy"]`)
    await closedRow.waitFor()
    await closedRow.hover()
    await closedRow.locator('[data-act="output"]').click()
    const used0 = await until('the last memory in the ficha', async () => { const p = await pad(); return p.mode === 'detail' && p.detail === 'zz-heavy' ? /Memória (\S+ (?:MB|GB)) \(última leitura\)/.exec(p.ficha)?.[1] : undefined })
    assert.ok(Math.abs(mb(used0) - heavyMB) <= 5, `${used0} vs ${heavyMB}`)
    await win.keyboard.press('Escape')
    await until('back in the closed view', async () => (await pad()).mode === 'closed')
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')
    assert.equal(await suggestOf('zz-heavy'), '', 'no suggestion on a stopped one')

    // ---- and back to the name ----
    await sortBy('Nome', 'name')
    assert.deepEqual(await order(), ['held', 'job', 'svc-a', 'svc-b'])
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
