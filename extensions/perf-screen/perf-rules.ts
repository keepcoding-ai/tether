// The "Desempenho" screen's pure rules. No DOM, no timers: the panel only paints what changed between two models.
//   - The screen itself (`buildScreen`): the history of the last hours (`perf:history`) and the slot list in; the numbers on
//     top, the chart, the parts of the tether, the freezes in plain words and the programs of the tabs out.
//   - "Detalhes técnicos" (`buildPerfModel`, `historyBands`): the bands over `perf:get`, built only while it is open.
import { formatMemory } from '../../app/renderer/sessions-rules.ts'
import type { PerfGet } from '../../app/shared/api.ts'
import type { PerfIncident, PerfLabelStat, PerfSnapshot } from '../../src/core/perf.ts'
import type { RendererIncident, RendererSummary } from '../../app/shared/perf-renderer.ts'
import { folderNameOf, slotIsLive } from '../../app/shared/agent-info.ts'
import { HISTORY_MIN_STALL_MS, type HistoryMemory, type HistoryOwner } from '../../app/shared/perf-history.ts'

/** How far back the screen reads the rulers (the `since` of `perf:get`). */
export const PERF_WINDOW_MS = 5 * 60_000
/** The polling period of the history and of the slot list while the screen is seen: both are measured about once a minute. */
export const HISTORY_POLL_MS = 30_000
/** The polling period of `perf:get`, only while "Detalhes técnicos" is open. */
export const PERF_POLL_MS = 3000
export const TOP_MEMORY = 5
export const TOP_LABELS = 25

export type Tone = 'ok' | 'warn' | 'bad'
export interface Cell { label: string; value: string; tone?: Tone }
export interface Table { head: string[]; rows: string[][]; empty: string }
export interface Band { id: 'summary' | 'renderer' | 'memory' | 'labels' | 'history' | 'waits'; title: string; cells: Cell[]; table?: Table }
export interface PerfModel {
  /** `waiting`: nothing answered yet; `ready`: an answer is on screen. */
  state: 'waiting' | 'ready'
  /** The tetherd did not answer (absent or too old): its numbers show "—". */
  daemonMissing: boolean
  bands: Band[]
}

/** The part of a slot the screen reads. */
export interface SlotLite { slotId: string; name?: string; title?: string; cwd?: string; status: string; memoryMB?: number; kind?: string; profileName?: string }

const DASH = '—'
const isLive = (s: SlotLite): boolean => slotIsLive(s as Parameters<typeof slotIsLive>[0])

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
  'slow-io': 'Disco lento', 'key-echo': 'Eco lento da tecla', 'debug-block': 'Travada de teste', 'raf-stalled': 'Pintura parada', 'webgl-lost': 'WebGL perdido', 'heartbeat-stall': 'Janela sem resposta',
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
      cell('Atraso de quadro (máx)', fmtMs(t.rafGapMax), lagTone(t.rafGapMax)),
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

/** What the tab of the slot shows. */
export const slotName = (s: SlotLite): string => s.name?.trim() || s.title?.trim() || (s.cwd ? folderNameOf(s.cwd) : '') || s.slotId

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
export const sameModel = <T>(a: T | null, b: T): boolean => a !== null && JSON.stringify(a) === JSON.stringify(b)

/** The poll runs only while the screen is alive and seen (its tab in front, the window showing). */
export const shouldPoll = (visible: boolean, disposed: boolean, windowVisible: boolean): boolean => visible && !disposed && windowVisible

// ---------- the screen ----------

/** A freeze is a stop of half a second or more. */
export const FREEZE_MS = HISTORY_MIN_STALL_MS
export const RANGES = [1, 6, 24] as const
export type RangeHours = (typeof RANGES)[number]
export const DEFAULT_RANGE: RangeHours = 6
export const FREEZES_SHOWN = 7
export const TABS_SHOWN = 5
/** The computer is "busy" from this machine load on, when the process itself used under a third of the time it was late. */
const BUSY_MACHINE_PCT = 85
const BUSY_CPU_SHARE = 1 / 3
/** How long after a stop the late loop may still be written (one sample), and how far apart a busy computer stops two processes. */
const SAME_FREEZE_MS = 1100
/** A part without a reading for this long had stopped; less is only a late line of the ruler. */
const HOLE_MS = 3 * 60_000
const MINUTE = 60_000

/** A stall as `perf:history` gives it. Kinds and processes this version does not know are welcome: they get a plain text. */
export interface StallLite {
  at: number
  kind: string
  durationMs: number
  where: string
  culprit: string | null
  wall?: boolean
  cpuMs?: number
  machinePct?: number
  /** The tab that caused it, when known; in 'key-echo', the tab whose key was slow. */
  slotId?: string
}
export interface HistoryLite {
  from: number
  to: number
  bucketMs: number
  points: ReadonlyArray<{ t: number; mb: HistoryMemory; slots?: Readonly<Record<string, number>> }>
  stalls: readonly StallLite[]
  stallCount: number
}

export type BandId = 'window' | 'service' | 'gpu' | 'rest'
/** The chart's bands, from the ground up. */
export const CHART_BANDS: ReadonlyArray<{ id: BandId; name: string }> = [
  { id: 'window', name: 'Janela' }, { id: 'service', name: 'Serviço do tether' }, { id: 'gpu', name: 'Placa de vídeo' }, { id: 'rest', name: 'Demais partes' },
]
interface PartSpec { owner: HistoryOwner; name: string; tech?: string; about: string; band: BandId }
const PARTS: readonly PartSpec[] = [
  { owner: 'window', name: 'Janela', about: 'tudo o que você vê: mesas, guias e terminais', band: 'window' },
  { owner: 'tetherd', name: 'Serviço do tether', tech: 'tetherd', about: 'cuida das guias, mesmo com a janela fechada', band: 'service' },
  { owner: 'gpu', name: 'Placa de vídeo', tech: 'GPU', about: 'desenha a janela', band: 'gpu' },
  { owner: 'main', name: 'Núcleo do app', about: 'abre a janela e fala com o sistema', band: 'rest' },
  { owner: 'ptyd', name: 'Terminais', tech: 'ptyd', about: 'mantém os terminais vivos', band: 'rest' },
  { owner: 'pages', name: 'Páginas abertas', about: 'guias do navegador e prévias', band: 'rest' },
  { owner: 'utility', name: 'Auxiliares', about: 'rede e outros serviços pequenos', band: 'rest' },
]
/** The parts one ruler file covers: if one of them was read at an instant, the others really were absent. */
const APP_OWNERS: readonly HistoryOwner[] = ['window', 'main', 'gpu', 'pages', 'utility']
const groupOf = (o: HistoryOwner): readonly HistoryOwner[] => (APP_OWNERS.includes(o) ? APP_OWNERS : [o])

// ---------- texts ----------
export const memText = (mb: number): string => formatMemory(mb) || '0 MB'
export const secsText = (ms: number): string => `${(ms / 1000).toFixed(1).replace('.', ',')} s`
const two = (n: number): string => String(n).padStart(2, '0')
export const clockText = (t: number): string => { const d = new Date(t); return `${two(d.getHours())}:${two(d.getMinutes())}` }
export const isYesterday = (t: number, now: number): boolean => new Date(t).toDateString() !== new Date(now).toDateString()
const whenText = (t: number, now: number): string => (isYesterday(t, now) ? 'ontem, ' : '') + clockText(t)
export function agoText(ms: number): string {
  const m = Math.floor(ms / MINUTE)
  if (m < 1) return 'agora mesmo'
  return m < 60 ? `há ${m} min` : `há ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}
const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)
const hoursText = (h: number): string => (h === 1 ? '1 hora' : `${h} horas`)
const deltaText = (now: number, before: number | null): string => {
  if (before === null) return DASH
  const d = Math.round(now) - Math.round(before)
  return d === 0 ? 'igual' : (d > 0 ? '+' : '−') + memText(Math.abs(d))
}

// ---------- who and why ----------
/** What each measured label means to who uses the app: the first prefix that matches wins. */
const CULPRITS: ReadonlyArray<readonly [prefix: string, text: string]> = [
  ['host:data', 'Muito texto chegando dos terminais'], ['pane:data', 'Muito texto chegando dos terminais'], ['pump', 'Muito texto chegando dos terminais'],
  ['host:exit', 'Um terminal se encerrou'],
  ['net:client-data', 'Muitos pedidos chegando da janela'],
  ['procs:data', 'Muito texto chegando dos processos de fundo'], ['procs:exit', 'Um processo de fundo se encerrou'],
  ['procs:memory', 'Medição da memória das guias'], ['timer:memory', 'Medição da memória das guias'],
  ['procs:', 'Cuidado dos processos de fundo'], ['req:proc-', 'Cuidado dos processos de fundo'],
  ['timer:ronda', 'Conferência das rondas dos agentes'], ['req:ronda', 'Conferência das rondas dos agentes'],
  ['timer:attention', 'Avisos de agentes esperando por você'],
  ['timer:background', 'Conferência dos trabalhos em segundo plano'],
  ['timer:pause', 'Pausa dos agentes'], ['req:pause', 'Pausa dos agentes'],
  ['timer:', 'Conferência das guias'],
  ['title:', 'Atualização dos nomes das guias'], ['watch:', 'Atualização dos nomes das guias'],
  ['store:', 'Gravação do estado das guias'], ['log', 'Gravação dos registros'],
  ['boot:', 'Abertura do serviço'],
  ['mcp:', 'Ferramentas usadas pelos agentes'], ['ext:', 'Trabalho de uma extensão'], ['req:ext-', 'Trabalho de uma extensão'],
  ['req:start', 'Abertura de uma guia'], ['req:create', 'Abertura de uma guia'], ['req:restart', 'Abertura de uma guia'], ['req:stop', 'Encerramento de uma guia'],
  ['req:session', 'Busca nas conversas'], ['req:context', 'Leitura de uma conversa'],
  ['req:', 'Um pedido da janela ou de um agente'],
  ['exec:stat', 'Leitura no disco'], ['exec:read', 'Leitura no disco'], ['exec:', 'Gravação no disco'],
]
export const culpritText = (label: string): string => CULPRITS.find(([p]) => label.startsWith(p))?.[1] ?? 'Outra atividade do tether'

/** The window's kinds already say what happened, with or without a label. */
const WINDOW_KINDS: Record<string, string> = {
  'long-frame': 'Demorou a desenhar a tela', 'long-task': 'Um trabalho longo segurou a tela', 'timer-lag': 'Ficou ocupada e se atrasou',
  'raf-stalled': 'Parou de desenhar', 'heartbeat-stall': 'Ficou sem responder', 'webgl-lost': 'Perdeu o desenho dos terminais',
}
const WHERE: Record<string, string> = { tetherd: 'Serviço do tether', main: 'Núcleo do app', window: 'Janela' }
export const BUSY = 'Computador ocupado'
export const UNKNOWN = 'Causa desconhecida'

const isBusy = (s: StallLite): boolean =>
  s.machinePct !== undefined && s.cpuMs !== undefined && s.machinePct >= BUSY_MACHINE_PCT && s.cpuMs < s.durationMs * BUSY_CPU_SHARE

/** `nameOf`: the name of a tab by its slot id; undefined when nobody remembers it. */
export type NameOf = (slotId: string) => string | undefined

export function explain(s: StallLite, nameOf: NameOf): { who: string; cause: string } {
  const where = WHERE[s.where] ?? 'Outra parte do tether'
  const tab = (): string => { const n = nameOf(s.slotId!); return n ? `guia “${n}”` : 'uma guia já fechada' }
  const by = s.slotId ? ` (${tab()})` : ''
  if (isBusy(s)) return { who: BUSY, cause: 'Outros programas usavam quase todo o processador' }
  if (s.kind === 'debug-block') return { who: where, cause: 'Travada de teste, pedida de propósito' }
  if (s.kind === 'key-echo') return { who: UNKNOWN, cause: s.slotId ? `Uma tecla demorou a aparecer (${tab()})` : 'Uma tecla demorou a aparecer' }
  if (s.where === 'window' && WINDOW_KINDS[s.kind]) {
    const known = s.culprit ? CULPRITS.find(([p]) => s.culprit!.startsWith(p))?.[1] : undefined
    return { who: where, cause: (known ?? WINDOW_KINDS[s.kind]!) + by }
  }
  if (s.culprit) return { who: where, cause: culpritText(s.culprit) + by }
  if (s.slotId) return { who: where, cause: `Trabalho de ${tab()}` }
  if (s.where === 'main') return { who: where, cause: 'A causa não foi identificada' }
  return { who: UNKNOWN, cause: 'A medição não apontou ninguém' }
}

/** Long, but nothing stopped: a step that waited (`wall`) or the disk working beside the loop. */
const isWait = (s: StallLite): boolean => s.wall === true || s.kind === 'slow-io'

/** Which measure of one stop speaks for it: a requested block says why, the late loop knows the computer's load, a late key only who suffered. */
const weight = (s: StallLite): number => (s.kind === 'debug-block' ? 3 : s.kind === 'loop-lag' ? 2 : s.kind === 'key-echo' ? 0 : 1)

/** When the stop happened. A requested block is written as it begins; every other measure, once the stop is over (or still going). */
const spanOf = (s: StallLite): readonly [from: number, to: number] => (s.kind === 'debug-block' ? [s.at, s.at + s.durationMs] : [s.at - s.durationMs, s.at])
const overlapMs = (a: StallLite, b: StallLite): number => Math.min(spanOf(a)[1], spanOf(b)[1]) - Math.max(spanOf(a)[0], spanOf(b)[0])

/** `s` measured the stop that `seen` measured. */
function sameStop(s: StallLite, seen: StallLite): boolean {
  if (s.where === seen.where) {
    if (overlapMs(s, seen) > 0) return true
    // The late loop is written at the next sample, so a short section may end just before the delay it seems to start at.
    const [lag, other] = s.kind === 'loop-lag' ? [s, seen] : [seen, s]
    const late = lag.at - spanOf(other)[1]
    return lag.kind === 'loop-lag' && other.kind !== 'loop-lag' && late >= 0 && late <= SAME_FREEZE_MS
  }
  // Between processes, only what one of them says about the other: the main's heartbeat blames the window when the main itself
  // stopped, and a key is late in one process because another one stopped.
  const echoOf = s.kind === 'key-echo' && seen.where !== 'window'
  const beatOf = s.kind === 'heartbeat-stall' && seen.where === 'main'
  return (echoOf || beatOf) && overlapMs(s, seen) >= s.durationMs / 2
}

/** The freezes of the period, newest first: half a second or more, one entry per stop even when several measures saw it. */
export function freezesOf(stalls: readonly StallLite[]): StallLite[] {
  const out: Array<{ s: StallLite; seen: StallLite[] }> = []
  // The measure that speaks for a stop comes first; each of the others joins one stop at most, so none chains two distinct ones.
  for (const s of stalls.filter(x => x.durationMs >= FREEZE_MS && !isWait(x)).sort((a, b) => weight(b) - weight(a) || a.at - b.at)) {
    let best: (typeof out)[number] | undefined
    let most = -Infinity
    for (const stop of out) {
      for (const m of stop.seen) {
        if (m.where !== stop.s.where || !sameStop(s, m) || overlapMs(s, m) <= most) continue
        best = stop
        most = overlapMs(s, m)
      }
    }
    if (!best) { out.push({ s, seen: [s] }); continue }
    best.seen.push(s)
    // The late key names the tab that suffered, not the one to blame.
    const slotId = best.s.slotId ?? (s.kind === 'key-echo' ? undefined : s.slotId)
    best.s = { ...best.s, durationMs: Math.max(best.s.durationMs, s.durationMs), culprit: best.s.culprit ?? s.culprit, ...(slotId ? { slotId } : {}) }
  }
  // A busy computer stops every process at once: one freeze, the longest.
  const one: StallLite[] = []
  for (const { s } of out.sort((a, b) => a.s.at - b.s.at)) {
    const i = isBusy(s) ? one.findLastIndex(p => isBusy(p) && p.where !== s.where && s.at - p.at <= SAME_FREEZE_MS) : -1
    if (i >= 0) { if (s.durationMs > one[i]!.durationMs) one[i] = s } else one.push(s)
  }
  return one.reverse()
}

// ---------- the memory series ----------
/** One instant of the chart: MB of each band. */
export type SeriesPoint = { t: number } & Record<BandId, number>
export const totalOf = (p: SeriesPoint): number => CHART_BANDS.reduce((s, b) => s + p[b.id], 0)
const holeOf = (h: HistoryLite): number => Math.max(HOLE_MS, 2 * h.bucketMs)

/** The history as evenly spaced instants: a short hole keeps the last reading, a long one is a part that was not running. */
export function seriesOf(h: HistoryLite): SeriesPoint[] {
  const count = Math.max(0, Math.ceil((h.to - h.from) / h.bucketMs))
  const reach = Math.floor(holeOf(h) / h.bucketMs)
  const out: SeriesPoint[] = Array.from({ length: count }, (_, k) => ({ t: h.from + k * h.bucketMs, window: 0, service: 0, gpu: 0, rest: 0 }))
  const known = h.points.map(p => ({ k: Math.round((p.t - h.from) / h.bucketMs), mb: p.mb }))
  for (const part of PARTS) {
    const mine = known.filter(p => p.mb[part.owner] !== undefined)
    mine.forEach((p, i) => {
      const next = mine[i + 1]?.k ?? count
      const end = next - p.k <= reach ? next : p.k + 1
      for (let k = Math.max(0, p.k); k < Math.min(end, count); k++) out[k]![part.band] += p.mb[part.owner]!
    })
  }
  return out
}

/** The parts at one end of the history (its last reading, or the first); null for a part whose ruler wrote nothing near it. */
function edge(h: HistoryLite, at: 'start' | 'end'): Record<HistoryOwner, number | null> {
  const hole = holeOf(h)
  const near = at === 'end' ? h.points.filter(p => h.to - p.t <= hole + h.bucketMs).reverse() : h.points.filter(p => p.t - h.from <= hole)
  const out = {} as Record<HistoryOwner, number | null>
  for (const { owner } of PARTS) {
    const p = near.find(x => groupOf(owner).some(o => x.mb[o] !== undefined))
    out[owner] = p ? p.mb[owner] ?? 0 : null
  }
  return out
}
const sumParts = (e: Record<HistoryOwner, number | null>): number => PARTS.reduce((s, p) => s + (e[p.owner] ?? 0), 0)

export interface Span { from: number; to: number; text: string }
/** Stretches of the chart that need a word: nothing was written yet, the window was closed, or the whole tether was. */
export function quietSpans(series: readonly SeriesPoint[], bucketMs: number): Span[] {
  const first = series.findIndex(p => totalOf(p) > 0)
  if (first < 0) return []
  const out: Span[] = []
  series.forEach((p, i) => {
    const text = i < first ? 'sem anotações' : totalOf(p) === 0 ? 'tether fechado' : p.window === 0 ? 'janela fechada' : ''
    if (!text) return
    const last = out.at(-1)
    if (last && last.text === text && last.to === p.t) last.to = p.t + bucketMs
    else out.push({ from: p.t, to: p.t + bucketMs, text })
  })
  return out
}

/** The axis: at most five lines, on round numbers. */
export function axisOf(peak: number): { top: number; step: number } {
  let step = 128
  while (peak / step > 4) step *= 2
  return { top: Math.max(1, Math.ceil(peak / step)) * step, step }
}

export interface ChartModel {
  from: number
  to: number
  hours: number
  series: SeriesPoint[]
  peak: number
  axis: { top: number; step: number }
  quiet: Span[]
  freezes: Array<{ at: number; ms: number; who: string }>
  aria: string
}

export interface PartRow { id: string; name: string; tech: string; about: string; band: BandId; now: string; delta: string; share: number }
export interface FreezeRow { id: string; day: string; time: string; duration: string; who: string; cause: string }
export interface TabRow { id: string; name: string; kind: string; now: string; delta: string }
export interface ScreenModel {
  /** 'empty': the rulers wrote nothing in the period yet. */
  state: 'waiting' | 'failed' | 'empty' | 'ready'
  top: { now: string; nowSub: string; who: string; whoSub: string; last: string; lastSub: string }
  chart: ChartModel | null
  deltaHead: string
  parts: PartRow[]
  freezeSub: string
  freezes: FreezeRow[]
  tabSub: string
  /** The history knows the memory of each tab: the list says how much it changed. */
  tabDelta: boolean
  tabs: TabRow[]
}

export interface ScreenInput {
  hours: number
  /** The history of the chosen period (null: no answer yet). */
  history: HistoryLite | null
  /** The history of the last hour, minute by minute: it says what "agora" is, whatever the period. */
  recent: HistoryLite | null
  slots: readonly SlotLite[] | null
  nameOf: NameOf
  kindName: (kind: string) => string
  now: number
  failed?: boolean
}

function tabRows(inp: ScreenInput, h: HistoryLite): { rows: TabRow[]; total: number; delta: boolean } {
  const withSlots = h.points.filter(p => p.slots)
  const first = withSlots[0]
  const start = first && first.t - h.from <= holeOf(h) ? first.slots! : undefined
  const lastPoint = inp.recent?.points.filter(p => p.slots).at(-1)
  const last = lastPoint && inp.recent!.to - lastPoint.t <= 2 * HOLE_MS ? lastPoint.slots! : {}
  const live = (inp.slots ?? []).filter(isLive).map(s => ({ s, mb: s.memoryMB ?? last[s.slotId] ?? 0 })).filter(x => x.mb > 0)
    .sort((a, b) => b.mb - a.mb || a.s.slotId.localeCompare(b.s.slotId))
  return {
    rows: live.map(({ s, mb }) => ({
      id: s.slotId, name: slotName(s), now: memText(mb),
      kind: s.kind === undefined ? '' : s.kind === 'shell' ? s.profileName ?? inp.kindName('shell') : inp.kindName(s.kind),
      delta: start ? deltaText(mb, start[s.slotId] ?? null) : '',
    })),
    total: live.reduce((sum, x) => sum + x.mb, 0), delta: start !== undefined,
  }
}

const NO_TOP: ScreenModel['top'] = { now: DASH, nowSub: '', who: DASH, whoSub: '', last: DASH, lastSub: '' }

export function buildScreen(inp: ScreenInput): ScreenModel {
  const h = inp.history
  // The clock of the texts moves by whole minutes, so two readings of the same minute are the same screen.
  const now = Math.floor(inp.now / MINUTE) * MINUTE
  const deltaHead = `em ${inp.hours} h`
  if (!h) return { state: inp.failed ? 'failed' : 'waiting', top: NO_TOP, chart: null, deltaHead, parts: [], freezeSub: '', freezes: [], tabSub: '', tabDelta: false, tabs: [] }

  const period = h.stallCount > h.stalls.length && h.stalls.length > 0 ? `desde ${whenText(Math.min(...h.stalls.map(s => s.at)), now)}`
    : inp.hours === 1 ? 'na última hora' : `nas últimas ${hoursText(inp.hours)}`
  const cut = period.startsWith('desde')
  const freezes = freezesOf(h.stalls).map(s => ({ s, ...explain(s, inp.nameOf) }))
  const byWho = new Map<string, number>()
  for (const f of freezes) byWho.set(f.who, (byWho.get(f.who) ?? 0) + 1)
  const freezeSub = freezes.length === 0 ? `Nenhuma de meio segundo ou mais ${period}.`
    : `${freezes.length} de meio segundo ou mais ${period}. ` + [...byWho].sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n}: ${k}`).join(' · ')

  const current = edge(inp.recent ?? h, 'end')
  const before = edge(h, 'start')
  const all = sumParts(current)
  const tabs = tabRows(inp, h)
  const top: ScreenModel['top'] = { ...NO_TOP }
  const f = freezes[0]
  top.last = f ? `${agoText(now - f.s.at)}, por ${secsText(f.s.durationMs)}` : 'Nenhuma'
  top.lastSub = f ? `${f.who}: ${lowerFirst(f.cause)}` : period

  const base = seriesOf(h)
  const known = base.filter(p => totalOf(p) > 0)
  let chart: ChartModel | null = null
  let parts: PartRow[] = []
  if (all > 0 || known.length > 0) {
    // The last bucket is still filling: "agora" takes its place.
    const end: SeriesPoint = { t: h.to, window: 0, service: 0, gpu: 0, rest: 0 }
    for (const p of PARTS) end[p.band] += current[p.owner] ?? 0
    const series = [...(base.length > 1 ? base.slice(0, -1) : base), end]
    let peak = 0
    series.forEach((p, i) => { if (totalOf(p) > totalOf(series[peak]!)) peak = i })
    const peakMB = totalOf(series[peak]!)
    const first = series.find(p => totalOf(p) > 0)!
    const startText = first.t - h.from <= holeOf(h) ? `há ${inp.hours} h` : `às ${whenText(first.t, now)}`
    const peakAt = peak === series.length - 1 ? 'agora' : whenText(series[peak]!.t, now)
    top.now = memText(all)
    top.nowSub = `${startText}: ${memText(totalOf(first))} · pico: ${memText(peakMB)}, ${peakAt}`
    chart = {
      from: h.from, to: h.to, hours: inp.hours, series, peak, axis: axisOf(peakMB), quiet: quietSpans(base, h.bucketMs),
      freezes: freezes.map(x => ({ at: x.s.at, ms: x.s.durationMs, who: x.who })),
      aria: `Memória do tether ${inp.hours === 1 ? 'na última hora' : `nas últimas ${hoursText(inp.hours)}`}: ${memText(totalOf(first))} no começo, pico de ${memText(peakMB)} (${peakAt}), ${memText(all)} agora. Use as setas para percorrer.`,
    }
    const biggest = Math.max(1, ...PARTS.map(p => current[p.owner] ?? 0))
    parts = PARTS.filter(p => (current[p.owner] ?? 0) > 0).map(p => {
      const v = current[p.owner]!
      return { id: p.owner, name: p.name, tech: p.tech ?? '', about: p.about, band: p.band, now: memText(v), delta: deltaText(v, before[p.owner]), share: Math.round(v / biggest * 1000) / 10 }
    })
    const lead = [...PARTS].sort((a, b) => (current[b.owner] ?? 0) - (current[a.owner] ?? 0))[0]!
    if (all > 0) { top.who = lead.name; top.whoSub = `${memText(current[lead.owner]!)}, ${Math.round(current[lead.owner]! / all * 100)}% do total` }
  }

  return {
    state: chart ? 'ready' : 'empty', top, chart, deltaHead, parts,
    freezeSub: cut ? `${freezeSub}${/[.]$/.test(freezeSub) ? '' : '.'} O histórico guarda só as mais recentes.` : freezeSub,
    freezes: freezes.map(({ s, who, cause }) => ({ id: `${s.at}:${s.where}:${s.kind}`, day: isYesterday(s.at, now) ? 'ontem' : '', time: clockText(s.at), duration: secsText(s.durationMs), who, cause })),
    tabSub: tabs.rows.length === 0 ? (inp.slots ? 'Nenhum programa medido agora.' : '')
      : `${memText(tabs.total)} agora, ${all > 0 ? `fora dos ${memText(all)} do tether` : 'fora da conta do tether'}: é o que os agentes e programas gastam.`,
    tabDelta: tabs.delta, tabs: tabs.rows,
  }
}

// ---------- "Detalhes técnicos": what comes from the history ----------
const MEMORY_ROWS = 6
export function historyBands(h: HistoryLite | null, chart: ChartModel | null, now: number): { memory: Band; waits: Band } {
  const rows: string[][] = []
  if (chart) {
    const at = [...new Set(Array.from({ length: MEMORY_ROWS + 1 }, (_, i) => Math.round((chart.series.length - 1) * (1 - i / MEMORY_ROWS))))]
    for (const i of at) {
      const p = chart.series[i]!
      const noted = totalOf(p) > 0
      rows.push([i === chart.series.length - 1 ? 'agora' : whenText(p.t, now), ...CHART_BANDS.map(b => (noted ? memText(p[b.id]) : DASH)), noted ? memText(totalOf(p)) : 'sem anotações'])
    }
  }
  const tally = new Map<string, { n: number; max: number }>()
  for (const s of h?.stalls ?? []) {
    if (!isWait(s) || s.durationMs < FREEZE_MS) continue
    const text = s.kind === 'slow-io' ? culpritText(`exec:${s.culprit ?? ''}`) : s.culprit ? culpritText(s.culprit) : 'Outra atividade do tether'
    const st = tally.get(text) ?? { n: 0, max: 0 }
    st.n++; st.max = Math.max(st.max, s.durationMs)
    tally.set(text, st)
  }
  return {
    memory: { id: 'history', title: 'Memória no período', cells: [], table: { head: ['Hora', ...CHART_BANDS.map(b => b.name), 'Total'], rows, empty: 'Nada anotado no período.' } },
    waits: {
      id: 'waits', title: 'Esperas longas que não travaram nada', cells: [],
      table: { head: ['O quê', 'Vezes', 'Máx'], rows: [...tally].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).map(([t, st]) => [t, count(st.n), fmtMs(st.max)]), empty: 'Nenhuma no período.' },
    },
  }
}
