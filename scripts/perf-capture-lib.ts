// The pure parts of scripts/perf-capture.ts: argument parsing, the app's pid from its memory log, and the summaries of a
// Chromium JSON trace and a V8 CPU profile. No DOM, no Electron, no inspector: importable by unit tests.
import { readFile } from 'node:fs/promises'
import { appMemPath } from '../app/main/mem-log.ts'

// ---- arguments ----

export interface CaptureArgs {
  mode: 'capture' | 'list' | 'close' | 'help'
  pid?: number
  port: number
  seconds: number
  out?: string
}

export const DEFAULT_PORT = 9229
export const DEFAULT_SECONDS = 10
export const MAX_SECONDS = 120

/** Parses the command line (without node and the script). Throws an Error whose message is for the person. */
export function parseArgs(argv: string[]): CaptureArgs {
  const args: CaptureArgs = { mode: 'capture', port: DEFAULT_PORT, seconds: DEFAULT_SECONDS }
  const value = (i: number, flag: string): string => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} precisa de um valor`)
    return v
  }
  const int = (raw: string, flag: string, min: number, max: number): number => {
    const n = Number(raw)
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${flag} inválido: ${raw} (inteiro de ${min} a ${max})`)
    return n
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    switch (a) {
      case '--help': case '-h': args.mode = 'help'; break
      case '--list': args.mode = 'list'; break
      case '--close': args.mode = 'close'; break
      case '--pid': args.pid = int(value(i, a), a, 1, 2 ** 31 - 1); i++; break
      case '--port': args.port = int(value(i, a), a, 1, 65535); i++; break
      case '--seconds': args.seconds = int(value(i, a), a, 1, MAX_SECONDS); i++; break
      case '--out': args.out = value(i, a); i++; break
      default: throw new Error(`argumento desconhecido: ${a} (veja --help)`)
    }
  }
  return args
}

// ---- the app's pid from its memory log ----

/** A line of <home>/perf/app.jsonl is written once a minute; older than this, the app may be gone. */
export const APP_LOG_FRESH_MS = 3 * 60_000

/** The `Browser` (main process) pid and the time of one line of <home>/perf/app.jsonl; undefined when the line has none. */
export function pidFromAppLogLine(line: string): { pid: number; t: number } | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(line) } catch { return undefined }
  const o = parsed as { t?: unknown; procs?: unknown }
  if (typeof o?.t !== 'number' || !Array.isArray(o.procs)) return undefined
  const browser = (o.procs as { type?: unknown; pid?: unknown }[]).find(p => p?.type === 'Browser')
  return typeof browser?.pid === 'number' && Number.isInteger(browser.pid) && browser.pid > 0 ? { pid: browser.pid, t: o.t } : undefined
}

/** The main process pid named by the last line of <home>/perf/app.jsonl, or the reason it cannot be trusted (for the person). */
export async function appPidFromHome(home: string, now = Date.now()): Promise<{ pid: number } | { error: string }> {
  const path = appMemPath(home)
  let text: string
  try { text = await readFile(path, 'utf8') } catch { return { error: `não achei ${path} (o app grava uma linha por minuto)` } }
  const last = text.split('\n').map(l => l.trim()).filter(Boolean).pop()
  if (!last) return { error: `${path} está vazio` }
  const got = pidFromAppLogLine(last)
  if (!got) return { error: `a última linha de ${path} não traz o pid do processo principal (Browser)` }
  if (now - got.t > APP_LOG_FRESH_MS) return { error: `a última linha de ${path} tem ${Math.round((now - got.t) / 60_000)} min: o app pode ter fechado` }
  return { pid: got.pid }
}

// ---- trace summary ----

export interface TraceEvent { name: string; ph: string; pid: number; tid: number; ts?: number; dur?: number; args?: Record<string, unknown> & { name?: unknown; elementCount?: unknown } }

export interface TraceSummary {
  rendererMainTid?: number
  events: number
  eventsOnMain: number
  /** Top-level slices of the renderer main thread, as % of the capture. */
  busyPct: number
  mainFrames: number
  mainFramesPerS: number
  updateLayoutTree: number
  updateLayoutTreePerS: number
  updateLayoutTreeWithElements: number
  updateLayoutTreeWithElementsPerS: number
  top: { name: string; selfMs: number; pct: number; count: number }[]
}

const round = (n: number, d = 1): number => { const f = 10 ** d; return Math.round(n * f) / f }

/** Where the renderer main thread's time went in `seconds` of a JSON trace (events of `rendererPid` only). */
export function summarizeTrace(events: TraceEvent[], rendererPid: number, seconds: number, topN = 15): TraceSummary {
  const tid = events.find(e => e.ph === 'M' && e.name === 'thread_name' && e.pid === rendererPid && e.args?.name === 'CrRendererMain')?.tid
  const main = tid === undefined ? [] : events.filter(e => e.pid === rendererPid && e.tid === tid && e.ph !== 'M' && typeof e.ts === 'number')
  main.sort((a, b) => a.ts! - b.ts!)
  // Slices from complete events and begin/end pairs, then self time by nesting.
  type Slice = { name: string; ts: number; end: number; self: number }
  const slices: Slice[] = []
  const open: TraceEvent[] = []
  for (const e of main) {
    if (e.ph === 'X') slices.push({ name: e.name, ts: e.ts!, end: e.ts! + (e.dur ?? 0), self: 0 })
    else if (e.ph === 'B') open.push(e)
    else if (e.ph === 'E') { const b = open.pop(); if (b) slices.push({ name: b.name, ts: b.ts!, end: e.ts!, self: 0 }) }
  }
  slices.sort((a, b) => a.ts - b.ts || b.end - a.end)
  const stack: Slice[] = []
  let topLevel = 0
  for (const s of slices) {
    while (stack.length && stack[stack.length - 1]!.end <= s.ts) stack.pop()
    s.self = s.end - s.ts
    const parent = stack[stack.length - 1]
    if (parent) parent.self -= Math.min(s.end, parent.end) - s.ts
    else topLevel += s.end - s.ts
    stack.push(s)
  }
  const self = new Map<string, { us: number; count: number }>()
  for (const s of slices) { const r = self.get(s.name) ?? { us: 0, count: 0 }; r.us += Math.max(0, s.self); r.count++; self.set(s.name, r) }
  const spanUs = seconds * 1e6
  const count = (name: string): number => main.filter(e => e.name === name && e.ph !== 'E').length
  const frames = Math.max(count('BeginMainThreadFrame'), count('WebFrameWidgetImpl::BeginMainFrame'), count('BeginMainFrame'))
  const passes = main.filter(e => e.name === 'UpdateLayoutTree' && (e.ph === 'X' || e.ph === 'B'))
  const elementsOf = (e: TraceEvent): number => {
    const a = e.args ?? {}
    const v = a.elementCount ?? (a.data as { elementCount?: unknown } | undefined)?.elementCount
    return typeof v === 'number' ? v : 0
  }
  const withElements = passes.filter(e => elementsOf(e) > 0).length
  const perS = (n: number): number => (seconds > 0 ? round(n / seconds) : 0)
  return {
    rendererMainTid: tid,
    events: events.length,
    eventsOnMain: main.length,
    busyPct: spanUs > 0 ? round(topLevel / spanUs * 100) : 0,
    mainFrames: frames,
    mainFramesPerS: perS(frames),
    updateLayoutTree: passes.length,
    updateLayoutTreePerS: perS(passes.length),
    updateLayoutTreeWithElements: withElements,
    updateLayoutTreeWithElementsPerS: perS(withElements),
    top: [...self].sort((a, b) => b[1].us - a[1].us).slice(0, topN)
      .map(([name, r]) => ({ name, selfMs: round(r.us / 1000), pct: spanUs > 0 ? round(r.us / spanUs * 100) : 0, count: r.count })),
  }
}

/** The events of a JSON trace file's text: `{ traceEvents: [...] }` or a bare array. */
export function traceEventsOf(text: string): TraceEvent[] {
  const raw = JSON.parse(text) as unknown
  if (Array.isArray(raw)) return raw as TraceEvent[]
  const ev = (raw as { traceEvents?: unknown })?.traceEvents
  return Array.isArray(ev) ? ev as TraceEvent[] : []
}

// ---- CPU profile summary ----

export interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber?: number }; children?: number[] }[]
  startTime: number
  endTime: number
  samples?: number[]
  timeDeltas?: number[]
}

export interface ProfileSummary {
  /** The time the samples own: the shares below are over it and add up to 100%. */
  totalMs: number
  /** Before the first sample (the profiler starting up): owned by no sample, left out of the shares. */
  unsampledMs: number
  samples: number
  idlePct: number
  programPct: number
  gcPct: number
  top: { name: string; where: string; selfMs: number; pct: number }[]
}

const SPECIAL = new Set(['(idle)', '(program)', '(garbage collector)', '(root)'])

/**
 * Self time per function of a V8 CPU profile: each sample owns the time until the next one (the last, until endTime). The time
 * before the first sample (timeDeltas[0], the profiler starting up: about 170 ms in a 3 s capture) belongs to no sample, so
 * the shares are over the sampled time, not endTime - startTime.
 */
export function summarizeProfile(profile: CpuProfile, topN = 15): ProfileSummary {
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  const byId = new Map(profile.nodes.map(n => [n.id, n]))
  const self = new Map<number, number>()
  let t = profile.startTime
  for (let i = 0; i < samples.length; i++) t += deltas[i] ?? 0
  const lastSampleAt = t
  let owned = 0
  for (let i = 0; i < samples.length; i++) {
    const us = Math.max(0, i + 1 < samples.length ? (deltas[i + 1] ?? 0) : profile.endTime - lastSampleAt)
    owned += us
    self.set(samples[i]!, (self.get(samples[i]!) ?? 0) + us)
  }
  const totalUs = Math.max(1, owned)
  const byKey = new Map<string, { name: string; where: string; us: number }>()
  let idle = 0, program = 0, gc = 0
  for (const [id, us] of self) {
    const cf = byId.get(id)?.callFrame
    const name = cf?.functionName || '(anonymous)'
    if (name === '(idle)') { idle += us; continue }
    if (name === '(program)') { program += us; continue }
    if (name === '(garbage collector)') { gc += us; continue }
    if (SPECIAL.has(name)) continue
    const file = (cf?.url ?? '').split(/[/\\]/).pop() || '(nativo)'
    const where = `${file}:${(cf?.lineNumber ?? -1) + 1}`
    const key = `${name}\u0000${where}`
    const r = byKey.get(key) ?? { name, where, us: 0 }
    r.us += us
    byKey.set(key, r)
  }
  const pct = (us: number): number => round(us / totalUs * 100)
  return {
    totalMs: round(owned / 1000),
    unsampledMs: samples.length ? round(Math.max(0, deltas[0] ?? 0) / 1000) : 0,
    samples: samples.length,
    idlePct: pct(idle),
    programPct: pct(program),
    gcPct: pct(gc),
    top: [...byKey.values()].sort((a, b) => b.us - a.us).slice(0, topN).map(r => ({ name: r.name, where: r.where, selfMs: round(r.us / 1000), pct: pct(r.us) })),
  }
}

// ---- main-thread metrics and CPU per process ----

export type Metrics = Record<string, number>

/** Busy and script % of the renderer main thread and style/layout rates between two Performance.getMetrics readings. */
export function metricsDelta(a: Metrics, b: Metrics): { seconds: number; busyPct: number; scriptPct: number; recalcStylePerS: number; layoutPerS: number } {
  const dt = (b.Timestamp ?? 0) - (a.Timestamp ?? 0)
  const d = (k: string): number => (b[k] ?? 0) - (a[k] ?? 0)
  if (!(dt > 0)) return { seconds: 0, busyPct: 0, scriptPct: 0, recalcStylePerS: 0, layoutPerS: 0 }
  return { seconds: round(dt, 2), busyPct: round(d('TaskDuration') / dt * 100), scriptPct: round(d('ScriptDuration') / dt * 100), recalcStylePerS: round(d('RecalcStyleCount') / dt), layoutPerS: round(d('LayoutCount') / dt) }
}

export interface ProcMetric { pid: number; type: string; name?: string; cpu: { cumulativeCPUUsage?: number; percentCPUUsage?: number } }

/** CPU of each process over `wallS` seconds, in % of one core, from two app.getAppMetrics() readings (highest first). */
export function cpuPerProcess(before: ProcMetric[], after: ProcMetric[], wallS: number): { pid: number; type: string; name?: string; pct: number }[] {
  const prev = new Map(before.map(p => [p.pid, p]))
  const out: { pid: number; type: string; name?: string; pct: number }[] = []
  for (const p of after) {
    const a = prev.get(p.pid)?.cpu.cumulativeCPUUsage
    const b = p.cpu.cumulativeCPUUsage
    const pct = typeof a === 'number' && typeof b === 'number' && wallS > 0 ? (b - a) / wallS * 100 : (p.cpu.percentCPUUsage ?? 0)
    out.push({ pid: p.pid, type: p.type, ...(p.name ? { name: p.name } : {}), pct: round(Math.max(0, pct)) })
  }
  return out.sort((x, y) => y.pct - x.pct)
}

// ---- the summary ----

export interface AnimationEntry { name: string; target: string; state: string; hidden: boolean; count: number }

export interface Summary {
  at: string
  seconds: number
  target: { pid: number; rendererPid: number; webContentsId: number; url: string }
  versions: { electron?: string; chrome?: string; app?: string }
  uptimeS: number
  window: { visible: boolean; minimized: boolean; focused: boolean }
  display?: { width: number; height: number; scale: number; refreshHz: number }
  /** Clean measure: Performance.getMetrics alone, no profiler and no tracing running. */
  mainThread: ReturnType<typeof metricsDelta>
  /** The same metrics around the CPU profile: the difference with `mainThread` is the profiler's own weight. */
  mainThreadWhileProfiling: ReturnType<typeof metricsDelta>
  /** Absent when the trace was too large to summarize (`traceSkipped` says why; the file stays). */
  trace?: Omit<TraceSummary, 'top'> & { refreshHz?: number }
  traceTop?: TraceSummary['top']
  traceSkipped?: string
  profile: ProfileSummary
  animations: { total: number; running: number; hiddenRunning: AnimationEntry[] }
  observers: Record<string, number | null>
  metrics: Record<string, number | undefined>
  cpu: ReturnType<typeof cpuPerProcess>
}

/** The summary as text for the person (Portuguese labels). */
export function formatSummary(s: Summary): string {
  const L: string[] = []
  const pad = (v: string | number, n: number): string => String(v).padStart(n)
  L.push(`Captura de ${s.at} · ${s.seconds} s por gravação · app pid ${s.target.pid}, janela (webContents ${s.target.webContentsId}) no renderer pid ${s.target.rendererPid}`)
  L.push(`Versões: electron ${s.versions.electron ?? '?'} · chrome ${s.versions.chrome ?? '?'} · app ${s.versions.app ?? '?'} · app no ar há ${Math.round(s.uptimeS / 60)} min`)
  L.push(`Janela: ${s.window.visible ? 'visível' : 'oculta'}${s.window.minimized ? ', minimizada' : ''}${s.window.focused ? ', com foco' : ', sem foco'}` +
    (s.display ? ` · tela ${s.display.width}x${s.display.height} @${s.display.scale}x, ${s.display.refreshHz} Hz` : ''))
  L.push('')
  const m = (x: Summary['mainThread']): string => `ocupada ${x.busyPct}% · script ${x.scriptPct}% · recálculos de estilo ${x.recalcStylePerS}/s · layouts ${x.layoutPerS}/s`
  L.push(`Thread principal do renderer, sem instrumentos (${s.mainThread.seconds} s): ${m(s.mainThread)}`)
  L.push(`Durante o perfil: ${m(s.mainThreadWhileProfiling)}`)
  if (s.trace && s.traceTop) {
    L.push(`Quadros principais ${s.trace.mainFramesPerS}/s (tela a ${s.display?.refreshHz ?? '?'} Hz) · UpdateLayoutTree ${s.trace.updateLayoutTreePerS}/s, com elementos ${s.trace.updateLayoutTreeWithElementsPerS}/s · ocupação no trace ${s.trace.busyPct}%`)
    L.push('')
    L.push('Eventos do trace por tempo próprio (thread principal do renderer):')
    L.push(`${pad('ms', 9)} ${pad('%', 6)} ${pad('vezes', 7)}  evento`)
    for (const t of s.traceTop) L.push(`${pad(t.selfMs.toFixed(1), 9)} ${pad(t.pct.toFixed(1), 6)} ${pad(t.count, 7)}  ${t.name}`)
    if (!s.traceTop.length) L.push('   (nenhum evento na thread principal do renderer)')
  } else {
    L.push(`Trace não resumido: ${s.traceSkipped ?? 'sem trace'}`)
  }
  L.push('')
  L.push(`Funções do perfil por tempo próprio, sobre ${s.profile.totalMs} ms amostrados (ocioso ${s.profile.idlePct}% · programa ${s.profile.programPct}% · coleta de lixo ${s.profile.gcPct}%):`)
  L.push(`${pad('ms', 9)} ${pad('%', 6)}  função  arquivo:linha`)
  for (const f of s.profile.top) L.push(`${pad(f.selfMs.toFixed(1), 9)} ${pad(f.pct.toFixed(1), 6)}  ${f.name}  ${f.where}`)
  if (!s.profile.top.length) L.push('   (nenhuma função com tempo próprio)')
  L.push('')
  L.push(`Animações: ${s.animations.total} no documento, ${s.animations.running} rodando, ${s.animations.hiddenRunning.reduce((n, a) => n + a.count, 0)} rodando em lugar oculto`)
  for (const a of s.animations.hiddenRunning) L.push(`   ${pad(a.count, 4)}  ${a.name} @ ${a.target}`)
  L.push(`Observadores vivos: ${Object.entries(s.observers).map(([k, v]) => `${k} ${v ?? '?'}`).join(' · ')}`)
  L.push(`Métricas: ${Object.entries(s.metrics).map(([k, v]) => `${k} ${v ?? '?'}`).join(' · ')}`)
  L.push('CPU por processo (% de um núcleo, durante a captura):')
  for (const p of s.cpu) L.push(`${pad(p.pct.toFixed(1), 9)}  ${p.type}${p.name ? ` (${p.name})` : ''} pid ${p.pid}`)
  return L.join('\n')
}

/** Past this size the trace is not summarized: one string of the whole file would throw or exhaust memory. */
export const TRACE_SUMMARY_MAX_BYTES = 300 * 1024 * 1024

/** Whether a trace file of `bytes` is summarized; when not, the line for the person says why (the file stays). */
export function traceSummaryDecision(bytes: number, maxBytes = TRACE_SUMMARY_MAX_BYTES): { summarize: true } | { summarize: false; reason: string } {
  if (bytes <= maxBytes) return { summarize: true }
  const mb = (n: number): string => (n / 1048576).toFixed(0)
  return { summarize: false, reason: `trace.json tem ${mb(bytes)} MB, acima do limite de ${mb(maxBytes)} MB para resumir; o arquivo ficou na pasta (abra no DevTools ou no Perfetto) e uma captura com menos --seconds cabe no resumo` }
}

/** Folder name of a capture: YYYYMMDD-HHmmss in local time. */
export function captureStamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
