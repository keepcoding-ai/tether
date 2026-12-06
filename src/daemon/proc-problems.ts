// The problems of the background processes that no agent solves alone (modelo das pranchetas de gestão, item 6): two processes
// that want the same port, and the machine short of memory. Detected from facts tetherd already has (each process' declared
// ports probed, how its last runs ended, its memory sample, the machine's free memory), in one sweep over the board; never a
// timer per process. What the tether does with one:
//   - the owners first: a problem whose processes have an agent behind them goes to those agents (a notice) and comes back to
//     the person only if it is still there after 10 min ("virou pedido"); one with no agent behind it is hers at once;
//   - for her, the problem and its state, what each side needs, the options each with its consequence and one recommended,
//     Aplicar and Adiar 1 h, and the timeline (the failure, the agent's retries, the notice to the owners, the request);
//   - "Deixar os agentes resolverem" is always an option: the owners are told again and she hears back in 10 min if not solved.
// The book (ProblemBook) keeps only what the person or the tether did about each problem; the facts are read again at each
// sweep. No IO here: the unit tests run these as they are; proc-manager.ts feeds the facts and carries out the acts.

export type ProblemKind = 'port' | 'memory'
export type ProblemState = 'waiting-you' | 'with-agents' | 'snoozed' | 'resolved'
export type ProblemOptionId = 'move' | 'stop-holder' | 'stop-idle' | 'ask-owner' | 'agents'

/** One side of a problem: a process, who looks after it, and what it needs. */
export interface ProblemSide { proc: string; slotId?: string; who: string; needs: string }
export interface ProblemOption { id: ProblemOptionId; label: string; consequence: string; recommended?: true }
export interface ProblemStep { at: string; text: string; sub?: string }

/** A problem as the app shows it (the wire's `proc-problems`). */
export interface ProcProblem {
  /** 'port:8605', 'memory'. */
  id: string
  kind: ProblemKind
  /** 'A porta 8605 está em conflito'. */
  title: string
  /** One sentence on who wants what since when. */
  text: string
  state: ProblemState
  /** 'esperando você', 'com os agentes até 16:34', 'adiado até 17:20', 'resolvido'. */
  stateText: string
  /** The processes it is about; the first carries it (its row's badge, the detail that opens it). */
  procs: string[]
  sides: ProblemSide[]
  /** Empty once resolved. */
  options: ProblemOption[]
  timeline: ProblemStep[]
  /** What the person chose, once applied ('Parar hold e religar late'). */
  resolution?: string
}

/** What a sweep needs of each process (proc-manager.ts builds it from the card, the events and the last state). */
export interface ProblemProc {
  name: string
  live: boolean
  ports: readonly { port: number; listening: boolean }[]
  /** The last time a run of it ended by itself with an error, or failed to start (ms). */
  failedAt?: number
  failCode?: number
  /** How many runs ended so in the last hour. */
  failures: number
  /** Started at (ms), while live. */
  startedAt?: number
  memoryMB?: number
  /** The agent's panel behind it, when one is alive: whom the tether tells. */
  slotId?: string
  /** Who looks after it, as the person reads it ('soul-context', 'você'). */
  owner: string
  purpose?: string
  /** The live run's lease end (ms). */
  leaseUntil?: number
  /** Someone declared a use of it now. */
  inUse: boolean
}

export interface SystemMemory { freeMB: number; totalMB: number }

/** A problem as a sweep finds it: the facts only. */
export interface Detected {
  id: string
  kind: ProblemKind
  procs: string[]
  port?: number
  /** port: the process that cannot listen (the later one) and the one that holds the port. */
  late?: string
  holder?: string
  /** memory: the machine's numbers and the process that holds the most and nobody declared a use of (if any). */
  memory?: SystemMemory
  idle?: string
}

/** How long the agents have before a problem becomes the person's. */
export const AGENTS_MS = 10 * 60_000
/** "Adiar 1 h". */
export const SNOOZE_MS = 60 * 60_000
/** A resolved problem stays in the book (its detail still says what was done) for this long. */
export const RESOLVED_KEEP_MS = 60 * 60_000
/** A failure older than this is history, not a conflict now. */
export const FAILURE_WINDOW_MS = 24 * 60 * 60_000
/** Low memory: less than this share of the machine free, and less than LOW_MEMORY_MB_MIN... whichever is larger. */
export const LOW_MEMORY_SHARE = 0.08
export const LOW_MEMORY_MB_MIN = 1024
/** How many processes the memory problem names as sides. */
const MEMORY_SIDES = 2

export const isLowMemory = (m: SystemMemory): boolean => m.totalMB > 0 && m.freeMB < Math.max(LOW_MEMORY_MB_MIN, m.totalMB * LOW_MEMORY_SHARE)

const hhmm = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const iso = (ms: number): string => new Date(ms).toISOString()
/** '310 MB', '1,6 GB'. */
export function mbText(mb: number): string {
  if (mb < 1024) return `${Math.round(mb)} MB`
  return `${(mb / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`
}

/**
 * The problems the facts show now. Port: a process that is down after ending by itself (or failing to start) in the last day,
 * whose declared port is listening and declared by a live process of the board: the later one cannot have it. Memory: the
 * machine is short (isLowMemory) and some process of the board runs (something can be done about it).
 */
export function detectProblems(procs: readonly ProblemProc[], sys: SystemMemory | undefined, now: number): Detected[] {
  const out: Detected[] = []
  const holders = new Map<number, ProblemProc>()
  for (const p of procs) if (p.live) for (const x of p.ports) if (x.listening && !holders.has(x.port)) holders.set(x.port, p)
  const taken = new Set<number>()
  for (const p of procs) {
    if (p.live || p.failedAt === undefined || now - p.failedAt > FAILURE_WINDOW_MS) continue
    for (const x of p.ports) {
      const h = holders.get(x.port)
      if (!h || !x.listening || h.name === p.name || taken.has(x.port)) continue
      taken.add(x.port)
      out.push({ id: `port:${x.port}`, kind: 'port', procs: [p.name, h.name], port: x.port, late: p.name, holder: h.name })
    }
  }
  if (sys && isLowMemory(sys)) {
    const live = procs.filter(p => p.live && (p.memoryMB ?? 0) > 0).sort((a, b) => (b.memoryMB ?? 0) - (a.memoryMB ?? 0))
    if (live.length) {
      const idle = live.find(p => !p.inUse)
      const named = [...(idle ? [idle] : []), ...live.filter(p => p !== idle)].slice(0, MEMORY_SIDES)
      out.push({ id: 'memory', kind: 'memory', procs: named.map(p => p.name), memory: sys, ...(idle ? { idle: idle.name } : {}) })
    }
  }
  return out
}

/** What the manager carries out for an applied option: stop and start processes, and the notices to the agents. */
export interface ActPlan {
  stop?: { name: string; reason: string }
  start?: string
  notices: { slotId: string; text: string }[]
}

interface Entry {
  d: Detected
  detectedAt: number
  /** When the owners were told, and until when they have to solve it. */
  waitUntil?: number
  snoozedUntil?: number
  resolvedAt?: number
  resolution?: string
  /** An option that stops or starts something was applied: the next sweep that still sees the problem reopens it. */
  appliedAt?: number
  /** port: a free port the later one can take (found by the manager). */
  freePort?: number
  steps: ProblemStep[]
}

/** After an applied stop, how long a problem may still be seen before it counts as not solved (the port's release, a start). */
const APPLY_GRACE_MS = 30_000

export class ProblemBook {
  private readonly entries = new Map<string, Entry>()

  /** The port problems that still need a free port looked up (the manager probes and calls setFreePort). */
  needFreePort(): { id: string; port: number }[] {
    const out: { id: string; port: number }[] = []
    for (const [id, e] of this.entries) if (e.d.kind === 'port' && e.freePort === undefined && e.resolvedAt === undefined && e.d.port) out.push({ id, port: e.d.port })
    return out
  }
  setFreePort(id: string, port: number): void { const e = this.entries.get(id); if (e) e.freePort = port }

  /**
   * One sweep: new problems open (told to the owners, or the person's at once), the agents' time and the snooze run out, the
   * problems no longer seen are resolved, the old resolved ones go. Returns the notices to leave.
   */
  sweep(detected: readonly Detected[], procs: ReadonlyMap<string, ProblemProc>, now: number): { slotId: string; text: string }[] {
    const notices: { slotId: string; text: string }[] = []
    const seen = new Set<string>()
    for (const d of detected) {
      seen.add(d.id)
      let e = this.entries.get(d.id)
      if (e?.resolvedAt !== undefined) { this.entries.delete(d.id); e = undefined }
      if (!e) {
        e = { d, detectedAt: now, steps: firstSteps(d, procs, now) }
        this.entries.set(d.id, e)
        const owners = ownerSlots(d, procs)
        if (owners.length) {
          e.waitUntil = now + AGENTS_MS
          e.steps.push({ at: iso(now), text: owners.length > 1 ? 'O tether avisou os donos' : 'O tether avisou o dono', sub: `${ownerNames(d, procs)} · volta a você em 10 min` })
          for (const slotId of owners) notices.push({ slotId, text: agentsText(d, procs) })
        } else e.steps.push({ at: iso(now), text: 'Virou pedido para você', sub: 'nenhum agente cuida destes processos' })
        continue
      }
      e.d = d
      if (e.waitUntil !== undefined && now >= e.waitUntil) {
        e.waitUntil = undefined
        e.steps.push({ at: iso(now), text: 'Virou pedido para você', sub: 'os agentes não resolveram em 10 min' })
      }
      if (e.snoozedUntil !== undefined && now >= e.snoozedUntil) {
        e.snoozedUntil = undefined
        e.steps.push({ at: iso(now), text: 'Voltou do adiamento' })
      }
      if (e.appliedAt !== undefined && now - e.appliedAt >= APPLY_GRACE_MS) {
        e.appliedAt = undefined
        e.steps.push({ at: iso(now), text: 'A opção aplicada não resolveu', ...(e.resolution ? { sub: e.resolution } : {}) })
        e.resolution = undefined
      }
    }
    for (const [id, e] of this.entries) {
      if (seen.has(id)) continue
      if (e.resolvedAt === undefined) {
        e.resolvedAt = now
        e.waitUntil = undefined
        e.snoozedUntil = undefined
        e.appliedAt = undefined
        e.steps.push({ at: iso(now), text: 'Resolvido', sub: e.resolution ?? 'o conflito sumiu' })
      } else if (now - e.resolvedAt > RESOLVED_KEEP_MS) this.entries.delete(id)
    }
    return notices
  }

  /** The next moment a sweep changes something by the clock alone (the agents' time, a snooze, an apply's grace, a purge). */
  nextDeadline(): number | undefined {
    let min: number | undefined
    const at = (t: number | undefined): void => { if (t !== undefined && (min === undefined || t < min)) min = t }
    for (const e of this.entries.values()) {
      at(e.waitUntil); at(e.snoozedUntil)
      if (e.appliedAt !== undefined) at(e.appliedAt + APPLY_GRACE_MS)
      if (e.resolvedAt !== undefined) at(e.resolvedAt + RESOLVED_KEEP_MS + 1)
    }
    return min
  }

  /** "Adiar 1 h". */
  snooze(id: string, now: number): boolean {
    const e = this.entries.get(id)
    if (!e || e.resolvedAt !== undefined) return false
    e.snoozedUntil = now + SNOOZE_MS
    e.steps.push({ at: iso(now), text: 'Você adiou', sub: `volta às ${hhmm(e.snoozedUntil)}` })
    return true
  }

  /** The person applied an option: the book records it and says what to carry out. Undefined: no such problem or option. */
  apply(id: string, option: ProblemOptionId, procs: ReadonlyMap<string, ProblemProc>, now: number): ActPlan | undefined {
    const e = this.entries.get(id)
    if (!e || e.resolvedAt !== undefined) return undefined
    const opt = optionsOf(e, procs).find(o => o.id === option)
    if (!opt) return undefined
    const d = e.d
    const plan: ActPlan = { notices: [] }
    const tell = (name: string | undefined, text: string): void => { const s = name ? procs.get(name)?.slotId : undefined; if (s && !plan.notices.some(n => n.slotId === s)) plan.notices.push({ slotId: s, text }) }
    e.snoozedUntil = undefined
    e.resolution = opt.label
    if (option === 'move') {
      tell(d.late, `a pessoa pediu: mude ${d.late} para a porta ${e.freePort} (a ${d.port} é de ${d.holder}) e religue (tether proc start ${d.late} --port ${e.freePort} -- …).`)
      e.waitUntil = now + AGENTS_MS
    } else if (option === 'stop-holder') {
      plan.stop = { name: d.holder!, reason: `liberar a porta ${d.port} para ${d.late} (decisão da pessoa)` }
      plan.start = d.late
      tell(d.holder, `a pessoa parou ${d.holder} para liberar a porta ${d.port} para ${d.late}; religue em outra porta se ainda precisar.`)
      e.appliedAt = now
    } else if (option === 'stop-idle') {
      plan.stop = { name: d.idle!, reason: 'memória baixa: parado pela pessoa' }
      tell(d.idle, `a memória da máquina está baixa e a pessoa parou ${d.idle}; religue quando precisar de verdade.`)
      e.appliedAt = now
    } else if (option === 'ask-owner') {
      tell(d.idle ?? d.procs[0], `a memória da máquina está baixa (${d.memory ? mbText(d.memory.freeMB) : '?'} livres): a pessoa pede que você pare o que não usa agora.`)
      e.waitUntil = now + AGENTS_MS
    } else {
      for (const name of d.procs) tell(name, agentsText(d, procs))
      e.waitUntil = now + AGENTS_MS
    }
    e.steps.push({ at: iso(now), text: `Você aplicou: ${opt.label}`, ...(e.waitUntil !== undefined && e.appliedAt === undefined ? { sub: 'volta a você em 10 min se não resolverem' } : {}) })
    return plan
  }

  /** Every problem in the book, as the app shows it. */
  view(procs: ReadonlyMap<string, ProblemProc>, now: number): ProcProblem[] {
    const out: ProcProblem[] = []
    for (const [id, e] of this.entries) {
      const d = e.d
      const state: ProblemState = e.resolvedAt !== undefined ? 'resolved'
        : e.snoozedUntil !== undefined && e.snoozedUntil > now ? 'snoozed'
          : (e.waitUntil !== undefined && e.waitUntil > now) || e.appliedAt !== undefined ? 'with-agents' : 'waiting-you'
      const stateText = state === 'resolved' ? 'resolvido'
        : state === 'snoozed' ? `adiado até ${hhmm(e.snoozedUntil!)}`
          : state === 'with-agents' ? (e.appliedAt !== undefined ? 'aplicando' : `com os agentes até ${hhmm(e.waitUntil!)}`) : 'esperando você'
      out.push({
        id, kind: d.kind, title: titleOf(d), text: textOf(d, procs, e), state, stateText, procs: [...d.procs],
        sides: sidesOf(d, procs), options: state === 'resolved' ? [] : optionsOf(e, procs), timeline: [...e.steps],
        ...(e.resolution ? { resolution: e.resolution } : {}),
      })
    }
    return out
  }

  get size(): number { return this.entries.size }
}

// ── texts ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const titleOf = (d: Detected): string => (d.kind === 'port' ? `A porta ${d.port} está em conflito` : 'A memória está baixa')

function textOf(d: Detected, procs: ReadonlyMap<string, ProblemProc>, e: Entry): string {
  if (d.kind === 'port') {
    const late = procs.get(d.late!), holder = procs.get(d.holder!)
    const since = late?.failedAt !== undefined ? ` desde ${hhmm(late.failedAt)}` : ''
    return `${d.late} (${late?.owner ?? '?'}) e ${d.holder} (${holder?.owner ?? '?'}) querem a ${d.port}. ${d.holder} subiu primeiro; ${d.late} não consegue atender nessa porta${since}.`
  }
  const m = d.memory!
  const top = procs.get(d.procs[0] ?? '')
  return `Sobram ${mbText(m.freeMB)} de ${mbText(m.totalMB)} desde ${hhmm(e.detectedAt)}.${top ? ` ${top.name} (${top.owner}) segura ${mbText(top.memoryMB ?? 0)}.` : ''}`
}

const leaseText = (p: ProblemProc): string => (p.leaseUntil !== undefined ? `prazo até ${hhmm(p.leaseUntil)}` : 'sem prazo')
const quoted = (s: string | undefined): string | undefined => (s ? `"${s.length > 60 ? `${s.slice(0, 59)}…` : s}"` : undefined)

function sidesOf(d: Detected, procs: ReadonlyMap<string, ProblemProc>): ProblemSide[] {
  const side = (name: string, needs: (string | undefined)[]): ProblemSide => {
    const p = procs.get(name)
    return { proc: name, ...(p?.slotId ? { slotId: p.slotId } : {}), who: p?.owner ?? '?', needs: needs.filter(Boolean).join(' · ') }
  }
  if (d.kind === 'port') {
    const late = procs.get(d.late!), holder = procs.get(d.holder!)
    return [
      side(d.late!, [`precisa da ${d.port}`, quoted(late?.purpose), late && late.failures > 1 ? `caiu ${late.failures}× na última hora` : undefined]),
      side(d.holder!, [holder?.startedAt !== undefined ? `ouve na ${d.port} desde ${hhmm(holder.startedAt)}` : `ouve na ${d.port}`, holder?.inUse ? 'em uso' : 'ninguém declarou uso', holder ? leaseText(holder) : undefined]),
    ]
  }
  return d.procs.map(name => {
    const p = procs.get(name)
    return side(name, [p ? `segura ${mbText(p.memoryMB ?? 0)}` : undefined, p?.inUse ? 'em uso' : 'ninguém declarou uso', p ? leaseText(p) : undefined])
  })
}

function optionsOf(e: Entry, procs: ReadonlyMap<string, ProblemProc>): ProblemOption[] {
  const d = e.d
  const out: ProblemOption[] = []
  const agentsBehind = ownerSlots(d, procs).length > 0
  const agents: ProblemOption = {
    id: 'agents', label: 'Deixar os agentes resolverem',
    consequence: agentsBehind ? 'o tether manda o problema aos donos e só volta a você se não resolverem em 10 min.' : 'nenhum agente cuida destes processos: o tether volta a você em 10 min.',
  }
  if (d.kind === 'port') {
    const late = procs.get(d.late!), holder = procs.get(d.holder!)
    if (late?.slotId && e.freePort !== undefined) {
      out.push({ id: 'move', label: `Mudar ${d.late} para a ${e.freePort}`, consequence: `${late.owner} recebe a porta livre e religa sozinho; ninguém perde nada.` })
    }
    out.push({
      id: 'stop-holder', label: `Parar ${d.holder} e religar ${d.late}`,
      consequence: holder?.slotId ? `libera a ${d.port}; ${holder.owner} é avisado e pode religar em outra porta.` : `libera a ${d.port}; ${d.holder} fica parado até alguém religar.`,
    })
    out.push(agents)
    const rec = out.find(o => o.id === 'move') ?? (holder && !holder.inUse ? out.find(o => o.id === 'stop-holder') : undefined) ?? agents
    rec.recommended = true
    return out
  }
  const idle = d.idle ? procs.get(d.idle) : undefined
  if (idle) {
    out.push({ id: 'stop-idle', label: `Parar ${idle.name}`, consequence: `libera cerca de ${mbText(idle.memoryMB ?? 0)}; ${idle.slotId ? `${idle.owner} é avisado e pode religar depois.` : 'fica parado até alguém religar.'}` })
    if (idle.slotId) out.push({ id: 'ask-owner', label: `Pedir a ${idle.owner} que libere memória`, consequence: 'o agente escolhe o que parar; volta a você em 10 min se a memória continuar baixa.' })
  }
  out.push(agents)
  ;(out.find(o => o.id === 'stop-idle') ?? agents).recommended = true
  return out
}

function firstSteps(d: Detected, procs: ReadonlyMap<string, ProblemProc>, now: number): ProblemStep[] {
  if (d.kind === 'port') {
    const late = procs.get(d.late!)
    const at = late?.failedAt ?? now
    const steps: ProblemStep[] = [{ at: iso(at), text: `${d.late} falhou ao abrir a ${d.port}`, sub: `${late?.failCode !== undefined ? `saiu com código ${late.failCode} · ` : ''}a porta é de ${d.holder}` }]
    if (late && late.failures > 1) steps.push({ at: iso(at), text: `${late.owner} tentou religar ${late.failures - 1}×`, sub: 'mesma falha' })
    return steps
  }
  return [{ at: iso(now), text: `A memória livre caiu para ${mbText(d.memory!.freeMB)}`, sub: `de ${mbText(d.memory!.totalMB)}` }]
}

function ownerSlots(d: Detected, procs: ReadonlyMap<string, ProblemProc>): string[] {
  const out: string[] = []
  for (const n of d.procs) { const s = procs.get(n)?.slotId; if (s && !out.includes(s)) out.push(s) }
  return out
}
const ownerNames = (d: Detected, procs: ReadonlyMap<string, ProblemProc>): string =>
  [...new Set(d.procs.map(n => procs.get(n)).filter(p => p?.slotId).map(p => p!.owner))].join(', ')

function agentsText(d: Detected, procs: ReadonlyMap<string, ProblemProc>): string {
  if (d.kind === 'port') {
    return `conflito de porta: ${d.late} não abre a ${d.port}, que é de ${d.holder}. Resolvam entre vocês em até 10 min (outra porta: tether proc start ${d.late} --port <livre> -- …; ou parem o que não precisa); depois o tether pergunta à pessoa.`
  }
  const names = d.procs.map(n => `${n} (${mbText(procs.get(n)?.memoryMB ?? 0)})`).join(', ')
  return `memória baixa na máquina (${mbText(d.memory!.freeMB)} livres): parem o que não usam agora (${names}). Em 10 min o tether pergunta à pessoa.`
}
