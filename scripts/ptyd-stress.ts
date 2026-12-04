// Reproduction harness for "tether-ptyd dies" (optional, never part of the suite): a private ptyd (own home, own pipe, a
// child of this script, so its pid is ours) takes bursts of short terminals (spawn, write, resize, exit, forget) for a while.
// Every few seconds the series is sampled: is it alive, its OS handle count (PowerShell, outside the host), its rss, and
// the live runs. At the end: alive or dead, how it died (read from its own log and beat file), and the handle series.
// Run: node scripts/ptyd-stress.ts [--secs 120] [--wave 8] [--pause-ms 150]
// Cleans up only by identity (pid + creation time, test/kill.ts); never by name; never touches another ptyd.
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { HostClient } from '../src/procd/client.ts'
import { claim, killOwned } from '../test/kill.ts'

const arg = (name: string, d: number): number => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : d }
const SECS = arg('secs', 120), WAVE = arg('wave', 8), PAUSE = arg('pause-ms', 150)
const ROOT = resolve(import.meta.dirname, '..')
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

/** The OS handle count of a process; undefined when it cannot be read (not Windows, or gone). */
function osHandles(pid: number): Promise<number | undefined> {
  if (process.platform !== 'win32') return Promise.resolve(undefined)
  return new Promise(res => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).HandleCount`], { windowsHide: true, timeout: 15_000 },
    (e, out) => res(e ? undefined : Number.parseInt(out.trim(), 10) || undefined)))
}

const root = mkdtempSync(join(tmpdir(), 'tether-ptyd-stress-'))
const home = join(root, 'home'); mkdirSync(home)
const BS = String.fromCharCode(92)
const pipe = process.platform === 'win32' ? [BS, BS, '.', BS, 'pipe', BS, 'tether-ptyd-stress-' + randomBytes(4).toString('hex')].join('') : join(home, 'ptyd.sock')
const env: Record<string, string> = {}
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TETHER_')) env[k] = v
Object.assign(env, { TETHER_HOME: home, TETHER_PTYD_PIPE: pipe, TETHER_PTYD_IDLE_MS: '3600000', TETHER_PERF_PERSIST_MS: '5000' })

const child = spawn(process.execPath, [join(ROOT, 'src', 'ptyd', 'main.ts')], { env, stdio: 'ignore', windowsHide: true, cwd: ROOT })
const pid = child.pid!
let died: { at: number; code: number | null; signal: string | null } | undefined
child.on('exit', (code, signal) => { died = { at: Date.now(), code, signal } })
const readLog = (): string => { try { return readFileSync(join(home, 'tether-ptyd.log'), 'utf8') } catch { return '' } }

interface Row { s: number; handles?: number; rssMB?: number; jsHandles?: number; live: number; spawned: number }
const series: Row[] = []
let spawned = 0, errors = 0

try {
  let client: HostClient | undefined
  for (const end = Date.now() + 30_000; !client && Date.now() < end; await sleep(250)) client = await HostClient.open(pipe, 3_000, { home }).catch(() => undefined)
  if (!client) throw new Error('private ptyd never answered\n' + readLog())
  const owned = await claim(pid, { what: 'ptyd-stress host' })
  console.log(`ptyd pid ${pid} up on ${pipe}; ${SECS}s, waves of ${WAVE}, home ${home}`)
  const t0 = Date.now()
  let n = 0
  const cmd = process.execPath
  const oneTerminal = async (c: HostClient): Promise<void> => {
    const name = `t${++n}`
    try {
      const life = 100 + Math.floor(Math.random() * 400)
      await c.request({ t: 'spawn', name, run: 1, plan: { command: cmd, args: ['-e', `process.stdout.write('hi');setTimeout(()=>{},${life})`], cwd: home, env }, cols: 80, rows: 24, home })
      spawned++
      c.write(name, 'x\r')
      for (let i = 0; i < 3; i++) { await sleep(40); await c.request({ t: 'resize', name, cols: 60 + Math.floor(Math.random() * 60), rows: 10 + Math.floor(Math.random() * 30) }).catch(() => undefined) }
      await sleep(life + 100)
      if (Math.random() < 0.3) await c.request({ t: 'stop', name, graceMs: 200 }).catch(() => undefined) // some are stopped, some exit alone
      await c.request({ t: 'forget', name }).catch(() => undefined)
    } catch { errors++ }
  }
  const sampler = (async () => {
    while (!died && Date.now() - t0 < SECS * 1000) {
      const runs = await client!.request({ t: 'list' }).then(r => (r.runs ?? []).filter(x => !x.exit).length).catch(() => -1)
      const handles = await osHandles(pid)
      series.push({ s: Math.round((Date.now() - t0) / 1000), ...(handles !== undefined ? { handles } : {}), live: runs, spawned })
      await sleep(5_000)
    }
  })()
  while (!died && Date.now() - t0 < SECS * 1000) {
    await Promise.all(Array.from({ length: WAVE }, () => oneTerminal(client!)))
    await sleep(PAUSE)
  }
  await sampler
  await sleep(500)
  const lastJs = (() => { try { const l = readFileSync(join(home, 'perf', 'ptyd.jsonl'), 'utf8').trim().split('\n'); return l.map(x => JSON.parse(x) as { t: number; mem: { rss: number }; handles?: { total: number } }) } catch { return [] } })()
  console.log(`\nterminals spawned ${spawned}, client errors ${errors}`)
  console.log(`ptyd ${died || !alive(pid) ? 'DIED' : 'alive'}${died ? ` (exit code ${died.code}, signal ${died.signal}, after ${Math.round((died.at - t0) / 1000)}s)` : ''}`)
  console.log('series (s, OS handles, live runs, spawned so far):')
  for (const r of series) console.log(`  ${String(r.s).padStart(4)}s  handles ${String(r.handles ?? '?').padStart(5)}  live ${String(r.live).padStart(3)}  spawned ${r.spawned}`)
  if (lastJs.length) console.log(`perf lines ${lastJs.length}: rss ${lastJs[0]!.mem.rss} -> ${lastJs[lastJs.length - 1]!.mem.rss} MB, JS handles ${lastJs[0]!.handles?.total ?? '?'} -> ${lastJs[lastJs.length - 1]!.handles?.total ?? '?'}`)
  console.log('--- ptyd log (tail) ---\n' + readLog().trim().split('\n').slice(-12).join('\n'))
  try { console.log('--- beat ---\n' + readFileSync(join(home, 'tether-ptyd.beat.json'), 'utf8')) } catch { /* none */ }
  client.close()
  await killOwned(owned, { tree: true }).catch(() => undefined)
  if (died || !alive(pid)) {
    // The next boot's verdict on the one that died (the proof that the log now says it).
    const next = spawn(process.execPath, [join(ROOT, 'src', 'ptyd', 'main.ts')], { env, stdio: 'ignore', windowsHide: true, cwd: ROOT })
    try {
      const said = (): string[] => readLog().split(String.fromCharCode(10)).filter(l => l.includes('previous instance'))
      for (const end = Date.now() + 20_000; said().length < 2 && Date.now() < end; await sleep(250));
      console.log('--- next boot says ---')
      console.log(said().slice(1).join(String.fromCharCode(10)))
    } finally {
      const o = next.pid ? await claim(next.pid, { what: 'ptyd-stress next host' }).catch(() => undefined) : undefined
      if (o) await killOwned(o, { tree: true }).catch(() => undefined)
    }
  }
} finally {
  if (alive(pid)) { const o = await claim(pid, { what: 'ptyd-stress host' }).catch(() => undefined); if (o) await killOwned(o, { tree: true }).catch(() => undefined) }
  await sleep(500)
  try { rmSync(root, { recursive: true, force: true }) } catch { console.log(`home left: ${root}`) }
}
