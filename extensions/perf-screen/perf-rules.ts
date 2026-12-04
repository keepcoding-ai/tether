// The "Desempenho" screen's pure rules: the `perf:get` answer and the slot list in, the model of the screen out (four bands:
// Resumo, Renderer, Memória, Rótulos). No DOM, no timers: the panel only paints what changed between two models.
import { formatMemory } from '../../app/renderer/sessions-rules.ts'
import type { PerfGet } from '../../app/shared/api.ts'
import type { PerfIncident, PerfLabelStat, PerfSnapshot } from '../../src/core/perf.ts'
import type { RendererIncident, RendererSummary } from '../../app/shared/perf-renderer.ts'

/** How far back the screen reads the rulers (the `since` of `perf:get`). */
export const PERF_WINDOW_MS = 5 * 60_000
/** The polling period while the screen is visible. */
export const PERF_POLL_MS = 3000
/** The slot list (memory per session) is asked every this many polls: it changes slowly (sampled about every 30 s). */
export const SLOTS_EVERY_POLLS = 3
export const TOP_MEMORY = 5
export const TOP_LABELS = 25

export type Tone = 'ok' | 'warn' | 'bad'
export interface Cell { label: string; value: string; tone?: Tone }
export interface Table { head: string[]; rows: string[][]; empty: string }
export interface Band { id: 'summary' | 'renderer' | 'memory' | 'labels'; title: string; cells: Cell[]; table?: Table }
export interface PerfModel {
  /** `waiting`: nothing answered yet; `ready`: an answer is on screen. */
  state: 'waiting' | 'ready'
  /** The tetherd did not answer (absent or too old): its numbers show "—". */
  daemonMissing: boolean
  bands: Band[]
}

/** The part of a slot the screen reads. */
export interface SlotLite { slotId: string; name?: string; title?: string; status: string; memoryMB?: number }

const DASH = '—'
const isLive = (s: SlotLite): boolean => s.status === 'running' || s.status === 'starting' || s.status === 'queued'

/** "3,2 ms", "48 ms", "1,2 s"; "—" when there is no number. */
export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return DASH
  if (ms >= 1000) return `${(ms / 1000).toFixed(1).replace('.', ',')} s`
  if (ms >= 10) return `${Math.round(ms)} ms`
  return `${(Math.round(ms * 10) / 10).toFixed(1).replace('.', ',')} ms`
}

const count = (n: number): string => String(n)

/** A lag is fine under 50 ms, worth a look under 200, bad beyond (the incident thresholds of the ruler are 100 and 200). */
export function lagTone(ms: number | null | undefined): Tone | undefined {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return undefined
  return ms >= 200 ? 'bad' : ms >= 50 ? 'warn' : 'ok'
}
const cell = (label: string, value: string, tone?: Tone): Cell => (tone ? { label, value, tone } : { label, value })

export interface LoopStats { last: number | null; max: number | null; p99: number | null }
/** The loop delay of one ruler: the last sample's max, the worst max and the worst p99 of the window. */
export function loopStats(snap: PerfSnapshot | null | undefined): LoopStats {
  const s = snap?.samples ?? []
  if (s.length === 0) return { last: null, max: null, p99: null }
  let max = 0
  let p99 = 0
  for (const x of s) { if (x.maxMs > max) max = x.maxMs; if (x.p99Ms > p99) p99 = x.p99Ms }
  return { last: s[s.length - 1]!.maxMs, max, p99 }
}

const INCIDENT_NAMES: Record<string, string> = {
  'loop-lag': 'Laço atrasado', slow: 'Seção lenta', 'key-echo-app': 'Eco lento da tecla',
  'long-frame': 'Quadro longo', 'long-task': 'Tarefa longa', 'timer-lag': 'Atraso de timer',
  'raf-stalled': 'Pintura parada', 'webgl-lost': 'WebGL perdido', 'heartbeat-stall': 'Janela sem resposta',
}
const incidentName = (kind: string): string => INCIDENT_NAMES[kind] ?? kind

/** Incidents of the window by origin and kind, the most frequent first. */
export function incidentRows(get: PerfGet, since: number): string[][] {
  const tally = new Map<string, number>()
  const add = (origin: string, kind: string): void => { const k = `${origin}\t${kind}`; tally.set(k, (tally.get(k) ?? 0) + 1) }
  for (const i of get.main.incidents as PerfIncident[]) if (i.t >= since) add('main', i.kind)
  for (const i of (get.daemon?.incidents ?? []) as PerfIncident[]) if (i.t >= since) add('tetherd', i.kind)
  for (const i of (get.renderer?.incidents ?? []) as RendererIncident[]) if (i.at >= since) add('janela', i.kind)
  return [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => {
    const [origin, kind] = k.split('\t') as [string, string]
    return [origin, incidentName(kind), count(n)]
  })
}

function summaryBand(get: PerfGet, since: number): Band {
  const d = loopStats(get.daemon)
  const m = loopStats(get.main)
  const hb = get.renderer?.heartbeat
  return {
    id: 'summary', title: 'Resumo',
    cells: [
      cell('Laço do tetherd: último', fmtMs(d.last), lagTone(d.last)),
      cell('Laço do tetherd: máx', fmtMs(d.max), lagTone(d.max)),
      cell('Laço do tetherd: p99', fmtMs(d.p99), lagTone(d.p99)),
      cell('Laço do main: máx', fmtMs(m.max), lagTone(m.max)),
      cell('Ida e volta ao tetherd', fmtMs(get.daemonRttMs), lagTone(get.daemonRttMs)),
      cell('Janela: batimento', fmtMs(hb?.lastMs), lagTone(hb?.lastMs)),
      cell('Janela: batimento máx', fmtMs(hb?.maxMs), lagTone(hb?.maxMs)),
      cell('Janela: batimentos perdidos', hb ? count(hb.missed) : DASH, hb && hb.missed > 0 ? 'warn' : undefined),
    ],
    table: { head: ['Onde', 'Incidente', 'Vezes'], rows: incidentRows(get, since), empty: 'Nenhum incidente nos últimos 5 min.' },
  }
}

/** Sums of the renderer's summaries inside the window. */
export function rendererTotals(list: readonly RendererSummary[], since: number): { longCount: number; longMax: number; rafGapMax: number; timerLagMax: number; keys: number; keyAvg: number | null; keyMax: number } {
  let longCount = 0, longMax = 0, rafGapMax = 0, timerLagMax = 0, keys = 0, keySum = 0, keyMax = 0
  for (const s of list) {
    if (s.at < since) continue
    longCount += s.longFrames.count
    longMax = Math.max(longMax, s.longFrames.maxMs)
    rafGapMax = Math.max(rafGapMax, s.rafGapMaxMs)
    timerLagMax = Math.max(timerLagMax, s.timerLagMaxMs)
    keys += s.input.count; keySum += s.input.sumMs; keyMax = Math.max(keyMax, s.input.maxMs)
  }
  return { longCount, longMax, rafGapMax, timerLagMax, keys, keyAvg: keys ? keySum / keys : null, keyMax }
}

function rendererBand(get: PerfGet, since: number): Band {
  const r = get.renderer
  const t = rendererTotals(r?.summaries ?? [], since)
  const echo = r?.echo.renderer?.byKind
  const echoCell = (label: string, st: { count: number; sumMs: number; maxMs: number } | undefined): Cell =>
    st && st.count > 0 ? cell(label, `${fmtMs(st.sumMs / st.count)} (máx ${fmtMs(st.maxMs)}, ${st.count}×)`, lagTone(st.sumMs / st.count)) : cell(label, DASH)
  return {
    id: 'renderer', title: 'Renderer',
    cells: !r ? [] : [
      cell('Quadros longos', count(t.longCount), t.longCount > 0 ? 'warn' : 'ok'),
      cell('Quadro mais longo', t.longCount > 0 || t.longMax > 0 ? fmtMs(t.longMax) : DASH, lagTone(t.longMax)),
      cell('Intervalo entre quadros (máx)', fmtMs(t.rafGapMax), lagTone(t.rafGapMax)),
      cell('Atraso de timer (máx)', fmtMs(t.timerLagMax), lagTone(t.timerLagMax)),
      echoCell('Eco tecla→dado, shell', echo?.shell),
      echoCell('Eco tecla→dado, agente', echo?.agent),
      t.keys > 0 ? cell('Tecla→pintura', `${fmtMs(t.keyAvg)} (máx ${fmtMs(t.keyMax)}, ${t.keys}×)`, lagTone(t.keyAvg)) : cell('Tecla→pintura', DASH),
    ],
  }
}

/** The live sessions by memory, the heaviest first (only the ones measured). */
export function topMemory(slots: readonly SlotLite[], n: number = TOP_MEMORY): SlotLite[] {
  return slots.filter(s => isLive(s) && (s.memoryMB ?? 0) > 0).sort((a, b) => (b.memoryMB ?? 0) - (a.memoryMB ?? 0) || a.slotId.localeCompare(b.slotId)).slice(0, n)
}

const slotName = (s: SlotLite): string => s.name?.trim() || s.title?.trim() || s.slotId

function memoryBand(slots: readonly SlotLite[] | null): Band {
  if (!slots) return { id: 'memory', title: 'Memória', cells: [] }
  const live = slots.filter(isLive)
  const total = live.reduce((sum, s) => sum + (s.memoryMB ?? 0), 0)
  return {
    id: 'memory', title: 'Memória',
    cells: [
      cell('Sessões vivas', `${live.length} de ${slots.length}`),
      cell('Memória das sessões vivas', formatMemory(total) || DASH),
    ],
    table: { head: ['Guia', 'Memória'], rows: topMemory(slots).map(s => [slotName(s), formatMemory(s.memoryMB)]), empty: 'Nenhuma sessão medida ainda.' },
  }
}

/** Labels of both rulers by total time, the costliest first. */
export function labelRows(get: PerfGet, n: number = TOP_LABELS): string[][] {
  const all: { origin: string; name: string; st: PerfLabelStat }[] = []
  for (const [name, st] of Object.entries(get.main.labels ?? {})) all.push({ origin: 'main', name, st })
  for (const [name, st] of Object.entries(get.daemon?.labels ?? {})) all.push({ origin: 'tetherd', name, st })
  all.sort((a, b) => b.st.totalMs - a.st.totalMs || a.name.localeCompare(b.name))
  return all.slice(0, n).map(({ origin, name, st }) => [name, origin, count(st.n), fmtMs(st.totalMs), fmtMs(st.n ? st.totalMs / st.n : null), fmtMs(st.maxMs)])
}

function labelsBand(get: PerfGet): Band {
  return { id: 'labels', title: 'Rótulos', cells: [], table: { head: ['Rótulo', 'Onde', 'Vezes', 'Total', 'Médio', 'Máx'], rows: labelRows(get), empty: 'Nenhum rótulo medido ainda.' } }
}

/** The whole screen from one `perf:get` answer (null: none yet) and the slot list (null: not read yet). */
export function buildPerfModel(get: PerfGet | null, slots: readonly SlotLite[] | null, now: number): PerfModel {
  if (!get) return { state: 'waiting', daemonMissing: false, bands: [memoryBand(slots)] }
  const since = now - PERF_WINDOW_MS
  return {
    state: 'ready',
    daemonMissing: get.daemon === null,
    bands: [summaryBand(get, since), rendererBand(get, since), memoryBand(slots), labelsBand(get)],
  }
}

/** Two models are the same screen: nothing to repaint. */
export const sameModel = (a: PerfModel | null, b: PerfModel): boolean => a !== null && JSON.stringify(a) === JSON.stringify(b)

/** The poll runs only while the screen is alive and seen (its tab in front, the window showing). */
export const shouldPoll = (visible: boolean, disposed: boolean, windowVisible: boolean): boolean => visible && !disposed && windowVisible
