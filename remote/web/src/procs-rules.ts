// The rules of the pocket app's processes (tether de bolso, M5 5b2), pure: what a body of the house must look like before
// "Processos" reads it (`procs.list`, `procs.info`, and the process an act answers with), the words of a process's state, of
// its ports, of its uses and of its history, what the person may do on one (start, stop, restart: only with `manage:procs`)
// and a refusal of a read in words. No DOM, no wire. A process's log never goes from afar: there is no line for it.

const isRec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const rec = (v: unknown): Record<string, unknown> => (isRec(v) ? v : {})
const arr = (v: unknown, max = 400): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const opt = (v: unknown, max: number): string | undefined => { const s = str(v, max).trim(); return s === '' ? undefined : s }
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined)
const NAME_RE = /^[^\u0000-\u001f\u007f]{1,64}$/

export const PROC_STATUSES = ['running', 'stopping', 'stopped', 'exited', 'host-lost', 'failed'] as const
export type ProcStatus = (typeof PROC_STATUSES)[number]

export interface Author { kind: string; name?: string; agent?: string }
export interface Use { by: Author; until: string; purpose: string }
export interface ProcRow {
  name: string; status: ProcStatus; external: boolean; attention: boolean
  ports: { port: number; listening: boolean }[]
  memoryMB?: number; description?: string; uses: Use[]
  exitCode?: number; exitAt?: string; startedAt?: string; startedBy?: Author; command?: string; run?: number
}

const authorOf = (v: unknown): Author | undefined => {
  const a = rec(v)
  const kind = opt(a.kind, 32)
  if (!kind) return undefined
  const out: Author = { kind }
  const name = opt(a.name, 64); if (name) out.name = name
  const agent = opt(a.agent, 32); if (agent) out.agent = agent
  return out
}

/** A process as the projection gives it (src/remote/projection.ts RemoteProc); undefined without its name. */
export function procOf(v: unknown): ProcRow | undefined {
  const p = rec(v)
  const name = typeof p.name === 'string' && NAME_RE.test(p.name) ? p.name : undefined
  if (!name) return undefined
  const status = (PROC_STATUSES as readonly unknown[]).includes(p.status) ? (p.status as ProcStatus) : 'stopped'
  const card = rec(p.card)
  const out: ProcRow = {
    name, status, external: p.external === true, attention: p.attention === true,
    ports: arr(p.ports, 32).map(rec).flatMap((x) => { const port = int(x.port); return port !== undefined && port > 0 && port < 65_536 ? [{ port, listening: x.listening === true }] : [] }),
    uses: arr(p.uses, 32).map(rec).flatMap((u): Use[] => { const by = authorOf(u.by); return by ? [{ by, until: str(u.until, 40), purpose: str(u.purpose, 200) }] : [] }),
  }
  if (out.ports.length === 0) out.ports = arr(card.ports, 32).flatMap((n) => { const port = int(n); return port !== undefined && port > 0 && port < 65_536 ? [{ port, listening: false }] : [] })
  if (typeof p.memoryMB === 'number' && Number.isFinite(p.memoryMB) && p.memoryMB >= 0) out.memoryMB = p.memoryMB
  const description = opt(card.description, 400); if (description) out.description = description
  const command = opt(card.command, 400); if (command) out.command = command
  const exit = rec(p.exit)
  const code = int(exit.code); if (code !== undefined) out.exitCode = code
  const at = opt(exit.at, 40); if (at) out.exitAt = at
  const startedAt = opt(p.startedAt, 40); if (startedAt) out.startedAt = startedAt
  const by = authorOf(p.startedBy); if (by) out.startedBy = by
  const run = int(p.run); if (run !== undefined) out.run = run
  return out
}

/** `procs.list`: the processes and how many more there are; undefined when the body is not one. */
export function procsOf(body: Record<string, unknown>): { rows: ProcRow[]; more: number } | undefined {
  if (!Array.isArray(body.procs)) return undefined
  return { rows: arr(body.procs, 200).map(procOf).filter((p): p is ProcRow => p !== undefined), more: Math.max(0, int(body.more) ?? 0) }
}

export interface ProcEvent { kind: string; ts: string; by?: Author; run?: number; code?: number; cause?: string; action?: string; reason?: string; until?: string; purpose?: string }
/** `procs.info`: the process and its recent history (newest first); undefined when the body is not one. */
export function procInfoOf(body: Record<string, unknown>): { proc: ProcRow; events: ProcEvent[] } | undefined {
  const proc = procOf(body.proc)
  if (!proc) return undefined
  const events = arr(body.events, 50).map(rec).flatMap((e): ProcEvent[] => {
    const kind = opt(e.kind, 32)
    const ts = opt(e.ts, 40)
    if (!kind || !ts) return []
    const out: ProcEvent = { kind, ts }
    const by = authorOf(e.by); if (by) out.by = by
    for (const k of ['run', 'code'] as const) { const n = int(e[k]); if (n !== undefined) out[k] = n }
    for (const k of ['cause', 'action', 'reason', 'until', 'purpose'] as const) { const s = opt(e[k], 200); if (s) out[k] = s }
    return [out]
  })
  events.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))
  return { proc, events }
}

// ---------------------------------------------------------------- what the person may do

export type ProcAct = 'start' | 'stop' | 'restart'
/** Start a process that does not run; stop or restart one that runs. Nothing without `manage:procs`, nothing while it stops. */
export function procActsOf(p: Pick<ProcRow, 'status'>, canManage: boolean): ProcAct[] {
  if (!canManage || p.status === 'stopping') return []
  return p.status === 'running' ? ['restart', 'stop'] : ['start']
}
/** The op of each act (the table's line: gesture, presence and scope are the portal's). */
export const PROC_ACT_OP: Readonly<Record<ProcAct, 'procs.start' | 'procs.stop' | 'procs.restart'>> = { start: 'procs.start', stop: 'procs.stop', restart: 'procs.restart' }

// ---------------------------------------------------------------- the words

/** A process's state, as the app's board says it (src/daemon/proc-texts.ts statusText). */
export function procStatusText(p: Pick<ProcRow, 'status' | 'external' | 'exitCode'>): string {
  switch (p.status) {
    case 'running': return p.external ? 'externo (adotado)' : 'rodando'
    case 'stopping': return 'parando'
    case 'stopped': return 'parado'
    case 'exited': return p.exitCode !== undefined ? `encerrou sozinho (${p.exitCode})` : 'encerrou sozinho'
    case 'host-lost': return 'caiu com o anfitrião'
    case 'failed': return 'não subiu'
  }
}

/** The ports in one line: `:3000 escutando`, `:5432 fechada`. */
export function portsText(ports: readonly { port: number; listening: boolean }[]): string {
  return ports.map((p) => `:${p.port} ${p.listening ? 'escutando' : 'fechada'}`).join(', ')
}

/** Who did it, as the person reads it. */
export function authorText(a: Author | undefined): string {
  if (!a) return 'tether'
  switch (a.kind) {
    case 'app': return 'você (pelo app)'
    case 'agent': return `${a.name ?? 'painel'} (${a.agent ?? 'agente'})`
    case 'shell': return `${a.name ?? 'painel'} (shell)`
    case 'remote': return `${a.name ?? 'aparelho'} (de longe)`
    default: return a.name ?? 'externo'
  }
}

const two = (n: number): string => String(n).padStart(2, '0')
/** "09:30" in this device's clock; empty for an odd date. */
export function clock(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** A use in one line: who, until when, what for. */
export const useText = (u: Use): string => `${authorText(u.by)} até ${clock(u.until) || '?'}${u.purpose ? `: ${u.purpose}` : ''}`

const ACTION_WORDS: Readonly<Record<string, string>> = { stop: 'parar', restart: 'reiniciar', forget: 'esquecer' }
/** One event of the history in words (never a path, never an env value: the projection carries none). */
export function procEventText(e: ProcEvent): string {
  const run = e.run !== undefined ? ` (execução ${e.run})` : ''
  switch (e.kind) {
    case 'registered': return 'registrou o processo'
    case 'recipe-changed': return 'alterou a receita'
    case 'adopted': return 'adotou o processo externo'
    case 'started': return `iniciou${run}`
    case 'start-failed': return 'não subiu'
    case 'stop-requested': return `pediu a parada${run}`
    case 'restart-requested': return `pediu o reinício${run}`
    case 'forgotten': return 'esqueceu o processo'
    case 'restored': return 'trouxe o processo de volta da reserva'
    case 'use-declared': return `declarou uso até ${clock(e.until) || '?'}${e.purpose ? `: ${e.purpose}` : ''}`
    case 'use-released': return 'liberou o uso'
    case 'use-expired': return 'o uso venceu'
    case 'refused-in-use': return `quis ${ACTION_WORDS[e.action ?? ''] ?? 'agir'}, recusado: em uso`
    case 'forced': return `forçou ${ACTION_WORDS[e.action ?? ''] ?? 'o ato'} sobre o uso`
    case 'ended': {
      const code = e.code !== undefined ? `, código ${e.code}` : ''
      if (e.cause === 'requested') return `parou a pedido${run}${code}`
      if (e.cause === 'host') return `caiu com o anfitrião${run}`
      if (e.cause === 'external') return 'o processo externo adotado não existe mais'
      return `encerrou sozinho${run}${code}`
    }
    default: return e.kind
  }
}

/** The second line of a row: the state, the ports, a use. */
export function procSub(p: ProcRow): string {
  const parts = [procStatusText(p)]
  if (p.ports.length > 0) parts.push(portsText(p.ports))
  if (p.uses.length > 0) parts.push(p.uses.length === 1 ? 'em uso' : `${p.uses.length} usos`)
  return parts.join(' · ')
}

export const PROCS_TEXT = {
  noProcs: 'Nenhum processo registrado no tether do computador.',
  more: (n: number) => (n === 1 ? 'Mais 1 processo só no computador.' : `Mais ${n} processos só no computador.`),
  noScope: 'Este aparelho não tem permissão para ver processos. Libere em Aparelhos, no tether do computador.',
  readOnly: 'Só leitura: este aparelho não tem permissão para iniciar ou parar processos.',
  status: 'Situação',
  ports: 'Portas',
  memory: 'Memória',
  started: 'Iniciado',
  command: 'Comando',
  description: 'Para quê',
  uses: 'Em uso',
  history: 'Histórico recente',
  noHistory: 'Nada registrado ainda.',
  refresh: 'Ler de novo',
  acts: { start: 'Iniciar', stop: 'Parar', restart: 'Reiniciar' } as Readonly<Record<ProcAct, string>>,
  done: { start: 'Iniciado.', stop: 'Parado.', restart: 'Reiniciado.' } as Readonly<Record<ProcAct, string>>,
  noLog: 'O registro (log) do processo se lê no computador.',
} as const

/** Statuses of the wire (src/remote/content.ts RES_STATUS), repeated so the rules stay without imports. */
const S = { noScope: 3, locked: 4, notFound: 6, limit: 7 } as const
/** A refusal of a read of the processes, in words; `-1` is the session gone. */
export function procsRefusal(status: number, body: Record<string, unknown>): string {
  if (status === S.noScope) return PROCS_TEXT.noScope
  if (status === S.notFound || body.error === 'unknown-proc') return 'este processo não existe mais no tether'
  if (status === S.locked) return 'o aparelho está trancado'
  if (status === S.limit) return 'muitos pedidos seguidos; espere um instante'
  if (status === -1) return 'sem conexão com a máquina agora'
  return body.error === 'timeout' ? 'o tether demorou demais para responder' : 'o tether não respondeu'
}
