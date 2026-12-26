// The pad "Processos" on the agent-resources mold (app/renderer/resource-pad.ts): who a process belongs to (the group it falls
// in), the record the mold shows for it, and the adapter over tetherd's lifecycle of processes (R1: proc-resources,
// proc-reserved, proc-restore, proc-empty; "Liberar" is `proc rm` of an agent's stopped processes, which sends each to the
// reserve). A running process is an `active` record, a stopped one `closed`, one in the reserve `deleted`. "Pedem atenção"
// is a group of its own, first: a process with an unseen notice belongs to it until someone looks. No DOM: the unit tests run
// these as they are.
import type { PadCounts, ResourceAdapter, ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import type { ResourceCounts } from '../../app/shared/resource-life.ts'
import type { ProcAuthor, ProcState } from '../../src/daemon/procs.ts'
import { activeWait, statusText } from '../../src/daemon/proc-texts.ts'
import { CLOSE_REASON_TEXT } from '../../app/shared/resource-lease.ts'
import { leaseLine, portsLine } from './pad-problems.ts'
import { procAfarBadge } from './proc-afar.ts'
import { canFreeMemory, endedLine, endedNeeded, isLive, isNeeded, memoryLabel, memoryOf, memoryText, rowMarkOf, type RowMark, waitingText, whenText } from './proc-rules.ts'

/** The pad's words for the lifecycle: "3 rodando · 12 parados · 4 reservados"; a record is a "processo". */
export const PROC_WORDS = {
  active: ['rodando', 'rodando'],
  closed: ['parado', 'parados'],
  reserved: ['reservado', 'reservados'],
  item: ['processo', 'processos'],
} as const satisfies { active: readonly [string, string]; closed: readonly [string, string]; reserved: readonly [string, string]; item: readonly [string, string] }

/** The sorts the pad's filter offers: by name (the default, as the board always was) and the heaviest first. */
export const PROC_SORTS = [{ id: 'name', label: 'Nome' }, { id: 'size', label: 'Memória' }] as const

/** The group keys that are not an agent's name (names never start with "!"). */
export const ATTENTION = '!attention'
export const YOU = '!you'
export const NOBODY = '!nobody'
export const ATTENTION_LABEL = 'Pedem atenção'
export const YOU_LABEL = 'Você'
export const NOBODY_LABEL = 'Sem dono'

const MB = 1_048_576

/** Whom an author counts as: the person, or the agent (shell, outside label) by the name tetherd records (procs.ts ownerName). */
export function authorKey(by: ProcAuthor | undefined): string {
  if (!by) return NOBODY
  if (by.kind === 'app') return YOU
  return by.label ?? by.name ?? by.slotId ?? by.user ?? NOBODY
}

/** The agent a process belongs to: the one that looks after it (the ficha's `owner`), else who started it last, else who registered it. */
export function ownerKey(p: Pick<ProcState, 'card' | 'startedBy'>): string {
  return p.card.owner || authorKey(p.startedBy ?? p.card.registeredBy)
}

/**
 * The group a process falls in: its owner's ("Suas" for the person's, one per agent), always (modelo das pranchetas: a request
 * is a badge on its row, never a pile of its own). ATTENTION stays as a key for old boards' folded state.
 */
export const groupOwner = (p: ProcState): string => ownerKey(p)

/** The pane behind an owner key, when the key came from an author with a slot (to name the group by the pane and go to it). */
export function ownerSlot(p: Pick<ProcState, 'card' | 'startedBy'>): string | undefined {
  const by = p.startedBy ?? p.card.registeredBy
  return by?.slotId && authorKey(by) === ownerKey(p) ? by.slotId : undefined
}

/** When the record last changed state (ms): the start while it runs, the end once it is down, else when it was registered. */
export function procAt(p: Pick<ProcState, 'status' | 'startedAt' | 'exit' | 'card'>): number {
  const iso = isLive(p) ? p.startedAt : p.exit?.at ?? p.startedAt
  const at = Date.parse(iso ?? p.card.createdAt)
  return Number.isFinite(at) ? at : 0
}

/** What the filter's text also finds: the declared ports (":5173 :5174"). */
const portsBadge = (p: Pick<ProcState, 'card'>): string => p.card.ports.map(n => `:${n}`).join(' ')

const authorSig = (by: ProcAuthor | undefined, name: (slotId: string) => string | undefined): string =>
  by ? `${by.kind}/${by.slotId ?? ''}/${by.name ?? ''}/${by.label ?? by.user ?? ''}/${by.slotId ? name(by.slotId) ?? '' : ''}` : ''

/** What a row shows of the person's own acts on it: an act in flight, a refusal, the wait for uses. */
export interface RowState { busy?: boolean; error?: string; waitingUntil?: number }

/**
 * What else the row shows, as one string: the mold redraws the row only when it changes. The memory is the record's `bytes`
 * (its own cell), and the time is left out: the row's clock writes it (pad.ts), not a redraw. `name`: an agent's pane name
 * now, for the chips.
 */
export function procSig(p: ProcState, row: RowState | undefined, name: (slotId: string) => string | undefined, now: number): string {
  const wait = activeWait(p.card, now)
  return [
    p.status, p.attention ? 'a' : '', p.afar ? 'f' : '', p.external ? 'x' : '', p.run ?? '', p.exit?.code ?? '', p.exit?.cause ?? '', p.error ?? '',
    p.exit?.at ?? '', p.card.description ?? '', p.card.purpose ?? '', p.card.owner ?? '', (p.card.needs ?? []).map(n => `${n.who}:${n.what}`).join(','),
    wait ? `${wait.who}:${wait.reason}:${wait.until ?? ''}` : '', canFreeMemory(p, now) ? 'm' : '',
    (p.ports ?? []).map(x => `${x.port}${x.listening ? '+' : ''}`).join(','),
    authorSig(p.startedBy, name), authorSig(p.stoppedBy, name), p.reason ?? '',
    (p.uses ?? []).map(u => `${authorSig(u.by, name)}:${u.until}:${u.purpose}`).join(','),
    row?.busy ? 'b' : '', row?.error ?? '', row?.waitingUntil ?? '',
  ].join('\u0001')
}

/**
 * Why a process closed, for its row in the closed view, in the reasons of the model (CLOSE_REASON_TEXT): the tether's own stop
 * ("dono sumiu"; "prazo vencido" only in older histories: time no longer stops a process), "você fechou", "fechou ao terminar" (its agent stopped it, or it ended by itself with 0),
 * "caiu e o agente não religou" (a failure code, or it went down with the host). Another panel's stop says who; a free reason
 * rides along ("· motivo: deploy").
 */
export function stopNote(p: ProcState, name: (slotId: string) => string | undefined): string {
  if (p.reason && TETHER_REASONS.has(p.reason)) return p.reason
  const by = p.stoppedBy
  let base: string
  if (p.status === 'stopped' && by) {
    const mine = !!by.slotId && by.slotId === p.startedBy?.slotId
    const who = by.kind === 'external' ? by.label ?? by.user ?? 'externo' : (by.slotId ? name(by.slotId) : undefined) ?? by.name ?? by.slotId ?? 'painel'
    base = by.kind === 'app' ? CLOSE_REASON_TEXT.user : mine ? CLOSE_REASON_TEXT.done : `parado por ${who}`
  } else if (p.status === 'exited') base = endedNote(p, p.exit?.code === 0 ? 'terminou' : 'caiu', typeof p.exit?.code === 'number' ? String(p.exit.code) : '?')
  else if (p.status === 'host-lost') base = endedNote(p, 'caiu', 'host')
  else base = statusText(p)
  return p.reason ? `${base} · motivo: ${p.reason}` : base
}

/** An end by itself: "terminou (0)" or "caiu (1)", and what it used ("· usou 310 MB"): the closed line adds when it ended. */
function endedNote(p: ProcState, verb: 'terminou' | 'caiu', code: string): string {
  const mb = memoryOf(p)
  return `${verb} (${code})${mb !== undefined ? ` · usou ${memoryText(mb)}` : ''}`
}

const TETHER_REASONS: ReadonlySet<string> = new Set([CLOSE_REASON_TEXT.expired, CLOSE_REASON_TEXT.gone])

/**
 * What a closed process says of itself in Fechados: its purpose, short (never the command line). The closed line is one line cut at
 * the end, and the reason, the memory and the time after this part are what that view is for.
 */
function closedSub(p: ProcState): string {
  const t = p.card.purpose ?? ''
  return t.length > 22 ? `${t.slice(0, 21)}…` : t
}

/**
 * The row's second line (the model's detail): ports · lease · purpose while it runs; a refusal, the wait for uses or why it failed
 * take its place; a stopped one says how it went down instead of the lease; an open problem leads.
 */
export function detailOf(p: ProcState, row: RowState | undefined, now: number, problem = ''): string {
  if (row?.error) return row.error
  if (row?.waitingUntil) return waitingText(row.waitingUntil)
  if (p.status === 'failed' && p.error) return p.error
  return [problem ? `⚠ ${problem}` : '', portsLine(p), isLive(p) ? leaseLine(p) : p.status === 'exited' || p.status === 'host-lost' ? endedLine(p, now) : whenText(p, now), p.card.purpose ?? ''].filter(Boolean).join(' · ')
}

/**
 * What the management reads of a record (pad-row.ts): the mold counts a group's abandoned as records come and go, comparing a record
 * with the one it replaces, so the answer must belong to the record and never to the process' state now. Kept by the record's identity
 * (the mold stores the object it is handed), built with it, gone with it.
 */
export interface RowFacts { status: ProcState['status']; inUse: boolean; abandoned: boolean; mark: RowMark; memory: string }
const facts = new WeakMap<ResourceRecord, RowFacts>()
export const factsOf = (r: ResourceRecord): RowFacts | undefined => facts.get(r)

/** The sub line of a record read from afar leads with the word of the mark (proc-afar.ts): the mold's sub is plain text, and the signature already carries `afar`. */
function afarPrefix(p: ProcState, sub: string): string {
  const far = procAfarBadge(p)
  return far ? (sub ? `${far.text} · ${sub}` : far.text) : sub
}

/** A process as the mold shows it. */
export function procRecord(p: ProcState, row: RowState | undefined, name: (slotId: string) => string | undefined, now: number, problem = ''): ResourceRecord {
  const mb = memoryOf(p)
  const badge = portsBadge(p)
  const keep = !isLive(p) && (endedNeeded(p) || !!problem)
  const rec: ResourceRecord = {
    id: p.name, owner: groupOwner(p), state: isLive(p) ? 'active' : 'closed', title: p.name,
    sub: afarPrefix(p, isLive(p) || keep ? detailOf(p, row, now, problem) : closedSub(p)), at: procAt(p), sig: `${procSig(p, row, name, now)}${problem}${p.lease?.until ?? ''}:${p.lease?.reason ?? ''}`,
    ...(mb !== undefined ? { bytes: mb * MB } : {}), ...(badge ? { badge } : {}), ...(isLive(p) ? {} : { closedNote: stopNote(p, name) }), ...(keep ? { keep: true } : {}),
  }
  facts.set(rec, {
    status: p.status, inUse: isNeeded(p), abandoned: !isLive(p), mark: rowMarkOf(p, !!problem), memory: memoryLabel(p) ?? '',
  })
  return rec
}

/** A process in the reserve, as the pad lists it: its agent's group, when it was deleted. */
export function reservedRecord(p: ProcState): ResourceRecord {
  const at = Date.parse(p.card.deletedAt ?? '')
  return { id: p.name, owner: ownerKey(p), state: 'deleted', title: p.name, sub: p.card.purpose ?? '', at: Number.isFinite(at) ? at : procAt(p) }
}

/** What the adapter needs: tetherd's requests (TetherUi.procs, answered as values) and the board as the renderer holds it. */
export interface ProcResourceService {
  resources(): Promise<ResourceCounts>
  reserved(): Promise<ProcState[]>
  restore(name: string): Promise<boolean>
  empty(names?: readonly string[]): Promise<string[]>
  /** `proc rm` as the person (to the reserve): false when tetherd refused (running, in use, someone asked to wait). */
  forget(name: string): Promise<boolean>
  /** `proc stop` as the person: false when tetherd refused. The pad's close asked first, so a use of others does not stop it. */
  stop(name: string): Promise<boolean>
  /** `proc start` as the person: false when tetherd refused. */
  start(name: string): Promise<boolean>
  get(name: string): ProcState | undefined
}

/** The mold's adapter. `bytes`: the memory the running processes use now (the header's size; none at zero). */
export function processesAdapter(svc: ProcResourceService, bytes?: () => number): ResourceAdapter {
  return {
    async counts(): Promise<PadCounts> {
      const c = await svc.resources()
      const b = bytes?.()
      return b ? { ...c, bytes: b } : c
    },
    async reserved() {
      return (await svc.reserved()).map(reservedRecord).sort((a, b) => b.at - a.at)
    },
    restore: name => svc.restore(name),
    /** "Fechar": a running process stops; one that already ended goes to the reserve (the same as Apagar in Fechados). */
    async close(owner, ids) {
      let n = 0
      for (const id of ids) {
        const p = svc.get(id)
        if (!p || groupOwner(p) !== owner) continue
        if (isLive(p) ? await svc.stop(id) : await svc.forget(id)) n++
      }
      return n
    },
    /** "Desfazer" and ↺: a stopped process starts again; one that went to the reserve comes back from it. */
    async reopen(owner, ids) {
      let n = 0
      for (const id of ids) {
        const p = svc.get(id)
        if (p && groupOwner(p) !== owner) continue
        if (p ? !isLive(p) && await svc.start(id) : await svc.restore(id)) n++
      }
      return n
    },
    emptyReserved: async ids => (await svc.empty(ids)).length,
    /** One `proc rm` per stopped process still in that agent's group, one after another (each answers on its own). */
    async release(owner, ids) {
      let n = 0
      for (const id of ids) {
        const p = svc.get(id)
        if (!p || isLive(p) || groupOwner(p) !== owner) continue
        if (await svc.forget(id)) n++
      }
      return n
    },
  }
}
