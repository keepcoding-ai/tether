// The activity of an issue: one file per machine, which only that machine writes (`atividade/<machine>.jsonl`), joined on reading.
import { randomUUID } from 'node:crypto'
import type { DaemonSynced } from '../../../../src/daemon/ext-api.ts'
import { USER } from '../../rules.ts'
import { ActivityEntry } from '../../schema.ts'
import type { ActivityRead } from '../store.ts'

const DEFAULT = 50
const MAX = 200
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const lineOf = (machine: string, { at, ...entry }: ActivityEntry): string => JSON.stringify({ id: randomUUID(), em: at, maquina: machine, ...entry })

/** One line per entry, in their order, at the end of this machine's file. */
export async function appendActivity(synced: DaemonSynced, dir: string, machine: string, entries: readonly ActivityEntry[]): Promise<void> {
  for (const entry of entries) await synced.appendLine(`${dir}/${machine}.jsonl`, lineOf(machine, entry))
}

/** The same as a whole file: the activity of an issue that is being created. */
export const newActivity = (dir: string, machine: string, entries: readonly ActivityEntry[]): [path: string, text: string] => [`${dir}/${machine}.jsonl`, entries.map((e) => `${lineOf(machine, e)}\n`).join('')]

/** Whether this machine's file already has a line with the same words about the same item; `at` too, when it is given. */
export async function hasLine(synced: DaemonSynced, dir: string, machine: string, entry: Pick<ActivityEntry, 'act' | 'text' | 'item'> & { at?: string }): Promise<boolean> {
  return (await linesOf(synced, `${dir}/${machine}.jsonl`)).some((l) => l.act === entry.act && l.text === entry.text && l.item === entry.item && (entry.at === undefined || l.em === entry.at))
}

/** The machine where an act of `by` at `at` was written down; undefined when no line, or lines of two machines, say it. */
export async function machineOf(synced: DaemonSynced, dir: string): Promise<(at: string, by: string | undefined) => string | undefined> {
  const files = (await synced.readdir(dir)).filter((f) => f.isFile && f.name.endsWith('.jsonl'))
  const who = new Map<string, string | undefined>()
  await Promise.all(files.map(async (f) => {
    const machine = f.name.slice(0, -'.jsonl'.length)
    for (const l of await linesOf(synced, `${dir}/${f.name}`)) { const key = `${String(l.em)}|${String(l.by)}`; who.set(key, who.has(key) && who.get(key) !== machine ? undefined : machine) }
  }))
  return (at, by) => who.get(`${at}|${by}`)
}

async function linesOf(synced: DaemonSynced, path: string): Promise<Record<string, unknown>[]> {
  return ((await synced.tryReadText(path)) ?? '').split('\n').flatMap((raw) => {
    try { const v: unknown = JSON.parse(raw); return v !== null && typeof v === 'object' ? [v as Record<string, unknown>] : [] } catch { return [] }
  })
}

/** Newest first, `self` being this machine. `n` counts the lines of all the machines together, the oldest first; one that cannot be read is skipped. */
export async function readActivity(synced: DaemonSynced, dir: string, self: string, q: { limit?: number; before?: number }): Promise<ActivityRead[]> {
  const files = (await synced.readdir(dir)).filter((f) => f.isFile && f.name.endsWith('.jsonl'))
  const texts = await Promise.all(files.map((f) => synced.tryReadText(`${dir}/${f.name}`)))
  const all: { entry: ActivityEntry; machine: string; line: number }[] = []
  files.forEach((f, i) => {
    const machine = f.name.slice(0, -'.jsonl'.length)
    for (const [line, raw] of (texts[i] ?? '').split('\n').entries()) {
      if (raw === '') continue
      try {
        const { em, ...entry } = JSON.parse(raw) as { em?: unknown }
        all.push({ entry: ActivityEntry.parse({ ...entry, at: em }), machine, line })
      } catch { continue }
    }
  })
  all.sort((a, b) => compare(a.entry.at, b.entry.at) || compare(a.machine, b.machine) || a.line - b.line)
  const limit = Math.min(Math.max(1, q.limit ?? DEFAULT), MAX)
  const end = Math.min(all.length, Math.max(0, (q.before ?? Infinity) - 1))
  return all.slice(Math.max(0, end - limit), end).map(({ entry, machine }, i) => ({ ...entry, ...(machine !== self && entry.by !== USER ? { away: true as const } : {}), n: Math.max(0, end - limit) + i + 1 })).reverse()
}
