// E2E bench of the pad "Processos" on the resources mold (extensions/processes/pad.ts), against the real app built with
// TETHER_TEST_EXTENSIONS=1 (hidden window, private home and pipe), a REAL tetherd and tether-procd: 2,000 stopped processes
// of 20 agents written into the home before the app opens, and one real process (a running one, for the memory samples).
// The list shows only what is open (the running one); the 2,000 stopped ones live in the closed view (the footer's
// "Fechados"), a virtual list of its own. The checks are COUNTS per gesture, independent of the machine:
//   A. the closed view: rows in its DOM ≤ 2 × the rows its viewport shows, at the top, the middle and the end, each with
//      its own actions (Saída, Religar, ✕);
//   B. one event on one stopped process in view (`proc note`): one row rebound, none created, and the document's changes
//      inside the closed view all fall in that row;
//   C. a memory sample of the running process changes only its memory cell: the mold hands that one row its new size (the
//      record's `bytes`), the row's per-cell diff writes the memory text and nothing else in the document moves;
//   D. the minute's clock writes only the time cells whose text changed, of rows in view, and rebinds no row.
// Times (the pad's first fill, the gestures) are printed, never asserted.
// Run: TETHER_TEST_EXTENSIONS=1 node app/build.mjs && node --test test/e2e/app.perf-processes-pad.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import type { ProcCard, ProcEvent } from '../../src/daemon/procs.ts'
import { claim, killOwned, type Owned } from '../kill.ts'
import { killElectron } from './electron.ts'
import { cleanEnv, daemonMain, launchHidden, pidAlive, root, sleep } from './browser-kit.ts'

type Stats = { renders: number; created: number; bound: number; moved: number; released: number }
type View = { mode: string; rows: number; visible: number; scrollTop: number; expanded: string[]; header: string; footer: string; closed: number; closedRows: number; closedVisible: number; closedScrollTop: number; stats: Stats }
type PadSnap = { visible: boolean; groups: { id: string; rows: { name: string; memory: string; when: string; actions: string[] }[] }[]; clock: { ticks: number; written: number }; rowBars: number; stats: View }
declare const window: {
  __tether: {
    connection(): { connected: boolean; pid?: number } | undefined
    processesPad(reset?: boolean): PadSnap | null
    processesOpenPad(): void
    processesPadExpand(owner?: string): void
    processesPadTick(aheadMs?: number): void
  }
}
declare const document: { querySelector(s: string): unknown; querySelectorAll(s: string): ArrayLike<unknown> }
declare const MutationObserver: new (cb: (records: { target: unknown; type: string }[]) => void) => { observe(n: unknown, o: object): void; disconnect(): void }

const CLI = join(root, 'bin', 'tether.mjs')
const PAD = '#pads div[data-pad="processes.list"]'
const SCROLLER = `${PAD} .rpad-list .rpad-scroller`
const CLOSED = `${PAD} .rpad-closed .rpad-scroller`
const pipe = `\\\\.\\pipe\\tether-perf-procpad-${process.pid}`
const AGENTS = 20, PER_AGENT = 100, TOTAL = AGENTS * PER_AGENT
const LIVE_OWNER = 'bench-live'
/** Stays up and grows (8 MB a second, for a minute and a half): the next memory sample has a new value to show. */
const GROW = `const keep = []; console.log('pronto ' + process.pid); setInterval(() => { if (keep.length < 90) keep.push(Buffer.alloc(8 << 20, 1)) }, 1000)`

async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 45_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await sleep(150)
  }
  throw new Error(`timed out: ${what}${last ? ` (${(last as Error).message})` : ''}`)
}

/** 2,000 stopped processes (card + history: registered, started, ended), of 20 agents, ended over the last two days. */
function seed(home: string, work: string): void {
  const dir = join(home, 'procs')
  mkdirSync(dir, { recursive: true })
  const now = Date.now()
  for (let i = 0; i < TOTAL; i++) {
    const name = `p-${String(i).padStart(4, '0')}`
    const owner = `agente-${String(i % AGENTS).padStart(2, '0')}`
    const t0 = new Date(now - (i + 2) * 80_000).toISOString(), t1 = new Date(now - (i + 2) * 80_000 + 1_000).toISOString(), t2 = new Date(now - (i + 1) * 80_000).toISOString()
    const by = { kind: 'agent' as const, name: owner }
    const card: ProcCard = {
      v: 1, name, command: 'node', args: ['server.mjs', String(i)], cwd: work, env: {}, ports: [], stopGraceMs: 5000, info: {},
      registeredBy: by, createdAt: t0, owner, purpose: `serviço de bancada ${i}`,
    }
    const events: ProcEvent[] = [
      { v: 1, ts: t0, kind: 'registered', by },
      { v: 1, ts: t1, kind: 'started', by, run: 1, pid: 1 },
      { v: 1, ts: t2, kind: 'ended', run: 1, code: 0, at: t2, memoryMB: 40 + (i % 50), cause: 'requested' },
    ]
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(card))
    writeFileSync(join(dir, `${name}.jsonl`), events.map(e => JSON.stringify(e)).join('\n') + '\n')
  }
}

test('perf: the Processos pad with 2,000 processes holds the rows in view, and one change touches one row', { timeout: 480_000 }, async () => {
  const build = spawnSync(process.execPath, [join(root, 'app', 'build.mjs')], { cwd: root, stdio: 'inherit', env: { ...process.env, TETHER_TEST_EXTENSIONS: '1' } })
  assert.equal(build.status, 0, 'app build failed')
  const home = mkdtempSync(join(tmpdir(), 'tether-perf-procpad-'))
  const work = mkdtempSync(join(tmpdir(), 'tether-perf-procpad-work-'))
  writeFileSync(join(work, 'grow.mjs'), GROW)
  seed(home, work)
  const daemons: Owned[] = []
  const seen = new Set<number>()
  let app: ElectronApplication | undefined

  const cli = (args: string[]): Promise<{ code: number; stdout: string; stderr: string }> => {
    const env: NodeJS.ProcessEnv = { ...cleanEnv(), TETHER_HOME: home, TETHER_PIPE: pipe }
    for (const k of ['TETHER_SLOT_ID', 'TETHER_PROCD_PIPE', 'TETHER_CLAUDE_ARGS']) delete env[k]
    return new Promise(res => execFile(process.execPath, [CLI, ...args], { env, cwd: work, windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 256 << 20 },
      (err, stdout, stderr) => res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  }
  const ok = async (args: string[]): Promise<string> => { const r = await cli(args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}${r.stdout}`); return r.stdout }

  try {
    let win: Page
    ;({ app, page: win } = await launchHidden(home, pipe))
    win.on('pageerror', e => console.error(`renderer error: ${e.message}`))
    daemons.push(await claim((await win.evaluate(() => window.__tether.connection()))!.pid!, { cmdIncludes: daemonMain, what: 'tetherd' }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 900))
    const pad = async (reset = false): Promise<PadSnap> => (await win.evaluate(r => window.__tether.processesPad(r), reset))!
    /** Records the list's document changes until `stop()`: for each, the process of its row and whether it fell in a memory or a time cell. */
    const watch = async (sel = SCROLLER): Promise<void> => win.evaluate(sel => {
      const w = window as unknown as { __benchMut?: { proc: string; cell: string }[]; __benchObs?: { disconnect(): void } }
      w.__benchMut = []
      const obs = new MutationObserver(records => {
        for (const r of records) {
          const t = r.target as { nodeType: number; parentElement: { closest(s: string): { dataset: Record<string, string> } | null } | null; closest?(s: string): { dataset: Record<string, string> } | null }
          const elx = t.nodeType === 1 ? t as unknown as { closest(s: string): { dataset: Record<string, string> } | null } : t.parentElement
          const cell = elx?.closest('[data-role="memory"], .rpad-group .rpad-summary') ? 'memory' : elx?.closest('[data-role="when"]') ? 'when' : 'other'
          w.__benchMut!.push({ proc: elx?.closest('.rpad-row')?.dataset.key ?? '(list)', cell })
        }
      })
      obs.observe(document.querySelector(sel), { subtree: true, childList: true, characterData: true, attributes: true })
      w.__benchObs = obs
    }, sel)
    const stop = async (): Promise<{ proc: string; cell: string }[]> => win.evaluate(() => {
      const w = window as unknown as { __benchMut?: { proc: string; cell: string }[]; __benchObs?: { disconnect(): void } }
      w.__benchObs?.disconnect()
      return w.__benchMut ?? []
    })

    // ---- the first fill: 2,000 closed records behind the footer, an empty list ----
    let t0 = Date.now()
    await win.evaluate(() => window.__tether.processesOpenPad())
    let v = await until('2,000 processes in the closed ones', async () => { const x = await pad(); return x.stats.closed === TOTAL && x.stats.footer.startsWith('Fechados') ? x : undefined }, 90_000)
    console.log(`pad filled in ${Date.now() - t0} ms: "${v.stats.header}", footer "${v.stats.footer}"; ${v.stats.rows} rows in the list's DOM`)
    assert.match(v.stats.footer, /^Fechados 2000 /)
    assert.equal(v.stats.closedRows, 0, 'the closed view draws nothing until it is opened')

    // ---- C. the memory samples of the running process: only its memory cell changes ----
    await ok(['proc', 'start', 'live', '--owner', LIVE_OWNER, '--', 'node', join(work, 'grow.mjs')])
    for (const p of JSON.parse(await ok(['proc', 'ls', '--json'])) as { pid?: number }[]) if (p.pid) seen.add(p.pid)
    await win.evaluate(o => window.__tether.processesPadExpand(o), LIVE_OWNER)
    const first = await until('the first memory sample on the row', async () => {
      const r = (await pad()).groups.flatMap(g => g.rows).find(x => x.name === 'live')
      return r?.memory ? r : undefined
    })
    await pad(true)
    await watch()
    t0 = Date.now()
    // tetherd samples a few seconds after a spawn, then once a minute (MEMORY_INTERVAL_MS): the next sample within ~80 s.
    await until('a new sample on the row', async () => { const r = (await pad()).groups.flatMap(g => g.rows).find(x => x.name === 'live'); return r && r.memory !== first.memory ? r : undefined }, 80_000)
    await sleep(300)
    let muts = await stop()
    v = await pad()
    const memMuts = muts.filter(m => m.cell === 'memory')
    const elsewhere = muts.filter(m => m.cell === 'other')
    console.log(`memory samples for ${Date.now() - t0} ms: ${memMuts.length} changes in memory cells, ${elsewhere.length} elsewhere (${JSON.stringify(elsewhere.slice(0, 5))}); rows bound ${v.stats.stats.bound}, created ${v.stats.stats.created}`)
    assert.ok(memMuts.length >= 1, 'the sample reached the memory cell')
    assert.deepEqual(elsewhere, [], 'a memory sample touches the memory cell only')
    assert.ok(v.stats.stats.bound <= memMuts.length, `a sample binds its own row only (${v.stats.stats.bound} binds for ${memMuts.length} samples)`)
    assert.equal(v.stats.stats.created, 0)

    // ---- D. the minute's clock a day later: time cells only, no rebind ----
    await pad(true)
    const clock0 = (await pad()).clock
    await watch()
    t0 = Date.now()
    await win.evaluate(() => window.__tether.processesPadTick(86_400_000))
    muts = await stop()
    v = await pad()
    const written = v.clock.written - clock0.written
    const notTime = muts.filter(m => m.cell !== 'when')
    console.log(`clock a day later: ${Date.now() - t0} ms; ${written} time cells written of ${v.stats.rows} rows in the DOM; rows bound ${v.stats.stats.bound}`)
    assert.ok(written >= 0 && written <= v.stats.rows, `the clock writes the time cells of rows in the DOM only (${written})`)
    assert.deepEqual(notTime, [], 'the clock touches the time cells only')
    assert.equal(v.stats.stats.bound, 0, 'the clock rebinds no row')
    await win.evaluate(() => window.__tether.processesPadTick(86_400_000))
    const again = (await pad()).clock.written - v.clock.written
    console.log(`the same minute again: ${again} cells written`)
    assert.equal(again, 0, 'the same text is not written again')

    // ---- A. the closed view: the DOM holds the rows in view, each with its actions ----
    t0 = Date.now()
    await win.locator(`${PAD} .rpad-foot-label`).click()
    v = await until('the closed view', async () => { const x = await pad(); return x.stats.mode === 'closed' && x.stats.closedRows > 0 ? x : undefined })
    console.log(`closed view open in ${Date.now() - t0} ms`)
    const check = async (x: PadSnap, where: string): Promise<void> => {
      console.log(`${where}: ${x.stats.closedRows} rows in the closed view's DOM, ${x.stats.closedVisible} visible, of ${TOTAL}`)
      assert.ok(x.stats.closedVisible > 0, `${where}: the viewport shows rows`)
      assert.ok(x.stats.closedRows <= 2 * x.stats.closedVisible, `${where}: ${x.stats.closedRows} rows in the DOM for ${x.stats.closedVisible} visible`)
      const dom = await win.locator(`${CLOSED} .rpad-row`).count()
      assert.ok(dom <= 2 * x.stats.closedVisible, `${where}: the document holds ${dom} rows`)
      const acts = await win.evaluate(sel => Array.from(document.querySelectorAll(`${sel} .rpad-row`)).map(r => Array.from((r as { querySelectorAll(s: string): ArrayLike<{ dataset: Record<string, string> }> }).querySelectorAll('button[data-act]')).map(b => b.dataset.act).join(',')), CLOSED)
      assert.ok(acts.length > 0 && acts.every(a => a === 'output,start,remove'), `${where}: every closed row has Saída, Religar and ✕ (${JSON.stringify(acts.slice(0, 3))})`)
    }
    await check(v, 'top')
    for (const where of ['middle', 'end'] as const) {
      const before = v.stats.closedScrollTop
      t0 = Date.now()
      await win.evaluate(a => {
        const s = document.querySelector(a.sel) as { scrollTop: number; scrollHeight: number }
        s.scrollTop = a.where === 'end' ? s.scrollHeight : Math.round(s.scrollHeight / 2)
      }, { sel: CLOSED, where })
      v = await until(`scrolled to the ${where}`, async () => { const x = await pad(); return x.stats.closedScrollTop > before && x.stats.closedRows > 0 ? x : undefined })
      console.log(`scroll to the ${where}: ${Date.now() - t0} ms`)
      await check(v, where)
    }

    // ---- B. one event on one stopped process in view: one row ----
    await win.evaluate(sel => { (document.querySelector(sel) as { scrollTop: number }).scrollTop = 1_500 }, CLOSED)
    await until('scrolled near the top', async () => (await pad()).stats.closedScrollTop === 1_500)
    await sleep(300)
    const inView = await win.evaluate(sel => {
      const s = document.querySelector(sel) as { scrollTop: number; clientHeight: number; querySelectorAll(q: string): ArrayLike<{ dataset: Record<string, string>; style: { transform: string } }> }
      return Array.from(s.querySelectorAll('.rpad-row')).filter(r => { const y = Number(/translateY\((-?\d+(?:\.\d+)?)px\)/.exec(r.style.transform)?.[1] ?? -1e9); return y >= s.scrollTop && y + 44 <= s.scrollTop + s.clientHeight }).map(r => (r.dataset.key ?? '').slice(2))
    }, CLOSED)
    const target = inView[Math.floor(inView.length / 2)]!
    assert.ok(target, 'a closed row in view')
    await pad(true)
    await watch(CLOSED)
    t0 = Date.now()
    await ok(['proc', 'note', target, '--purpose', 'mudou na bancada'])
    await until('the note on the row', async () => ((await win.locator(`${CLOSED} .rpad-row[data-key="c:${target}"] .rpad-sub`).textContent()) ?? '').includes('mudou na bancada'))
    await sleep(400)
    muts = await stop()
    v = await pad()
    const rowsTouched = [...new Set(muts.map(m => m.proc))]
    console.log(`one note: ${Date.now() - t0} ms; rows bound ${v.stats.stats.bound}, created ${v.stats.stats.created}; rows changed in the document ${JSON.stringify(rowsTouched)}`)
    assert.equal(v.stats.stats.bound, 1, 'one event, one row rebound')
    assert.equal(v.stats.stats.created, 0, 'no row created')
    assert.deepEqual(rowsTouched, [`c:${target}`], 'the document changed in that row only')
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
