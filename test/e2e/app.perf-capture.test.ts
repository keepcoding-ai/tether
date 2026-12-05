// E2E of scripts/perf-capture.ts against a live app, as it would run against the person's: the BUILT app is started with its own
// home, pipe and hidden window and WITHOUT any inspect flag (spawned directly, not through Playwright, which adds its own), so
// the command itself has to open the main process' inspector. It must exit 0, write the four files, report finite numbers
// (with the window at rest: at most 5 main frames per second), close the inspector it opened, and leave the app alive.
// Isolation: private TETHER_HOME (OS temp) and TETHER_PIPE, checked by guardAppEnv; every kill by identity (test/kill.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { claim, findProcesses, killOwned, stillOurs, type Owned } from '../kill.ts'
import { guardAppEnv } from './app-env.ts'
import { ptydEnv, stopPtyd } from './ptyd-driver.ts'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '..', '..')
const electronPath = require('electron') as string
const mainPath = join(root, 'app', 'dist', 'main.cjs')
const script = join(root, 'scripts', 'perf-capture.ts')
const pipe = `\\\\.\\pipe\\tether-perf-capture-${process.pid}`
const PORT = 9229
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

function powershell(cmd: string): Promise<string> {
  return new Promise(res => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true }, (e, out) => res(e ? '' : String(out).trim())))
}

async function portAnswers(port: number): Promise<boolean> {
  try { await fetch(`http://localhost:${port}/json/version`, { signal: AbortSignal.timeout(1500) }); return true } catch { return false }
}

/** Who listens on the port (pid and name), or undefined. */
async function portOwner(port: number): Promise<string | undefined> {
  const out = await powershell(`$c = @(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue)[0]; if ($c) { "$($c.OwningProcess) $((Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName)" }`)
  return out || ((await portAnswers(port)) ? '(desconhecido)' : undefined)
}

/** The Electron main process of the app we spawned: the spawned pid, or its non-`--type=` electron child when it is a launcher. */
async function mainOf(launcherPid: number): Promise<number | undefined> {
  const out = await powershell(`@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${launcherPid}' | Select-Object ProcessId,Name,CommandLine) | ConvertTo-Json -Compress`)
  const raw = out ? JSON.parse(out) as { ProcessId: number; Name: string; CommandLine: string | null }[] | { ProcessId: number; Name: string; CommandLine: string | null } : []
  const kids = (Array.isArray(raw) ? raw : [raw]).filter(p => /electron/i.test(p.Name) && !/--type=/.test(p.CommandLine ?? ''))
  if (kids.length) return kids[0]!.ProcessId
  const helpers = (Array.isArray(raw) ? raw : [raw]).filter(p => /--type=/.test(p.CommandLine ?? ''))
  return helpers.length ? launcherPid : undefined
}

test('perf-capture opens the inspector of a live app, records, and leaves it as it found it', { timeout: 240_000 }, async () => {
  for (const end = Date.now() + 60_000; ;) {
    const owner = await portOwner(PORT)
    if (!owner) break
    if (Date.now() > end) assert.fail(`a porta ${PORT} está ocupada há 60 s por ${owner}`)
    await sleep(2000)
  }
  assert.ok(existsSync(mainPath), `build the app first (npm run app:build): ${mainPath}`)
  const tmp = mkdtempSync(join(tmpdir(), 'tether-perf-capture-'))
  const home = join(tmp, 'home')
  const out = join(tmp, 'out')
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('ELECTRON_') && !k.toUpperCase().startsWith('CLAUDE') && !k.startsWith('NODE_OPTIONS')) env[k] = v
  env.TETHER_PIPE = pipe
  env.TETHER_HOME = home
  ptydEnv(env, undefined)
  env.TETHER_E2E_HIDDEN = '1'
  delete env.TETHER_CLAUDE_ARGS
  const switches = ['--disable-features=CalculateNativeWinOcclusion', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
  const launcher = spawn(electronPath, [...switches, mainPath], { env: guardAppEnv(env), stdio: 'ignore', windowsHide: true })
  let main: Owned | undefined
  try {
    let mainPid: number | undefined
    for (const end = Date.now() + 30_000; !mainPid && Date.now() < end; await sleep(500)) mainPid = await mainOf(launcher.pid!)
    assert.ok(mainPid, 'the app main process never appeared')
    main = await claim(mainPid, { cmdIncludes: mainPath, what: 'electron main' })
    // Up = its own tetherd runs (the window connected); then a few seconds for the window to come to rest.
    let daemon: Owned[] = []
    for (const end = Date.now() + 60_000; !daemon.length && Date.now() < end; await sleep(500)) daemon = await findProcesses({ name: 'tetherd.exe', cmdIncludes: home })
    assert.ok(daemon.length, 'the app never started its tetherd')
    await sleep(6000)

    const runEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TETHER_')) runEnv[k] = v
    runEnv.TETHER_HOME = home
    const r = await new Promise<{ code: number | null; stdout: string; stderr: string }>(res => {
      const c = spawn(process.execPath, [script, '--pid', String(main!.pid), '--seconds', '3', '--out', out], { env: runEnv, windowsHide: true })
      let stdout = '', stderr = ''
      c.stdout.on('data', d => { stdout += d }); c.stderr.on('data', d => { stderr += d })
      c.on('exit', code => res({ code, stdout, stderr }))
    })
    console.log(r.stdout)
    if (r.stderr) console.log(r.stderr)
    assert.equal(r.code, 0, `perf-capture exited ${r.code}\n${r.stderr}`)

    for (const f of ['renderer.cpuprofile', 'trace.json', 'census.json', 'summary.json']) assert.doesNotThrow(() => JSON.parse(readFileSync(join(out, f), 'utf8')), f)
    const s = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as {
      mainThread: Record<string, number>; mainThreadWhileProfiling: Record<string, number>; trace: Record<string, number>; profile: { idlePct: number; programPct: number; gcPct: number; top: { selfMs: number }[] }
      traceTop: { selfMs: number; pct: number }[]; cpu: { pct: number }[]; observers: Record<string, number | null>
    }
    const finite = (label: string, v: unknown): void => assert.ok(typeof v === 'number' && Number.isFinite(v), `${label} = ${String(v)}`)
    for (const k of ['busyPct', 'scriptPct', 'recalcStylePerS', 'layoutPerS']) {
      finite(`mainThread.${k}`, s.mainThread[k])
      finite(`mainThreadWhileProfiling.${k}`, s.mainThreadWhileProfiling[k])
    }
    assert.ok(s.mainThread.seconds! > 0, 'the clean measure covered a window')
    // Where the profile's time goes: the shares are over the time the samples own (before the first sample, nobody owns it).
    const prof = JSON.parse(readFileSync(join(out, 'renderer.cpuprofile'), 'utf8')) as { startTime: number; endTime: number; timeDeltas: number[] }
    const sumDeltas = prof.timeDeltas.reduce((a, b) => a + b, 0)
    console.log(`busy %: clean ${s.mainThread.busyPct} · while profiling ${s.mainThreadWhileProfiling.busyPct} · in the trace ${s.trace.busyPct}`)
    console.log(`profile: span ${((prof.endTime - prof.startTime) / 1000).toFixed(1)} ms · first delta ${((prof.timeDeltas[0] ?? 0) / 1000).toFixed(1)} ms · after the last sample ${((prof.endTime - prof.startTime - sumDeltas) / 1000).toFixed(1)} ms · shares ${s.profile.idlePct} + ${s.profile.programPct} + ${s.profile.gcPct} + ${s.profile.top.reduce((n, f) => n + (f as { pct?: number }).pct!, 0).toFixed(1)}`)
    for (const k of ['busyPct', 'mainFramesPerS', 'updateLayoutTreePerS', 'updateLayoutTreeWithElementsPerS']) finite(`trace.${k}`, s.trace[k])
    for (const k of ['idlePct', 'programPct', 'gcPct'] as const) finite(`profile.${k}`, s.profile[k])
    for (const t of s.traceTop) { finite('traceTop.selfMs', t.selfMs); finite('traceTop.pct', t.pct) }
    for (const p of s.cpu) finite('cpu.pct', p.pct)
    assert.ok(s.trace.eventsOnMain! > 0, 'the trace has events on the renderer main thread')
    assert.ok(s.cpu.length > 0, 'CPU per process')
    finite('observers.ResizeObserver', s.observers.ResizeObserver)
    assert.ok(s.trace.mainFramesPerS! <= 5, `at rest the window drew ${s.trace.mainFramesPerS} main frames per second`)

    assert.equal(await portAnswers(PORT), false, `the inspector still answers on port ${PORT}`)
    assert.ok(await stillOurs(main), 'the app is still alive')
  } finally {
    if (main) await killOwned(main)
    if (launcher.exitCode === null && launcher.pid !== main?.pid) { await Promise.race([new Promise(r => launcher.once('exit', r)), sleep(3000)]); if (launcher.exitCode === null) launcher.kill() }
    for (const d of await findProcesses({ name: 'tetherd.exe', cmdIncludes: home }).catch(() => [])) await killOwned(d, { tree: true })
    await stopPtyd(home)
    try { rmSync(tmp, { recursive: true, force: true }) } catch { /* a helper may still hold a file: the OS temp keeps it */ }
  }
})
