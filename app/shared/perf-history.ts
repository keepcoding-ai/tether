// History of the last hours for the "Desempenho" screen (`perf:history`), pure rules: the lines the rulers persist in
// <home>/perf (tetherd.jsonl, app.jsonl, ptyd.jsonl, app-stalls.jsonl) become a memory series per owner, resampled to a bounded number of
// points, and the list of stalls with their culprit. The disk side lives in app/main/perf-history.ts.
// The daemon's incidents travel in its own lines; those of the main process and of the window are in app-stalls.jsonl.

export const HISTORY_DEFAULT_HOURS = 6
export const HISTORY_MAX_HOURS = 24
export const HISTORY_MAX_POINTS = 180
export const HISTORY_MAX_STALLS = 200
/** The screen only reads stalls from this long on: shorter ones are dropped before the cap, so they cannot crowd the long ones out. */
export const HISTORY_MIN_STALL_MS = 500
/** Panes that have a memory series: the biggest of the window. */
export const HISTORY_MAX_SLOTS = 20
/** The rulers write once a minute: a narrower point would only leave holes. */
const MIN_BUCKET_MS = 60_000

/** 'pages' is every renderer process that is not the app's main window (webviews, other windows). */
export const HISTORY_OWNERS = ['window', 'main', 'gpu', 'pages', 'utility', 'tetherd', 'ptyd'] as const
export type HistoryOwner = (typeof HISTORY_OWNERS)[number]
export type HistoryMemory = Partial<Record<HistoryOwner, number>>

/** 'lag': the loop was late; 'slow': a timed section; 'slow-io': a disk operation off the loop; 'key-echo': a slow key; 'debug-block': a requested block. */
/** The window's own: a long frame or task, a late timer, a frame never served, an unanswered heartbeat, a lost WebGL context. */
export type WindowStallKind = 'long-frame' | 'long-task' | 'timer-lag' | 'raf-stalled' | 'heartbeat-stall' | 'webgl-lost'
export type StallKind = 'loop-lag' | 'slow' | 'slow-io' | 'key-echo' | 'debug-block' | WindowStallKind
export type StallWhere = 'main' | 'window' | 'tetherd'

export interface HistoryStall {
  at: number
  kind: StallKind
  durationMs: number
  /** Process that had the stall. */
  where: StallWhere
  /** Label, section, disk operation or detail carried by the incident; null when it carries none (or, in 'loop-lag', one too short to explain it). */
  culprit: string | null
  /** 'slow' of an async step: the time includes waiting, the loop was not necessarily blocked. */
  wall?: boolean
  /** 'loop-lag': CPU the daemon used in that second and the whole machine's load (low cpu with a high load = starvation). */
  cpuMs?: number
  machinePct?: number
  /** 'key-echo' and 'webgl-lost': the pane; 'loop-lag': the pane that clearly caused it (absent in doubt). */
  slotId?: string
}

/** One point of the series: the start of its bucket and the peak MB of each owner that had data in it. */
export interface HistoryPoint {
  t: number
  mb: HistoryMemory
  /** Peak MB of each pane in the bucket, only the HISTORY_MAX_SLOTS biggest of the window. */
  slots?: Record<string, number>
}

export interface PerfHistory {
  from: number
  to: number
  bucketMs: number
  /** Oldest first; a bucket with no data has no point (the app or the daemon was not running). */
  points: HistoryPoint[]
  /** Stalls of HISTORY_MIN_STALL_MS or more, newest first, at most HISTORY_MAX_STALLS. */
  stalls: HistoryStall[]
  /** Those stalls in the window, including the ones past the cap. */
  stallCount: number
}

/** What is kept of one persisted line. */
export interface HistoryRecord { t: number; mb: HistoryMemory; slots?: Record<string, number>; stalls?: HistoryStall[] }

export type HistorySource = 'app' | 'tetherd' | 'ptyd' | 'stalls'

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

function appMemory(procs: unknown[]): HistoryMemory {
  const mb: HistoryMemory = {}
  for (const raw of procs) {
    const p = obj(raw)
    if (!p) continue
    // Private bytes where the platform reports them (Windows), else the working set.
    const size = num(p.privateMB) || num(p.workingSetMB)
    if (size === undefined) continue
    const owner: HistoryOwner = p.type === 'Browser' ? 'main' : p.type === 'GPU' ? 'gpu' : p.type === 'Tab' ? (p.view === 'window' ? 'window' : 'pages') : 'utility'
    mb[owner] = (mb[owner] ?? 0) + size
  }
  return mb
}

function stallOf(raw: unknown, where: 'main' | 'tetherd'): HistoryStall | undefined {
  const i = obj(raw)
  const at = num(i?.t)
  if (!i || at === undefined) return undefined
  const d = obj(i.data) ?? {}
  const base = { at, where }
  switch (i.kind) {
    case 'loop-lag': {
      const durationMs = num(d.maxMs)
      if (durationMs === undefined) return undefined
      // The label is the longest timed section of that second: it is the culprit only when it covers much of the delay.
      const labelMs = num(d.labelMs)
      const culprit = labelMs !== undefined && labelMs >= durationMs / 2 ? str(d.label) ?? null : null
      const s: HistoryStall = { ...base, kind: 'loop-lag', durationMs, culprit }
      const cpuMs = num(d.cpuMs)
      const machinePct = num(d.machinePct)
      if (cpuMs !== undefined) s.cpuMs = cpuMs
      if (machinePct !== undefined && machinePct >= 0) s.machinePct = machinePct
      const slotId = str(d.slotId)
      if (slotId) s.slotId = slotId
      return s
    }
    case 'slow': {
      const durationMs = num(d.ms)
      if (durationMs === undefined) return undefined
      return { ...base, kind: 'slow', durationMs, culprit: str(d.label) ?? null, ...(d.wall === true ? { wall: true } : {}) }
    }
    case 'slow-io': {
      const durationMs = num(d.ms)
      return durationMs === undefined ? undefined : { ...base, kind: 'slow-io', durationMs, culprit: str(d.op) ?? null }
    }
    case 'debug-block': {
      const durationMs = num(d.ms)
      return durationMs === undefined ? undefined : { ...base, kind: 'debug-block', durationMs, culprit: 'debug-block' }
    }
    case 'key-echo-app': // the app's own probe (main process)
    case 'key-echo': {
      const stamps = Array.isArray(d.t) ? d.t : []
      const first = num(stamps[0])
      const last = num(stamps.at(-1))
      if (first === undefined || last === undefined) return undefined
      const slotId = str(d.slotId)
      return { ...base, kind: 'key-echo', durationMs: Math.round(last - first), culprit: null, ...(slotId ? { slotId } : {}) }
    }
    default:
      return undefined // not a stall (store-fail, ...)
  }
}

const WINDOW_KINDS: readonly string[] = ['long-frame', 'long-task', 'timer-lag', 'raf-stalled', 'heartbeat-stall', 'webgl-lost'] satisfies WindowStallKind[]

/** A window incident ({at, kind, ms, detail}); one without duration is not a stall. */
function windowStallOf(raw: unknown): HistoryStall | undefined {
  const i = obj(raw)
  const at = num(i?.at)
  const durationMs = num(i?.ms)
  const kind = str(i?.kind)
  if (!i || at === undefined || durationMs === undefined || durationMs <= 0 || !kind || !WINDOW_KINDS.includes(kind)) return undefined
  const detail = str(i.detail) ?? null
  const s: HistoryStall = { at, kind: kind as WindowStallKind, durationMs, where: 'window', culprit: detail }
  if (kind === 'webgl-lost' && detail) s.slotId = detail
  return s
}

const found = (list: Array<HistoryStall | undefined>): HistoryStall[] => list.filter((s): s is HistoryStall => s !== undefined)

function slotMemory(raw: unknown): Record<string, number> | undefined {
  const entries = Object.entries(obj(raw) ?? {}).filter((e): e is [string, number] => num(e[1]) !== undefined)
  return entries.length ? Object.fromEntries(entries) : undefined
}

/** One line of a ruler file; undefined when it is corrupt or of an unknown shape. */
export function parseHistoryLine(source: HistorySource, line: string): HistoryRecord | undefined {
  let o: Obj | undefined
  try { o = obj(JSON.parse(line)) } catch { return undefined }
  const t = num(o?.t)
  if (!o || t === undefined) return undefined
  if (source === 'app') return Array.isArray(o.procs) ? { t, mb: appMemory(o.procs) } : undefined
  if (source === 'stalls') {
    const stalls = found([
      ...(Array.isArray(o.main) ? o.main.map((i) => stallOf(i, 'main')) : []),
      ...(Array.isArray(o.window) ? o.window.map(windowStallOf) : []),
    ])
    return { t, mb: {}, ...(stalls.length ? { stalls } : {}) }
  }
  const rss = num(obj(o.mem)?.rss)
  const record: HistoryRecord = { t, mb: rss === undefined ? {} : { [source]: rss } }
  if (source !== 'tetherd') return record
  const slots = slotMemory(o.slotMem)
  if (slots) record.slots = slots
  if (Array.isArray(o.incidents)) {
    const stalls = found(o.incidents.map((i) => stallOf(i, 'tetherd')))
    if (stalls.length) record.stalls = stalls
  }
  return record
}

/** The asked window in hours, clamped; anything that is not a positive number gives the default. */
export function historyHours(v: unknown): number {
  const h = num(v)
  return h === undefined || h <= 0 ? HISTORY_DEFAULT_HOURS : Math.min(h, HISTORY_MAX_HOURS)
}

/** Series and stalls of [now - hours, now]. */
export function buildPerfHistory(records: Iterable<HistoryRecord>, now: number, hours: number): PerfHistory {
  const from = now - hours * 3_600_000
  const bucketMs = Math.max(MIN_BUCKET_MS, Math.ceil((now - from) / HISTORY_MAX_POINTS))
  const count = Math.ceil((now - from) / bucketMs)
  const buckets = new Map<number, HistoryMemory>()
  const slotBuckets = new Map<number, Map<string, number>>()
  const slotPeaks = new Map<string, number>()
  const stalls: HistoryStall[] = []
  for (const r of records) {
    // A line carries the incidents of the minute before it, so they are filtered by their own time.
    for (const s of r.stalls ?? []) if (s.durationMs >= HISTORY_MIN_STALL_MS && s.at >= from && s.at <= now) stalls.push(s)
    if (r.t < from || r.t > now) continue
    const k = Math.min(count - 1, Math.floor((r.t - from) / bucketMs))
    let mb = buckets.get(k)
    for (const owner of HISTORY_OWNERS) {
      const v = r.mb[owner]
      if (v === undefined) continue
      if (!mb) buckets.set(k, mb = {})
      mb[owner] = Math.max(mb[owner] ?? 0, v) // the peak: an average would hide the spike
    }
    if (!r.slots) continue
    let slots = slotBuckets.get(k)
    if (!slots) slotBuckets.set(k, slots = new Map())
    for (const [id, v] of Object.entries(r.slots)) {
      slots.set(id, Math.max(slots.get(id) ?? 0, v))
      slotPeaks.set(id, Math.max(slotPeaks.get(id) ?? 0, v))
    }
  }
  stalls.sort((a, b) => b.at - a.at)
  const biggest = new Set([...slotPeaks].sort((a, b) => b[1] - a[1]).slice(0, HISTORY_MAX_SLOTS).map(([id]) => id))
  const points = [...new Set([...buckets.keys(), ...slotBuckets.keys()])].sort((a, b) => a - b).map((k) => {
    const point: HistoryPoint = { t: from + k * bucketMs, mb: buckets.get(k) ?? {} }
    const slots = [...slotBuckets.get(k) ?? []].filter(([id]) => biggest.has(id))
    if (slots.length) point.slots = Object.fromEntries(slots)
    return point
  })
  return { from, to: now, bucketMs, points, stalls: stalls.slice(0, HISTORY_MAX_STALLS), stallCount: stalls.length }
}
