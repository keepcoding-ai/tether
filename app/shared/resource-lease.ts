// The lease of what agents open (modelo das pranchetas de gestão, item 3): every agent resource is born with the default lease
// of its kind; the agent may ask for another one or renew it, always with a reason, up to the ceiling of the kind; close to the
// deadline the tether nudges the owner agent (never the person); a lease that runs out with no answer closes the resource
// with the reason "prazo vencido". The person's own tabs have no lease. A process is the exception: time never stops it. Past its
// deadline nothing is closed: whoever started it is called to investigate, once per deadline, and the default span starts again.
//
//   kind       default                                   ceiling (without an effort that declares the use)
//   tab        30 min without use                        8 h
//   computer   control back after 5 min idle; 1 h on     1 h
//   process    4 h, even running (then investigated)     24 h
//
// A lease is a deadline: the earlier of an absolute `until` and a sliding window after the last use (`idleMs`). An agent's own
// lease (askLease) sets `until` and drops the window: what it asked for holds, used or not, until then.
// Owners keep their leases in a LeaseClock: a heap by the next time each needs a look (nudge, then deadline), run by ONE sweep
// timer per service. A use only moves `lastUseAt` (O(1), no heap work): the key that comes up early finds nothing to do and is
// put back at its new time. Pure (the renderer's bundle may import it).
import { ExpiryQueue } from './resource-life.ts'

export type LeaseKind = 'tab' | 'computer' | 'process'

const MIN = 60_000
const HOUR = 60 * MIN

export interface LeasePolicy {
  /** The default sliding window: the resource closes after this long without use. */
  idleMs?: number
  /** The default absolute span from the start. */
  defaultMs?: number
  /** The longest lease an agent may ask for (from the moment it asks). */
  ceilingMs: number
  /**
   * Whether the end of the sliding window is nudged too. The computer's 5 minutes idle is the control going back between two
   * tasks, not a loss: no nudge for it (its hour is nudged).
   */
  nudgesIdle: boolean
  /** The end of the lease closes nothing: the owner is called to investigate then, with no nudge before it. */
  investigates?: true
}

export const LEASE_POLICY: Readonly<Record<LeaseKind, LeasePolicy>> = {
  tab: { idleMs: 30 * MIN, ceilingMs: 8 * HOUR, nudgesIdle: true },
  computer: { idleMs: 5 * MIN, defaultMs: HOUR, ceilingMs: HOUR, nudgesIdle: false },
  process: { defaultMs: 4 * HOUR, ceilingMs: 24 * HOUR, nudgesIdle: false, investigates: true },
}

/** How often each service's one sweep timer looks at its leases (the heap: only what is due costs). */
export const LEASE_SWEEP_MS = 30_000
/** The nudge comes this share of the lease before the deadline, within NUDGE_MIN_MS and NUDGE_MAX_MS. */
const NUDGE_SHARE = 1 / 5
const NUDGE_MIN_MS = MIN
const NUDGE_MAX_MS = 10 * MIN
/** A reason is one line of at most this many characters. */
export const LEASE_REASON_MAX = 200
/** The renewals kept with a lease (the newest). */
export const LEASE_RENEWALS_MAX = 20

export interface LeaseRenewal { at: number; until: number; reason: string }

export interface Lease {
  kind: LeaseKind
  startedAt: number
  lastUseAt: number
  /** The sliding window after the last use; absent once the agent asked for its own lease. */
  idleMs?: number
  /** The absolute deadline. */
  until?: number
  /** Why the lease in force was asked for (absent: the default). */
  reason?: string
  /** Every lease the agent asked for, oldest first (the newest LEASE_RENEWALS_MAX). */
  renewals: LeaseRenewal[]
  /** The deadline the owner was already nudged about (one nudge per deadline). */
  nudgedFor?: number
}

/** The default lease of a resource of `kind` born (or found) at `now`. */
export function newLease(kind: LeaseKind, now: number): Lease {
  const p = LEASE_POLICY[kind]
  return {
    kind, startedAt: now, lastUseAt: now, renewals: [],
    ...(p.idleMs !== undefined ? { idleMs: p.idleMs } : {}), ...(p.defaultMs !== undefined ? { until: now + p.defaultMs } : {}),
  }
}

/** The resource was used at `now` (moves only the sliding window). */
export function touchLease(l: Lease, now: number): Lease {
  return now > l.lastUseAt ? { ...l, lastUseAt: now } : l
}

/** A reason as kept: one line, cut; '' when there is none. */
export function leaseReason(text: unknown): string {
  if (typeof text !== 'string') return ''
  const flat = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > LEASE_REASON_MAX ? flat.slice(0, LEASE_REASON_MAX).trimEnd() + '…' : flat
}

/** "30 min", "8 h", "1 h 30 min". */
export function spanText(ms: number): string {
  const m = Math.max(1, Math.round(ms / MIN))
  const h = Math.floor(m / 60), r = m % 60
  return h && r ? `${h} h ${r} min` : h ? `${h} h` : `${r} min`
}

/** A span as an agent writes it: minutes as a number, or "45m", "2h", "1h30m". Undefined when it is not one. */
export function parseSpan(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * MIN) : undefined
  if (typeof v !== 'string') return undefined
  const m = /^\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*(?:m|min)?)?\s*$/i.exec(v)
  if (!m || (m[1] === undefined && m[2] === undefined)) return undefined
  const ms = (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * MIN
  return ms > 0 ? ms : undefined
}

export type LeaseAnswer = { ok: true; lease: Lease } | { ok: false; why: string }

/**
 * The agent asks for a lease of `ms` from `now`, for `reason` (on opening, or to renew): granted up to the ceiling of the kind,
 * logged in the renewals. Above the ceiling, refused (only an effort that declares the use goes past it, not built yet).
 */
export function askLease(l: Lease, ms: number, reason: unknown, now: number): LeaseAnswer {
  const why = leaseReason(reason)
  if (!why) return { ok: false, why: 'say why you need it: every lease needs a reason' }
  if (!Number.isFinite(ms) || ms <= 0) return { ok: false, why: 'give how long, in minutes' }
  const ceiling = LEASE_POLICY[l.kind].ceilingMs
  if (ms > ceiling + 999) return { ok: false, why: `the ceiling of this kind is ${spanText(ceiling)} from now; ask again before it runs out to renew` }
  const until = now + Math.min(ms, ceiling)
  const renewals = [...l.renewals, { at: now, until, reason: why }].slice(-LEASE_RENEWALS_MAX)
  const { idleMs: _idle, nudgedFor: _n, ...rest } = l
  return { ok: true, lease: { ...rest, until, reason: why, renewals } }
}

/** The deadline: the earlier of `until` and the end of the sliding window; undefined = none. */
export function deadlineOf(l: Lease): number | undefined {
  const idleEnd = l.idleMs !== undefined ? l.lastUseAt + l.idleMs : undefined
  if (idleEnd === undefined) return l.until
  return l.until === undefined ? idleEnd : Math.min(idleEnd, l.until)
}

/** Whether the deadline is the end of the sliding window (not the absolute one). */
const isIdleEnd = (l: Lease, d: number): boolean => l.idleMs !== undefined && l.lastUseAt + l.idleMs === d && (l.until === undefined || d < l.until)

/** Whether the deadline in force gets a nudge (the end of a window that its kind does not nudge does not, nor one that closes nothing). */
const nudges = (l: Lease, d: number): boolean => !LEASE_POLICY[l.kind].investigates && (LEASE_POLICY[l.kind].nudgesIdle || !isIdleEnd(l, d))

/** How long before the deadline the owner is nudged: a fifth of the span that leads to it, between 1 and 10 minutes. */
export function nudgeLeadOf(l: Lease): number {
  const d = deadlineOf(l)
  if (d === undefined) return 0
  const idleEnd = l.idleMs !== undefined ? l.lastUseAt + l.idleMs : undefined
  const span = idleEnd === d ? l.idleMs! : d - (l.renewals.at(-1)?.at ?? l.startedAt)
  return Math.min(NUDGE_MAX_MS, Math.max(NUDGE_MIN_MS, span * NUDGE_SHARE))
}

export type LeaseStep = { do: 'none' } | { do: 'nudge'; deadline: number } | { do: 'expire'; deadline: number }

/** What the lease asks for at `now`: nothing, a nudge to the owner (once per deadline), or its end (closing the resource, or investigating it). */
export function leaseStep(l: Lease, now: number): LeaseStep {
  const d = deadlineOf(l)
  if (d === undefined) return { do: 'none' }
  if (now >= d) return { do: 'expire', deadline: d }
  if (now >= d - nudgeLeadOf(l) && l.nudgedFor !== d && nudges(l, d)) return { do: 'nudge', deadline: d }
  return { do: 'none' }
}

/** When the lease needs a look next: its nudge, or its deadline once nudged; undefined = never. */
export function nextCheckOf(l: Lease): number | undefined {
  const d = deadlineOf(l)
  if (d === undefined) return undefined
  return l.nudgedFor === d || !nudges(l, d) ? d : d - nudgeLeadOf(l)
}

/** What an agent reads of a lease. */
export function leaseView(l: Lease): Record<string, unknown> {
  const d = deadlineOf(l)
  return {
    ...(d !== undefined ? { deadline: new Date(d).toISOString() } : {}),
    ...(l.idleMs !== undefined ? { idleMinutes: Math.round(l.idleMs / MIN) } : {}),
    ...(l.reason ? { reason: l.reason } : {}),
    renewals: l.renewals.map(r => ({ at: new Date(r.at).toISOString(), until: new Date(r.until).toISOString(), reason: r.reason })),
  }
}

const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

/**
 * The nudge to the owner agent: what runs out, when, and the two ways out (renew with a reason, or close). `how`: the exact call
 * that renews (a tool or a command).
 */
export function nudgeText(what: string, deadline: number, how: string): string {
  return `[tether] o prazo de ${what} vence às ${hhmm(deadline)}; sem resposta, o tether fecha com o motivo "prazo vencido". Se ainda precisa, prorrogue com motivo (${how}); se não, feche agora.`
}

/** The reason the tether itself writes with the new lease of a process that ran out alive. */
export const RAN_OUT_REASON = 'o prazo venceu e ele segue rodando'

/** What the tether knows of a process whose lease ran out, without reading its log. */
export interface RanOutFacts {
  /** How long it has been running. */
  runningMs: number
  /** How long its log has had no new line; 'empty' = no line at all; undefined = not known. */
  quietMs?: number | 'empty'
  /** Whether the owner itself declared a use (another's use holds the lease: this text is not written then). */
  ownUse: boolean
}

/**
 * The call to the panel that started a process whose lease ran out: what is known, that nothing was stopped, and the ways on.
 * A notice is cut at 500 characters (only a name past 49 gets there): stopping comes last, the first to be lost.
 */
export function investigateText(name: string, f: RanOutFacts): string {
  const quiet = f.quietMs === undefined ? 'não sei há quanto tempo o log não ganha linha' : f.quietMs === 'empty' ? 'o log não tem nenhuma linha' : `o log não ganha linha há ${spanText(f.quietMs)}`
  return `[tether] ${name} roda há ${spanText(f.runningMs)} e o prazo venceu; o tether não o parou. ${quiet[0]!.toUpperCase()}${quiet.slice(1)}; ${f.ownUse ? 'só você declarou uso' : 'ninguém declarou uso'}. Investigue: tether proc logs ${name}. Se precisa dele: tether proc lease ${name} <tempo> --reason "…". Se provar que travou, ou não precisa mais: tether proc stop ${name} --reason "…". Sem resposta ele segue; novo aviso em ${spanText(LEASE_POLICY.process.defaultMs!)}.`
}

// ---- why a resource closed (the closed view of the three pads) ----

export type CloseReason = 'done' | 'expired' | 'user' | 'gone' | 'crashed'

export const CLOSE_REASON_TEXT: Readonly<Record<CloseReason, string>> = {
  done: 'fechou ao terminar',
  expired: 'prazo vencido',
  user: 'você fechou',
  gone: 'dono sumiu',
  crashed: 'caiu e o agente não religou',
}

/**
 * The owner agent is gone for good (its pane was closed): its resources pass to the heir of its effort when the system knows
 * one, else they close with "dono sumiu". Never the person's task.
 */
export function ownerGone(heir: string | undefined): { pass: string } | { close: 'gone' } {
  return heir ? { pass: heir } : { close: 'gone' }
}

// ---- the clock: one heap per service ----

/** The leases of one service, by the next time each needs a look. */
export class LeaseClock<K> {
  private readonly queue = new ExpiryQueue<K>()
  private readonly leases = new Map<K, Lease>()

  get size(): number { return this.leases.size }

  get(key: K): Lease | undefined { return this.leases.get(key) }

  /** `key` holds `lease` from now on (new, asked for, or nudged): it is looked at again at its next check. */
  set(key: K, lease: Lease): void {
    this.leases.set(key, lease)
    const t = nextCheckOf(lease)
    if (t === undefined) this.queue.delete(key)
    else this.queue.set(key, t)
  }

  /** A use: only the lease moves; its heap node comes up early and is put back then. */
  touch(key: K, now: number): void {
    const l = this.leases.get(key)
    if (l) this.leases.set(key, touchLease(l, now))
  }

  delete(key: K): void {
    this.leases.delete(key)
    this.queue.delete(key)
  }

  /**
   * What is due at `now`: the leases to nudge about (marked nudged, looked at again at the deadline) and the ones that ran out
   * (taken out: the owner closes the resource, or sets a new lease). A key that came up early is put back at its time.
   */
  sweep(now: number): { nudge: { key: K; lease: Lease; deadline: number }[]; expire: { key: K; lease: Lease }[] } {
    const nudge: { key: K; lease: Lease; deadline: number }[] = []
    const expire: { key: K; lease: Lease }[] = []
    for (const key of this.queue.due(now)) {
      const l = this.leases.get(key)
      if (!l) continue
      const step = leaseStep(l, now)
      if (step.do === 'expire') { this.leases.delete(key); expire.push({ key, lease: l }) }
      else if (step.do === 'nudge') { const n = { ...l, nudgedFor: step.deadline }; this.set(key, n); nudge.push({ key, lease: n, deadline: step.deadline }) }
      else this.set(key, l)
    }
    return { nudge, expire }
  }
}

// ---- the texts every agent reads ----

/** What every agent's tools say about leases (tool descriptions, instructions). */
export const LEASE_RULE = 'Everything you open in the tether is yours to look after and carries a lease: a tab closes after 30 min without use, a computer session gives the control back after 5 min idle (and runs 1 h at most), a process is never stopped by time: after 4 h whoever started it is called to investigate. Say what each one is for, and close it as soon as you no longer need it. If you need it longer, ask for a lease with a reason (up to 8 h for a tab, 1 h for the computer, 24 h for a process) and renew it the same way; close to the deadline the tether reminds you, and a tab or computer session whose lease runs out with no answer is closed ("prazo vencido"). At the end of a process lease, look at it: renew with a reason, or stop it once you proved it is stuck.'

// ---- the person's hand on a lease (the pad's row "⋯") ----

/** "Prorrogar": the person adds this much to the deadline in force (or to now, past it). */
export const PERSON_EXTEND_MS = 30 * MIN
export const PERSON_EXTEND_REASON = 'você prorrogou'
export const PERSON_NO_DEADLINE_REASON = 'você deixou sem prazo'
export type PersonLeaseOp = 'extend' | 'none'

/**
 * The person extends a lease (30 min past the deadline in force, logged as a renewal; no ceiling binds her) or leaves it with
 * no deadline at all ("sem prazo": it never closes by time; the agent still closes it when done).
 */
export function personLease(l: Lease, op: PersonLeaseOp, now: number): Lease {
  const { idleMs: _idle, nudgedFor: _n, until: _u, ...rest } = l
  if (op === 'none') return { ...rest, reason: PERSON_NO_DEADLINE_REASON }
  const until = Math.max(deadlineOf(l) ?? now, now) + PERSON_EXTEND_MS
  const renewals = [...l.renewals, { at: now, until, reason: PERSON_EXTEND_REASON }].slice(-LEASE_RENEWALS_MAX)
  return { ...rest, until, reason: PERSON_EXTEND_REASON, renewals }
}

/** What a pad row needs of a lease (sent to the interface when the lease changes; a use only moves `lastUseAt`). */
export interface LeaseShow { lastUseAt: number; idleMs?: number; until?: number; renewals: number }

export function leaseShow(l: Lease): LeaseShow {
  return { lastUseAt: l.lastUseAt, renewals: l.renewals.length, ...(l.idleMs !== undefined ? { idleMs: l.idleMs } : {}), ...(l.until !== undefined ? { until: l.until } : {}) }
}

/** Whether the lease has no deadline ("sem prazo"). */
export const leaseOpenEnded = (s: LeaseShow): boolean => s.idleMs === undefined && s.until === undefined

/**
 * The row's words for a lease: "até 15:40", "até 16:10 · prorrogada 1×", "sem prazo". `usedAt`: the last use the interface saw
 * (its activity events), which moves a sliding window past the `lastUseAt` it was sent with.
 */
export function leaseRowText(s: LeaseShow, usedAt?: number): string {
  if (leaseOpenEnded(s)) return 'sem prazo'
  const last = Math.max(s.lastUseAt, usedAt ?? 0)
  const idleEnd = s.idleMs !== undefined ? last + s.idleMs : undefined
  const d = idleEnd === undefined ? s.until! : s.until === undefined ? idleEnd : Math.min(idleEnd, s.until)
  return `até ${hhmm(d)}${s.renewals > 0 ? ` · prorrogada ${s.renewals}×` : ''}`
}
