// Processos on the model of the management pads (M5), against the real app (TETHER_TEST_EXTENSIONS=1, hidden window, private
// home and pipe), a REAL tetherd and a REAL tether-procd, test fixtures only:
//   - the list groups by owner (one group per agent, the CLI's runs under the shell user) with its summary ("1 rodando · N MB");
//     a row says its ports and lease ("até 21:04");
//   - two processes declare the same port: the later one's start is refused (port-busy) and tetherd finds the conflict; with no
//     agent behind them it is a request at once: the strip says "porta em conflito", the row of the later one wears "porta";
//   - the queue's "Resolver" opens the problem: state "esperando você", both sides, the options with one recommended ("Parar
//     hold e religar late"), the timeline; Aplicar stops the holder and starts the later one: the problem is "resolvido" and
//     the strip goes;
//   - a process' detail shows the ficha (Dono, Prazo, Portas, Quem precisa).
// TETHER_PAD_SHOTS=<dir> saves list.png, problem.png, resolved.png and detail.png there.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.processes-pad-m5.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Row = { name: string; status: string; detail: string; memory: string; problem: string; dot: string }
type Problem = { id: string; state: string; stateText: string; title: string; sides: string[]; options: { id: string; label: string; recommended: boolean; checked: boolean }[]; timeline: string[] }
type PadSnap = {
  visible: boolean; mode: string; detail: string | null; strip: string; crumb: string | null; ficha: string; footer: string; badge: { count: number } | null
  groups: { id: string; owner: string; title: string; summary: string; rows: Row[] }[]; problem: Problem | null
}
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(): PadSnap | null
    processesPadExpand(owner?: string): void
    runCommand(id: string): Promise<'ran' | 'unknown' | 'unavailable'>
  }
}

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
const pipe = `\\\\.\\pipe\\tether-procs-m5-${process.pid}`

/** Listens on the port it is given until stopped; a port already taken ends it with an error (EADDRINUSE: code 1). */
const LISTEN = `const s = require('node:net').createServer(); s.on('error', e => { console.error(e.code); process.exit(1) }); s.listen(Number(process.argv[2]), () => console.log('ouvindo ' + process.argv[2])); setInterval(() => {}, 1 << 30)`
const STAY = `console.log('pronto ' + process.pid); setInterval(() => {}, 1 << 30)`

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

const freePort = (): Promise<number> => new Promise((res, rej) => {
  const s = createServer()
  s.on('error', rej)
  s.listen(0, () => { const a = s.address(); s.close(() => res(typeof a === 'object' && a ? a.port : 0)) })
})

test('Processos M5: groups by owner, port conflict as a request, the problem detail, Aplicar resolves it', { timeout: 300_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-procs-m5-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-procs-m5-work-'))
  writeFileSync(join(work, 'listen.cjs'), LISTEN)
  writeFileSync(join(work, 'stay.cjs'), STAY)
  const shotsDir = process.env.TETHER_PAD_SHOTS
  const daemons: Owned[] = []
  const seen = new Set<number>()
  let app: ElectronApplication | undefined
  const port = await freePort()

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const env: NodeJS.ProcessEnv = { ...cleanEnv(), TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_PROCD_PIPE', 'TETHER_CLAUDE_ARGS']) delete env[k]
    return new Promise(res => execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  }
  const ok = async (args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }
  const ls = async (): Promise<{ name: string; status: string; pid?: number }[]> => JSON.parse(await ok(['proc', 'ls', '--json'])) as { name: string; status: string; pid?: number }[]

  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1400, 900))
    const pad = async (): Promise<PadSnap> => (await win.evaluate(() => window.__tether.processesPad()))!
    const rows = async (): Promise<Row[]> => { await win.evaluate(() => window.__tether.processesPadExpand()); return (await pad()).groups.flatMap(g => g.rows) }
    const rowOf = async (name: string): Promise<Row | undefined> => (await rows()).find(r => r.name === name)
    const shot = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await sleep(500)
      const b64 = await app!.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(b64, 'base64'))
    }

    assert.equal(await win.evaluate(() => window.__tether.runCommand('processes.open')), 'ran')
    await win.waitForSelector(`${PAD} .rpad-list`)

    // ---- late registered while the port is free, then down; the holder takes the port; late's start is refused (port-busy) ----
    await ok(['proc', 'start', 'late', '--port', String(port), '--', 'node', join(work, 'listen.cjs'), String(port)])
    await until('late running', async () => (await ls()).find(p => p.name === 'late')?.status === 'running')
    for (const p of await ls()) if (p.pid) seen.add(p.pid)
    await ok(['proc', 'stop', 'late'])
    await ok(['proc', 'start', 'hold', '--port', String(port), '--', 'node', join(work, 'listen.cjs'), String(port)])
    await ok(['proc', 'start', 'kai-web', '--as', 'kai', '--', 'node', join(work, 'stay.cjs')])
    await until('hold listening', async () => (await rowOf('hold'))?.detail.includes(`:${port}`) && (await ls()).find(p => p.name === 'hold')?.status === 'running')
    const refused = await cli(['proc', 'start', 'late'])
    assert.notEqual(refused.code, 0, 'the port is taken: tetherd refuses the start')
    assert.match(refused.stderr + refused.stdout, /ocupada|declarada/)
    for (const p of await ls()) if (p.pid) seen.add(p.pid)

    // ---- the conflict is a request at once (no agent behind these): the strip, the row's badge ----
    const strip = await until('the strip says the conflict', async () => { const s = (await pad()).strip; return s.includes('porta em conflito') ? s : undefined })
    assert.equal(strip, '⚠ 1 pedido · 1 porta em conflito')
    const late = await until('late wears "porta"', async () => { const r = await rowOf('late'); return r?.problem === 'porta' ? r : undefined })
    assert.equal(late.dot, 'warn')

    // ---- the list groups by owner (the CLI's runs are the shell user's, an agent's group per label): each with its summary ----
    // tetherd's first memory sample comes ~5 s after a spawn (MEMORY_INTERVAL_MS): the summary gains its MB then.
    const snap = await until("kai's summary with its memory", async () => { const p = await pad(); return p.groups.find(g => g.title === 'kai')?.summary.includes('MB') ? p : undefined })
    // The "Receitas" group (the contributed recipes, extensions/processes/pad-recipes.ts RECIPES) is no owner's: it is left out.
    const owners = snap.groups.filter(g => g.owner !== '!recipes')
    assert.equal(owners.length, 2)
    const kai = owners.find(g => g.title === 'kai')!
    const shell = owners.find(g => g.title !== 'kai')!
    assert.match(kai.summary, /^1 rodando · \d+ MB( · \d+%)?$/)
    assert.match(shell.summary, /^1 rodando/)
    assert.deepEqual(shell.rows.map(r => r.name).sort(), ['hold', 'late'])
    const hold = (await rowOf('hold'))!
    assert.ok(hold.detail.startsWith(`:${port} · `), hold.detail)
    assert.match(hold.detail, / · até \d\d:\d\d$/)
    assert.equal(hold.dot, 'live')
    await shot('list')

    // ---- a process that ends by itself is closed: not on the list, in Fechados with why and how much; the badge ignores it ----
    await ok(['proc', 'start', 'quick', '--', 'node', '-e', 'setTimeout(() => process.exit(2), 300)'])
    await until('quick is down', async () => (await ls()).find(p => p.name === 'quick')?.status === 'exited')
    await until('quick is closed', async () => (await pad()).footer.startsWith('Fechados 1 '))
    assert.equal(await rowOf('quick'), undefined, 'an ended process is not on the open list')
    assert.equal((await pad()).badge?.count, 1, 'the badge counts the one request (the port), never the end')
    const wide = win.locator(PAD)
    const narrow = async (name: string): Promise<void> => {
      if (!shotsDir) return
      mkdirSync(shotsDir, { recursive: true })
      await wide.evaluate(e => { (e as HTMLElement).style.width = '330px'; (e as HTMLElement).style.maxWidth = '330px' })
      await sleep(600)
      writeFileSync(join(shotsDir, `${name}.png`), await wide.screenshot())
      await wide.evaluate(e => { (e as HTMLElement).style.width = ''; (e as HTMLElement).style.maxWidth = '' })
    }
    await narrow('list-330')
    await win.locator(`${PAD} .pr-gend:not([hidden])`).first().click()
    await until('the closed view', async () => (await pad()).mode === 'closed')
    const quickLine = await until('quick in Fechados', async () => { const t = await win.locator(`${PAD} .rpad-closed .rpad-row[data-key="c:quick"] .rpad-sub`).textContent().catch(() => null); return t || undefined })
    assert.match(quickLine, /caiu \(2\)/)
    await narrow('closed-330')
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')

    // ---- the queue's "Resolver" opens the problem ----
    await win.locator(`${PAD} .rpad-strip`).click()
    await until('the queue', async () => (await pad()).mode === 'requests')
    await win.locator(`${PAD} .rpad-qrow .rpad-qact`).first().click()
    const problem = await until('the problem detail', async () => { const p = await pad(); return p.mode === 'detail' && p.problem ? p.problem : undefined })
    assert.equal((await pad()).detail, 'late')
    assert.equal(problem.title, `A porta ${port} está em conflito`)
    assert.equal(problem.state, 'waiting-you')
    assert.equal(problem.stateText, 'esperando você')
    assert.match(problem.sides[0]!, /^late · /)
    assert.match(problem.sides[1]!, /^hold · /)
    assert.deepEqual(problem.options.map(o => [o.id, o.recommended, o.checked]), [['stop-holder', true, true], ['agents', false, false]])
    assert.equal(problem.options[0]!.label, 'Parar hold e religar late')
    assert.deepEqual(problem.timeline, [`late falhou ao abrir a ${port}`, 'Virou pedido para você'])
    assert.equal((await pad()).crumb, 'late · porta em conflito')
    await shot('problem')

    // ---- Aplicar the recommended option: hold stops, late starts, the problem is resolved, the strip goes ----
    await win.locator(`${PAD} button[data-action="problem-apply"]`).click()
    const resolved = await until('resolved', async () => { const p = (await pad()).problem; return p?.state === 'resolved' ? p : undefined }, 40_000)
    assert.equal(resolved.stateText, 'resolvido')
    assert.deepEqual(resolved.options, [])
    const after = await ls()
    assert.equal(after.find(p => p.name === 'late')?.status, 'running')
    assert.equal(after.find(p => p.name === 'hold')?.status, 'stopped')
    for (const p of after) if (p.pid) seen.add(p.pid)
    await until('the strip goes', async () => (await pad()).strip === '')
    await shot('resolved')

    // ---- a process' detail: the ficha ----
    await win.keyboard.press('Escape')
    await until('back in the list', async () => (await pad()).mode === 'list')
    await win.locator(`${PAD} .rpad-row[data-key="r:kai-web"] .rpad-title`).click()
    const ficha = await until('the ficha', async () => { const p = await pad(); return p.mode === 'detail' && p.ficha ? p.ficha : undefined })
    assert.match(ficha, /^Dono kai Prazo até \d\d:\d\d/)
    assert.match(ficha, /Quem precisa ninguém declarou/)
    await shot('detail')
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
