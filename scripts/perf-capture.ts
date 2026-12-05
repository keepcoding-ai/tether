// Captures, from a RUNNING tether app, what names a rendering weight in minutes: a CPU profile of the main window's renderer,
// a JSON trace, a census and a summary. Touches no UI and leaves the app as it found it.
//
// Uso: node scripts/perf-capture.ts [--pid <pid>] [--seconds N] [--out <pasta>] [--port N]
//      node scripts/perf-capture.ts --list [--pid <pid>] [--port N]
//      node scripts/perf-capture.ts --close [--pid <pid>] [--port N]
//   --pid      pid do processo PRINCIPAL do app. Sem ele: o pid "Browser" da última linha de <home>/perf/app.jsonl.
//   --seconds  duração de cada uma das três gravações, uma depois da outra (medida limpa, perfil e trace): a captura
//              dura 3 x N segundos; padrão 10.
//   --out      pasta de saída; padrão <home>/perf/captures/<AAAAMMDD-HHmmss>/.
//   --port     porta do inspetor do Node do processo principal; padrão 9229.
//   --list     lista os webContents do app e sai.
//   --close    só fecha um inspetor que ficou aberto (e solta um depurador deixado por uma captura anterior).
//
// How: the Node inspector of the app's MAIN process is opened from outside (process._debugProcess) only when it is not open
// already, the session checks `process.pid` before anything else, and code evaluated in the main process attaches the main
// window's `webContents.debugger` and records through it. The trace leaves the app in chunks (Tracing ReturnAsStream +
// IO.read) and is written here, never held whole in the app nor written with sync fs inside it. Every exit (success, error,
// Ctrl+C) detaches the debugger this run attached and closes the inspector IF this run opened it. Read-only for the window.
import { execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { tetherHome } from '../src/core/paths.ts'
import {
  appPidFromHome, captureStamp, cpuPerProcess, formatSummary, metricsDelta, parseArgs, summarizeProfile, summarizeTrace, traceEventsOf, traceSummaryDecision,
  type AnimationEntry, type CaptureArgs, type CpuProfile, type Metrics, type ProcMetric, type Summary,
} from './perf-capture-lib.ts'

export const USAGE = `perf-capture: grava perfil de CPU, trace, censo e resumo da janela de um app tether EM EXECUÇÃO.

Uso:
  node scripts/perf-capture.ts [--pid <pid>] [--seconds N] [--out <pasta>] [--port N]
  node scripts/perf-capture.ts --list [--pid <pid>] [--port N]
  node scripts/perf-capture.ts --close [--pid <pid>] [--port N]

  --pid <pid>    pid do processo principal do app (sem ele: o "Browser" da última linha de <home>/perf/app.jsonl)
  --seconds N    duração de cada uma das três gravações (medida limpa, perfil, trace): a captura dura
                 3 x N segundos (padrão 10, máximo 120)
  --out <pasta>  pasta de saída (padrão <home>/perf/captures/<AAAAMMDD-HHmmss>/)
  --port N       porta do inspetor do processo principal (padrão 9229)
  --list         lista os webContents do app (id, pid, tipo, fim da URL, depurador, DevTools) e sai
  --close        só fecha um inspetor deixado aberto
  --help         esta ajuda

Saída: renderer.cpuprofile, trace.json, census.json, summary.json e o resumo em texto.
Não mexe na interface: nada no DOM, nenhuma animação pausada, nenhuma configuração alterada.
Recusa, sem mudar nada, quando a janela já tem um depurador ligado ou o DevTools aberto.`

const TRACE_CATEGORIES = ['toplevel', 'ipc', 'mojom', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'devtools.timeline.frame',
  'disabled-by-default-devtools.timeline.frame', 'disabled-by-default-devtools.timeline.invalidationTracking', 'blink', 'blink.animations',
  'cc', 'benchmark', 'rail', 'v8', 'input', 'latencyInfo']
const OBJECT_GROUP = 'tether-perf-capture'
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

class Refusal extends Error {}

// ---- a minimal client of the Node inspector ----

class Inspector {
  private seq = 0
  private readonly pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>()
  private readonly ws: WebSocket
  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.onmessage = ev => {
      const m = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message: string } }
      const p = m.id === undefined ? undefined : this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id!)
      if (m.error) p.rej(new Error(`inspetor: ${m.error.message}`)); else p.res(m.result)
    }
    ws.onclose = () => { for (const p of this.pending.values()) p.rej(new Error('a conexão com o inspetor caiu')); this.pending.clear() }
  }

  static async connect(port: number): Promise<Inspector> {
    const list = await (await fetch(`http://localhost:${port}/json/list`)).json() as { webSocketDebuggerUrl?: string }[]
    const url = list[0]?.webSocketDebuggerUrl
    if (!url) throw new Error(`o inspetor na porta ${port} não oferece alvo`)
    const ws = new WebSocket(url.replace('127.0.0.1', 'localhost'))
    await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error(`não consegui conectar ao inspetor na porta ${port}`)) })
    return new Inspector(ws)
  }

  private send(method: string, params: object): Promise<unknown> {
    return new Promise((res, rej) => { const id = ++this.seq; this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })) })
  }

  /** Runs a self-contained function in the app's main process with one JSON argument and returns its value. */
  async run<A, R>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true }) as
      { result: { value: R }; exceptionDetails?: { exception?: { description?: string }; text?: string } }
    if (r.exceptionDetails) throw new Error(`o processo principal lançou: ${(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? '').slice(0, 800)}`)
    return r.result.value
  }

  close(): void { try { this.ws.close() } catch { /* already closed */ } }
}

// ---- code that runs inside the app's main process (serialized; each function is self-contained) ----

type Electron = typeof import('electron')
interface WcRow { id: number; pid: number; type: string; url: string; debugger: boolean; devtools: boolean }
interface AttachInfo {
  error?: string
  webContentsId: number; rendererPid: number; url: string
  window: { visible: boolean; minimized: boolean; focused: boolean }
  display?: { width: number; height: number; scale: number; refreshHz: number }
  displays: { width: number; height: number; scale: number; refreshHz: number }[]
  versions: { electron?: string; chrome?: string; app?: string }
  uptimeS: number
}

function mainIdentity(): { pid: number; electron?: string } {
  return { pid: process.pid, electron: process.versions.electron }
}

function mainList(): WcRow[] {
  const req = typeof require === 'function' ? require : process.mainModule!.require.bind(process.mainModule)
  const { webContents } = req('electron') as Electron
  return webContents.getAllWebContents().map(w => ({ id: w.id, pid: w.getOSProcessId(), type: w.getType(), url: String(w.getURL()).slice(-60), debugger: w.debugger.isAttached(), devtools: w.isDevToolsOpened() }))
}

async function mainAttach(): Promise<AttachInfo> {
  const req = typeof require === 'function' ? require : process.mainModule!.require.bind(process.mainModule)
  const { app, BrowserWindow, screen } = req('electron') as Electron
  const KEY = Symbol.for('tether.perfCapture')
  const g = globalThis as unknown as Record<symbol, unknown>
  const empty = { webContentsId: 0, rendererPid: 0, url: '', window: { visible: false, minimized: false, focused: false }, displays: [], versions: {}, uptimeS: 0 }
  if (g[KEY]) return { ...empty, error: 'uma captura anterior deixou o depurador ligado: rode com --close antes' }
  const wins = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed())
  const win = wins.find(w => /\/renderer\/index\.html(\?|#|$)/.test(w.webContents.getURL().replace(/\\/g, '/'))) ?? wins[0]
  if (!win) return { ...empty, error: 'o app não tem janela aberta' }
  const wc = win.webContents
  if (wc.isDevToolsOpened()) return { ...empty, error: 'a janela está com o DevTools aberto: feche-o e rode de novo' }
  if (wc.debugger.isAttached()) return { ...empty, error: 'a janela já tem um depurador ligado (DevTools remoto, outro perfilador?): nada foi alterado' }
  if (wc.isLoading()) await Promise.race([new Promise(r => wc.once('did-stop-loading', () => r(undefined))), new Promise(r => setTimeout(r, 15_000))])
  wc.debugger.attach('1.3')
  const state = { wcId: wc.id, traceStream: undefined as string | undefined, traceDone: false, onMessage: (_e: unknown, method: string, params: { stream?: string }) => {
    if (method === 'Tracing.tracingComplete') { state.traceStream = params.stream; state.traceDone = true }
  } }
  wc.debugger.on('message', state.onMessage as never)
  g[KEY] = state
  // Unpackaged (electron.exe app/dist/main.cjs) app.getVersion() is Electron's: the nearest package.json named tether wins.
  const appVersion = (): string => {
    const fs = req('node:fs') as typeof import('node:fs')
    const path = req('node:path') as typeof import('node:path')
    for (let dir = app.getAppPath(), i = 0; i < 4; i++, dir = path.dirname(dir)) {
      try { const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string }; if (pkg.name === 'tether' && pkg.version) return pkg.version } catch { /* not here */ }
    }
    return app.getVersion()
  }
  const d = (x: import('electron').Display): { width: number; height: number; scale: number; refreshHz: number } => ({ width: x.size.width, height: x.size.height, scale: x.scaleFactor, refreshHz: x.displayFrequency })
  return {
    webContentsId: wc.id, rendererPid: wc.getOSProcessId(), url: wc.getURL(),
    window: { visible: win.isVisible(), minimized: win.isMinimized(), focused: win.isFocused() },
    display: d(screen.getDisplayMatching(win.getBounds())), displays: screen.getAllDisplays().map(d),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, app: appVersion() },
    uptimeS: Math.round(process.uptime()),
  }
}

async function mainCmd(a: { method: string; params?: object; stringify?: boolean }): Promise<unknown> {
  const req = typeof require === 'function' ? require : process.mainModule!.require.bind(process.mainModule)
  const { webContents } = req('electron') as Electron
  const state = (globalThis as unknown as Record<symbol, { wcId: number } | undefined>)[Symbol.for('tether.perfCapture')]
  const wc = state && webContents.fromId(state.wcId)
  if (!wc || !wc.debugger.isAttached()) throw new Error('debugger not attached')
  const r = await wc.debugger.sendCommand(a.method, a.params ?? {})
  return a.stringify ? JSON.stringify(r) : r
}

async function mainTraceWait(a: { timeoutMs: number }): Promise<{ stream?: string; done: boolean }> {
  const state = (globalThis as unknown as Record<symbol, { traceStream?: string; traceDone: boolean } | undefined>)[Symbol.for('tether.perfCapture')]
  for (const end = Date.now() + a.timeoutMs; state && !state.traceDone && Date.now() < end;) await new Promise(r => setTimeout(r, 100))
  return { stream: state?.traceStream, done: !!state?.traceDone }
}

function mainCpu(): { pid: number; type: string; name?: string; cpu: { cumulativeCPUUsage?: number; percentCPUUsage?: number } }[] {
  const req = typeof require === 'function' ? require : process.mainModule!.require.bind(process.mainModule)
  const { app } = req('electron') as Electron
  return app.getAppMetrics().map(m => ({ pid: m.pid, type: m.type, ...(m.name ? { name: m.name } : {}), cpu: { cumulativeCPUUsage: m.cpu.cumulativeCPUUsage, percentCPUUsage: m.cpu.percentCPUUsage } }))
}

/** Detaches what a capture attached (this run's, or one a killed run left) and forgets it. */
function mainDetach(): { detached: boolean } {
  const req = typeof require === 'function' ? require : process.mainModule!.require.bind(process.mainModule)
  const { webContents } = req('electron') as Electron
  const KEY = Symbol.for('tether.perfCapture')
  const g = globalThis as unknown as Record<symbol, { wcId: number; onMessage: (...a: unknown[]) => void } | undefined>
  const state = g[KEY]
  if (!state) return { detached: false }
  delete g[KEY]
  const wc = webContents.fromId(state.wcId)
  if (!wc || wc.isDestroyed()) return { detached: false }
  wc.debugger.removeListener('message', state.onMessage as never)
  if (!wc.debugger.isAttached()) return { detached: false }
  wc.debugger.detach()
  return { detached: true }
}

function mainCloseInspector(): boolean {
  const req = typeof require === 'function' ? require : process.mainModule!.require.bind(process.mainModule)
  // Deferred so the answer to this evaluation leaves before the inspector goes away.
  setTimeout(() => { try { (req('node:inspector') as typeof import('node:inspector')).close() } catch { /* already closed */ } }, 200)
  return true
}

// ---- code that runs inside the window's page (serialized into Runtime.evaluate; read-only) ----

function pageCensus(): { dom: Record<string, number>; animations: { name: string; target: string; state: string; hidden: boolean; count: number }[]; animationCount: number } {
  const q = (s: string): number => document.querySelectorAll(s).length
  const all = (s: string): Element[] => [...document.querySelectorAll(s)]
  const shown = (el: Element): boolean => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
  const hiddenPlace = (el: Element): boolean => {
    for (let x: Element | null = el; x; x = x.parentElement) {
      const s = getComputedStyle(x)
      if (s.display === 'none' || s.visibility === 'hidden' || s.contentVisibility === 'hidden') return true
    }
    const r = el.getBoundingClientRect()
    return r.width === 0 || r.height === 0
  }
  const cls = (t: Element): string => {
    const c = t.className as unknown as string | { baseVal?: string }
    const text = typeof c === 'string' ? c : (c && c.baseVal) || ''
    return t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') + (text.trim() ? '.' + text.trim().split(/\s+/).slice(0, 3).join('.') : '')
  }
  const anims = document.getAnimations()
  const by = new Map<string, { name: string; target: string; state: string; hidden: boolean; count: number }>()
  for (const a of anims) {
    const t = (a.effect as KeyframeEffect | null)?.target ?? null
    const named = a as Animation & { animationName?: string; transitionProperty?: string }
    const name = named.animationName || named.transitionProperty || a.constructor.name
    const target = t ? cls(t) : '?'
    const hidden = t ? hiddenPlace(t) : false
    const key = `${name}|${target}|${a.playState}|${hidden}`
    const e = by.get(key) ?? { name, target, state: a.playState, hidden, count: 0 }
    e.count++
    by.set(key, e)
  }
  return {
    dom: {
      nodes: q('*'), xterm: q('.xterm'), xtermShown: all('.xterm').filter(shown).length,
      domRows: q('.xterm-rows'), domRowsFilled: all('.xterm-rows').filter(e => e.childElementCount > 0).length,
      canvases: q('canvas'), canvasesShown: all('canvas').filter(shown).length,
      actionBars: q('.action-bar'), actionBarsShown: all('.action-bar').filter(shown).length,
      iframes: q('iframe'), webviews: q('webview'), monaco: q('.monaco-editor'), codemirror: q('.cm-editor'),
    },
    animations: [...by.values()].sort((x, y) => y.count - x.count),
    animationCount: anims.length,
  }
}

// ---- outside the app ----

function powershell(script: string): Promise<string> {
  return new Promise(res => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20_000 }, (e, out) => res(e ? '' : String(out).trim())))
}

/** The pid listening on `port` (Windows), undefined when nobody listens or it cannot be told. */
async function portOwner(port: number): Promise<number | undefined> {
  if (process.platform !== 'win32') return undefined
  const out = await powershell(`@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess)[0]`)
  const n = Number.parseInt(out, 10)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

async function portAnswers(port: number): Promise<boolean> {
  try { const r = await fetch(`http://localhost:${port}/json/version`, { signal: AbortSignal.timeout(1500) }); return r.ok } catch { return false }
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }

/** Refuses a pid that is not alive, or (Windows) is a Chromium child (`--type=`), not the app's main process. */
async function checkTarget(pid: number): Promise<void> {
  if (!alive(pid)) throw new Refusal(`o processo ${pid} não está vivo`)
  if (process.platform !== 'win32') return
  const out = await powershell(`Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | Select-Object Name,CommandLine | ConvertTo-Json -Compress`)
  if (!out) return
  const p = JSON.parse(out) as { Name?: string; CommandLine?: string | null }
  if (/\s--type=/.test(p.CommandLine ?? '')) throw new Refusal(`o pid ${pid} (${p.Name}) é um processo filho do Chromium, não o processo principal do app: use o pid do processo principal`)
}

async function resolvePid(args: CaptureArgs, home: string): Promise<number> {
  if (args.pid !== undefined) return args.pid
  const got = await appPidFromHome(home)
  if ('error' in got) throw new Refusal(`não sei qual é o app: ${got.error}. Passe --pid <pid do processo principal>.`)
  if (!alive(got.pid)) throw new Refusal(`o pid ${got.pid} lido de ${home}${'\\'}perf${'\\'}app.jsonl não está vivo. Passe --pid <pid do processo principal>.`)
  return got.pid
}

/** An inspector session on the app's main process, checked by pid; `opened` = this run opened the inspector. */
interface Session { insp?: Inspector; opened: boolean; attached: boolean; port: number }

async function openSession(pid: number, port: number, s: Session, opts: { open: boolean }): Promise<boolean> {
  const owner = await portOwner(port)
  if (owner !== undefined && owner !== pid) throw new Refusal(`a porta ${port} é do processo ${owner}, não do app ${pid}: nada foi alterado (use --port)`)
  if (!(await portAnswers(port))) {
    if (!opts.open) return false
    await checkTarget(pid)
    try { (process as unknown as { _debugProcess(pid: number): void })._debugProcess(pid) } catch (e) { throw new Refusal(`não consegui abrir o inspetor do processo ${pid}: ${(e as Error).message}`) }
    s.opened = true
    for (const end = Date.now() + 10_000; !(await portAnswers(port));) {
      if (Date.now() > end) throw new Error(`o inspetor do processo ${pid} não respondeu na porta ${port} (pode ter aberto em outra porta; confira e feche com --close --port <porta>)`)
      await sleep(200)
    }
  }
  s.insp = await Inspector.connect(port)
  const who = await s.insp.run(mainIdentity)
  if (who.pid !== pid) {
    const wasOurs = s.opened
    s.opened = false // whatever answers is not the target: never close a stranger's inspector
    throw new Refusal(`a porta ${port} responde pelo processo ${who.pid}, não pelo app ${pid}: nada foi alterado${wasOurs ? ' (o inspetor aberto no app pode estar em outra porta)' : ''}`)
  }
  if (!who.electron) throw new Refusal(`o processo ${pid} não é um app Electron`)
  return true
}

/** Detaches what this run attached and closes the inspector if this run opened it. Idempotent; never throws. */
async function cleanup(s: Session): Promise<string[]> {
  const notes: string[] = []
  if (s.attached && s.insp) {
    try { await s.insp.run(mainCmd, { method: 'Runtime.releaseObjectGroup', params: { objectGroup: OBJECT_GROUP } }) } catch { /* best effort */ }
    try { await s.insp.run(mainDetach); s.attached = false } catch (e) { notes.push(`não consegui soltar o depurador da janela: ${(e as Error).message}`) }
  }
  if (s.opened) {
    try {
      if (!s.insp) s.insp = await Inspector.connect(s.port)
      await s.insp.run(mainCloseInspector)
    } catch (e) { notes.push(`não consegui fechar o inspetor: ${(e as Error).message}`) }
  }
  s.insp?.close()
  s.insp = undefined
  if (s.opened) {
    for (const end = Date.now() + 5_000; await portAnswers(s.port);) {
      if (Date.now() > end) { notes.push(`o inspetor ainda responde na porta ${s.port}: rode com --close`); break }
      await sleep(150)
    }
    s.opened = false
  }
  return notes
}

// ---- the capture ----

type CaptureResult = { base: Omit<Summary, 'trace' | 'traceTop' | 'traceSkipped'>; traceSeconds: number; census: object }

async function capture(s: Session, pid: number, seconds: number, outDir: string): Promise<CaptureResult> {
  const insp = s.insp!
  const info = await insp.run(mainAttach)
  if (info.error) throw new Refusal(info.error)
  s.attached = true
  const cmd = <R>(method: string, params?: object): Promise<R> => insp.run(mainCmd, { method, params }) as Promise<R>
  const metrics = async (): Promise<Metrics> => Object.fromEntries((await cmd<{ metrics: { name: string; value: number }[] }>('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  const pageEval = async <R>(expression: string, awaitPromise = false): Promise<R | undefined> => {
    const r = await cmd<{ result: { value?: R }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise, objectGroup: OBJECT_GROUP })
    return r.exceptionDetails ? undefined : r.result.value
  }
  const liveObjects = async (ctor: string): Promise<number | null> => {
    try {
      const proto = await cmd<{ result: { objectId?: string } }>('Runtime.evaluate', { expression: `${ctor}.prototype`, objectGroup: OBJECT_GROUP })
      if (!proto.result.objectId) return null
      const objs = await cmd<{ objects: { objectId: string } }>('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId, objectGroup: OBJECT_GROUP })
      const len = await cmd<{ result: { value: number } }>('Runtime.callFunctionOn', { objectId: objs.objects.objectId, functionDeclaration: 'function () { return this.length }', returnByValue: true })
      return len.result.value
    } catch { return null }
  }

  await cmd('Performance.enable')
  // Census first: Runtime.queryObjects collects garbage, which must not land inside the recordings.
  const page = await pageEval<ReturnType<typeof pageCensus>>(`(${pageCensus.toString()})()`)
  const observers = { ResizeObserver: await liveObjects('ResizeObserver'), IntersectionObserver: await liveObjects('IntersectionObserver'), MutationObserver: await liveObjects('MutationObserver') }
  const absolute = await metrics()
  const ruler = await Promise.race([
    pageEval<unknown>('(async () => { const t = window.tether; return t && typeof t.perfGet === "function" ? await t.perfGet() : null })()', true).catch(() => undefined),
    sleep(5_000).then(() => undefined),
  ])

  const cpu0 = await insp.run(mainCpu)
  const wall0 = Date.now()

  // (0) Clean measure: metrics alone, before any instrument runs, so the headline number carries none of their weight.
  const c0 = await metrics()
  await sleep(seconds * 1000)
  const c1 = await metrics()

  // (a) CPU profile with main-thread metrics around it.
  await cmd('Profiler.enable')
  await cmd('Profiler.setSamplingInterval', { interval: 500 })
  const m0 = await metrics()
  await cmd('Profiler.start')
  await sleep(seconds * 1000)
  const profileText = await insp.run(mainCmd, { method: 'Profiler.stop', stringify: true }) as string
  const m1 = await metrics()
  await cmd('Profiler.disable')
  const profile = (JSON.parse(profileText) as { profile: CpuProfile }).profile
  await writeFile(join(outDir, 'renderer.cpuprofile'), JSON.stringify(profile))

  // (b) JSON trace, streamed out of the app chunk by chunk and written here as it arrives.
  const t0 = Date.now()
  await cmd('Tracing.start', { transferMode: 'ReturnAsStream', streamFormat: 'json', streamCompression: 'none', traceConfig: { recordMode: 'recordUntilFull', includedCategories: TRACE_CATEGORIES, excludedCategories: ['*'] } })
  await sleep(seconds * 1000)
  await cmd('Tracing.end')
  const traceSeconds = (Date.now() - t0) / 1000
  const done = await insp.run(mainTraceWait, { timeoutMs: 60_000 })
  if (!done.stream) throw new Error('o trace não terminou (sem stream de saída em 60 s)')
  const tracePath = join(outDir, 'trace.json')
  const out = createWriteStream(tracePath)
  try {
    for (;;) {
      const r = await cmd<{ data: string; eof: boolean; base64Encoded?: boolean }>('IO.read', { handle: done.stream, size: 4 << 20 })
      if (r.data && !out.write(r.base64Encoded ? Buffer.from(r.data, 'base64') : r.data)) await once(out, 'drain')
      if (r.eof) break
    }
  } finally {
    await new Promise<void>(r => out.end(() => r()))
    await cmd('IO.close', { handle: done.stream }).catch(() => undefined)
  }

  const cpu1 = await insp.run(mainCpu)
  const wallS = (Date.now() - wall0) / 1000
  await cmd('Performance.disable').catch(() => undefined)

  const census = {
    at: new Date().toISOString(), target: { pid, rendererPid: info.rendererPid, webContentsId: info.webContentsId, url: info.url },
    versions: info.versions, uptimeS: info.uptimeS, window: info.window, display: info.display, displays: info.displays,
    dom: page?.dom ?? null, animationCount: page?.animationCount ?? null, animations: page?.animations ?? null,
    observers, metrics: absolute, cpu: { seconds: Math.round(wallS * 10) / 10, before: cpu0, after: cpu1 }, ruler: ruler ?? null,
  }
  const anims: AnimationEntry[] = page?.animations ?? []
  const base: CaptureResult['base'] = {
    at: census.at, seconds, target: census.target, versions: info.versions, uptimeS: info.uptimeS, window: info.window, display: info.display,
    mainThread: metricsDelta(c0, c1), mainThreadWhileProfiling: metricsDelta(m0, m1), profile: summarizeProfile(profile),
    animations: { total: page?.animationCount ?? 0, running: anims.filter(a => a.state === 'running').reduce((n, a) => n + a.count, 0), hiddenRunning: anims.filter(a => a.state === 'running' && a.hidden) },
    observers,
    metrics: { Nodes: absolute.Nodes, JSEventListeners: absolute.JSEventListeners, LayoutObjects: absolute.LayoutObjects, JSHeapUsedMB: absolute.JSHeapUsedSize === undefined ? undefined : Math.round(absolute.JSHeapUsedSize / 1048576) },
    cpu: cpuPerProcess(cpu0 as ProcMetric[], cpu1 as ProcMetric[], wallS),
  }
  return { base, traceSeconds, census }
}

export async function main(): Promise<number> {
  let args: CaptureArgs
  try { args = parseArgs(process.argv.slice(2)) } catch (e) { console.error(`${(e as Error).message}\n\n${USAGE}`); return 2 }
  if (args.mode === 'help') { console.log(USAGE); return 0 }
  const home = tetherHome(process.env)
  const s: Session = { opened: false, attached: false, port: args.port }
  let interrupted = false
  const onSignal = (): void => {
    if (interrupted) return
    interrupted = true
    console.error('\ninterrompido: soltando o depurador e fechando o que esta captura abriu...')
    void cleanup(s).then(notes => { for (const n of notes) console.error(n); process.exit(130) })
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  process.on('SIGBREAK', onSignal)

  let outDir = ''
  let result: CaptureResult | undefined
  try {
    const pid = await resolvePid(args, home)
    if (args.mode === 'close') {
      if (!(await openSession(pid, args.port, s, { open: false }))) { console.log(`nenhum inspetor aberto na porta ${args.port}`); return 0 }
      const r = await s.insp!.run(mainDetach)
      if (r.detached) console.log('soltei o depurador deixado por uma captura anterior')
      s.opened = true // close it: that is the whole point of --close
      return 0
    }
    if (args.mode === 'capture') {
      outDir = resolve(args.out ?? join(home, 'perf', 'captures', captureStamp(new Date())))
      await mkdir(outDir, { recursive: true })
    }
    await openSession(pid, args.port, s, { open: true })
    if (args.mode === 'list') {
      const rows = await s.insp!.run(mainList)
      console.log(`${'id'.padStart(4)} ${'pid'.padStart(7)}  ${'tipo'.padEnd(12)} depurador devtools  url`)
      for (const r of rows) console.log(`${String(r.id).padStart(4)} ${String(r.pid).padStart(7)}  ${r.type.padEnd(12)} ${(r.debugger ? 'sim' : 'não').padEnd(9)} ${(r.devtools ? 'sim' : 'não').padEnd(8)}  …${r.url}`)
      return 0
    }
    console.error(`gravando ${3 * args.seconds} s do app ${pid}: ${args.seconds} s de medida limpa, ${args.seconds} s de perfil e ${args.seconds} s de trace...`)
    result = await capture(s, pid, args.seconds, outDir)
  } catch (e) {
    if (interrupted) return 130
    console.error(e instanceof Refusal ? `recusado: ${e.message}` : `erro: ${(e as Error).message}`)
    return 1
  } finally {
    if (!interrupted) for (const n of await cleanup(s)) console.error(n)
  }
  if (!result) return 0

  // The app is left alone from here: the trace is summarized from the file written above.
  const { base, traceSeconds, census } = result
  const tracePath = join(outDir, 'trace.json')
  const decision = traceSummaryDecision((await stat(tracePath)).size)
  let full: Summary
  if (decision.summarize) {
    const { top, ...trace } = summarizeTrace(traceEventsOf(await readFile(tracePath, 'utf8')), base.target.rendererPid, traceSeconds)
    full = { ...base, trace: { ...trace, refreshHz: base.display?.refreshHz }, traceTop: top }
  } else {
    full = { ...base, traceSkipped: decision.reason }
  }
  await writeFile(join(outDir, 'census.json'), JSON.stringify(census, null, 1))
  await writeFile(join(outDir, 'summary.json'), JSON.stringify(full, null, 1))
  console.log(formatSummary(full))
  console.log(`\narquivos em ${outDir}`)
  return 0
}

// Imported by the unit test (so the type check covers this file): runs only as a script.
if (import.meta.main) process.exitCode = await main()
