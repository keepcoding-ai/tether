// The pure half of `DaemonIo.holders`: what a call may ask, how the query's answer reads, and how "who holds each file" and the
// process table become the reply. No process and no disk here, so the coordinator may import it; the query is ops-holders.ts.
import type { FileHolders, HolderProcess } from '../daemon/ext-api.ts'

/** The most files one call may name. */
export const HOLDERS_MAX_FILES = 100

/** A process as named by its pid and its birth (ms since the epoch): the pid alone may already be another process'. */
export interface ProcRef { pid: number; born: number }
export interface HolderRow extends ProcRef { ppid: number; cpuMs: number; writes: number; name: string }
/** What the query found: per file, in the order asked, who holds it or why that is unknown; and the table read right after. */
export interface HoldersSample { files: ({ held: ProcRef[] } | { unread: 'missing' | 'failed' })[]; table: HolderRow[] }

/** Rejects a list a call may not ask (`code: 'EINVAL'`). */
export function checkHolderFiles(files: readonly string[]): void {
  const why = !Array.isArray(files) || files.some((f) => typeof f !== 'string' || !f) ? 'files must be a list of paths'
    : files.length > HOLDERS_MAX_FILES ? `too many files: ${files.length} (at most ${HOLDERS_MAX_FILES})` : undefined
  if (why) throw Object.assign(new Error(why), { code: 'EINVAL' })
}

export const allUnread = (files: readonly string[], unread: 'unsupported' | 'failed'): FileHolders[] => files.map(() => ({ unread }))

/** A Windows FILETIME (100 ns since 1601) in ms since the epoch. */
const fileTimeMs = (ticks: string): number => Number(BigInt(ticks) / 10_000n - 11_644_473_600_000n)

/**
 * Reads the query's output: `f <pid>:<birth> ...`, `f missing` or `f failed` per file, `p <pid> <ppid> <birth> <cpu> <writes> <name>`
 * per process (times in 100 ns), and `end`. Throws when it is not whole.
 */
export function parseHolders(stdout: string, count: number): HoldersSample {
  const files: HoldersSample['files'] = []
  const table: HolderRow[] = []
  let ended = false
  for (const line of stdout.split(/\r?\n/)) {
    if (line === 'end') ended = true
    else if (line === 'f missing' || line === 'f failed') files.push({ unread: line === 'f missing' ? 'missing' : 'failed' })
    else if (line === 'f' || line.startsWith('f ')) {
      files.push({ held: line.split(' ').slice(1).filter(Boolean).map((h) => {
        const [pid, born] = h.split(':')
        return { pid: Number(pid), born: fileTimeMs(born!) }
      }) })
    } else {
      const m = /^p (\d+) (\d+) (\d+) (\d+) (\d+) (.*)$/.exec(line)
      if (m) table.push({ pid: Number(m[1]), ppid: Number(m[2]), born: fileTimeMs(m[3]!), cpuMs: Math.floor(Number(m[4]) / 10_000), writes: Number(m[5]), name: m[6]! })
    }
  }
  if (!ended || files.length !== count) throw new Error('incomplete holders answer')
  return { files, table }
}

/**
 * The reply: each file's holders still in the table plus their descendants by parent pid, once each, ordered by pid. A child
 * counts only when it was not born before its parent (else the parent's pid was reused). The `own` pids never count, and
 * nothing is looked for below them: what the service started is not the work of whoever holds the file.
 */
export function joinHolders(sample: HoldersSample, own: ReadonlySet<number>): FileHolders[] {
  const byPid = new Map(sample.table.map((p) => [p.pid, p]))
  const children = new Map<number, HolderRow[]>()
  for (const p of sample.table) {
    const siblings = children.get(p.ppid)
    if (siblings) siblings.push(p)
    else children.set(p.ppid, [p])
  }
  return sample.files.map((file) => {
    if ('unread' in file) return { unread: file.unread }
    const found = new Map<number, HolderRow>()
    const queue: HolderRow[] = []
    const add = (p: HolderRow): void => {
      if (own.has(p.pid) || found.has(p.pid)) return
      found.set(p.pid, p)
      queue.push(p)
    }
    for (const h of file.held) {
      const p = byPid.get(h.pid)
      // The two reads round the same birth differently: one ms apart is still the same process.
      if (p && Math.abs(p.born - h.born) <= 1) add(p)
    }
    for (let p = queue.pop(); p; p = queue.pop()) for (const c of children.get(p.pid) ?? []) if (c.born >= p.born) add(c)
    const processes: HolderProcess[] = [...found.values()].sort((a, b) => a.pid - b.pid)
      .map((p) => ({ pid: p.pid, name: p.name, bornAt: new Date(p.born).toISOString(), cpuMs: p.cpuMs, writes: p.writes }))
    return { processes }
  })
}
