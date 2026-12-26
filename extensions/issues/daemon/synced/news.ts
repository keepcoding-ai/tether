// What other machines did, told once. The activity of an issue has a file per machine that only grows, so what is new of a file is what
// comes after the byte where the last telling ended, and that is all this machine keeps: `<home>/issues-local/avisos.json`,
//
//   { v, lidas: { <issue>: { <other machine>: <bytes> } } }
//
// The file of this machine is never looked at: who acted here was heard here. An issue born on another machine and never seen here is
// taken as it comes, with nothing told; one born here has nothing of another machine before its first arrival, so all of it is told.
// With no avisos.json (the first start with the sync, or it was lost) everything there is counts as told.
//
// The lines are handed over first and the place is kept after: stopped between the two, they are told again rather than never. What
// could not be handed over keeps its old place on the disk while it is owed.
import { join } from 'node:path'
import { z } from 'zod'
import { createKeyedQueue } from '../../../../app/shared/records/keyed-queue.ts'
import { mapLimit } from '../../../../src/core/limit.ts'
import type { DaemonIo, DaemonSynced, SyncedFile } from '../../../../src/daemon/ext-api.ts'
import { ActivityEntry, type Issue, type ItemsDoc } from '../../schema.ts'

/** What others did in one issue since this machine last told it, the oldest first; the issue is as it is now. */
export interface ArrivedFacts { issue: Issue; doc: ItemsDoc; entries: ActivityEntry[] }
/** Tells the agents of this machine. Answers the issues with somebody who did not get it, and whether that is still so. */
export type TellNews = (facts: readonly ArrivedFacts[]) => Promise<ReadonlyMap<string, () => boolean>>

const Told = z.object({ v: z.literal(1), lidas: z.record(z.string(), z.record(z.string(), z.number().int().nonnegative())) })
type Places = Record<string, number>

const ACTIVITY = /\/atividade\/([^/]+)\.jsonl$/
const CONCURRENCY = 16

export interface NewsOptions {
  io: DaemonIo
  synced: DaemonSynced
  root: string
  machine: string
  tell: TellNews
  log(m: string): void
  /** The issue as it is now; undefined when it is not whole here, or is gone. `born`: the machine it was born on. */
  open(id: string): Promise<{ issue: Issue; doc: ItemsDoc; born: string | undefined } | undefined>
}

export interface News {
  /** The files of these issues, as the folder has them now, against what was told. */
  look(listed: ReadonlyMap<string, readonly SyncedFile[]>): Promise<void>
  /** The start: the same over every issue. What is not in the folder any more is forgotten. */
  begin(listed: ReadonlyMap<string, readonly SyncedFile[]>): Promise<void>
  /** Nothing of it was told yet, not even as "taken as it came". */
  isNew(id: string): boolean
  /** Resolves when what was found is told and kept. */
  flush(): Promise<void>
}

const reasonOf = (e: unknown): string => (e as Error | null)?.message ?? String(e)

export function openNews(o: NewsOptions): News {
  const path = join(o.root, 'avisos.json')
  const queue = createKeyedQueue()
  const places = new Map<string, Places>()
  /** Issues with somebody who did not get the lines, and the places from before them. */
  const owed = new Map<string, { before: Places | undefined; still: () => boolean }>()
  let dirty = false

  async function keep(): Promise<void> {
    for (const [id, x] of [...owed]) if (!x.still()) { owed.delete(id); dirty = true }
    if (!dirty) return
    const lidas = Object.fromEntries([...places].flatMap(([id, now]) => {
      const x = owed.get(id)
      const at = x ? x.before : now
      return at ? [[id, at]] : []
    }))
    try { await o.io.writeTextAtomic(path, `${JSON.stringify({ v: 1, lidas } satisfies z.input<typeof Told>)}\n`); dirty = false } catch (e) {
      o.log(`issues: ${path} não foi gravado: ${reasonOf(e)}; se o tether parar antes da próxima gravação, o que já foi avisado se repete uma vez`)
    }
  }

  const put = (id: string, next: Places): void => { places.set(id, next); dirty = true }
  const othersOf = (files: readonly SyncedFile[]): [machine: string, file: SyncedFile][] => files.flatMap((f) => {
    const writer = ACTIVITY.exec(f.path)?.[1]
    return writer === undefined || writer === o.machine ? [] : [[writer, f] as [string, SyncedFile]]
  })
  const wholeOf = (others: readonly [string, SyncedFile][]): Places => Object.fromEntries(others.map(([m, f]) => [m, f.size]))

  /** The whole lines after `from`, and where they end. */
  async function linesFrom(file: string, from: number): Promise<{ entries: ActivityEntry[]; end: number }> {
    const bytes = Buffer.from(await o.synced.readBytes(file))
    const end = bytes.lastIndexOf(0x0a) + 1
    if (end < from) {
      o.log(`issues: ${file} ficou menor do que era; o que há nele conta como já avisado`)
      return { entries: [], end }
    }
    const entries = bytes.subarray(from, end).toString('utf8').split('\n').flatMap((raw): ActivityEntry[] => {
      if (raw === '') return []
      try {
        const { em, ...entry } = JSON.parse(raw) as { em?: unknown }
        return [ActivityEntry.parse({ ...entry, at: em })]
      } catch { return [] }
    })
    return { entries, end }
  }

  async function factsOf(id: string, files: readonly SyncedFile[]): Promise<{ facts: ArrivedFacts; next: Places } | undefined> {
    const others = othersOf(files)
    const known = places.get(id)
    if (others.every(([m, f]) => known?.[m] === f.size)) return undefined
    const now = await o.open(id)
    if (!now) return undefined
    if (!known && now.born !== o.machine) { put(id, wholeOf(others)); return undefined }
    const next: Places = { ...known }
    const found: ActivityEntry[] = []
    for (const [m, f] of others) {
      if (known?.[m] === f.size) continue
      const { entries, end } = await linesFrom(f.path, known?.[m] ?? 0)
      next[m] = end
      // An id is of a pane of the machine that wrote it: the same one here is another agent. The person is the same everywhere.
      found.push(...entries.map((e) => (e.by === 'user' ? e : { ...e, by: `${e.by}@${m}` })))
    }
    if (found.length === 0) { put(id, next); return undefined }
    found.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    return { facts: { issue: now.issue, doc: now.doc, entries: found }, next }
  }

  async function pass(listed: ReadonlyMap<string, readonly SyncedFile[]>): Promise<void> {
    const got = (await mapLimit([...listed], CONCURRENCY, async ([id, files]) => {
      try { return await factsOf(id, files) } catch (e) {
        o.log(`issues: o que outra máquina fez em ${id} não foi lido e ninguém foi avisado: ${reasonOf(e)}; a próxima chegada olha de novo`)
        return undefined
      }
    })).filter((x) => x !== undefined)
    if (got.length > 0) {
      const late = await o.tell(got.map((g) => g.facts))
      for (const { facts: { issue: { id } }, next } of got) {
        const still = late.get(id)
        // Owed since before: its place stays the older one.
        if (still) owed.set(id, { before: owed.get(id)?.before ?? places.get(id), still })
        put(id, next)
      }
    }
    await keep()
  }

  const run = (work: () => Promise<void>): Promise<void> => queue('news', work).catch((e: unknown) => o.log(`issues: o que chegou de outra máquina não foi avisado: ${reasonOf(e)}`))

  return {
    isNew: (id) => !places.has(id),
    look: (listed) => run(() => pass(listed)),
    begin: (listed) => run(async () => {
      let told: z.infer<typeof Told> | undefined
      try {
        const text = await o.io.tryReadText(path)
        if (text !== undefined) told = Told.parse(JSON.parse(text))
      } catch (e) { o.log(`issues: ${path} não pôde ser lido (${reasonOf(e)}); o que outra máquina fez até aqui conta como já avisado`) }
      if (!told) {
        dirty = true
        for (const [id, files] of listed) {
          const others = othersOf(files)
          // One still arriving is seen for the first time when it is whole.
          if (others.length > 0 && files.some((f) => f.path.endsWith(`/${id}/registro.json`))) places.set(id, wholeOf(others))
        }
        return keep()
      }
      for (const [id, at] of Object.entries(told.lidas)) if (listed.has(id)) places.set(id, at); else dirty = true
      return pass(listed)
    }),
    flush: () => run(keep),
  }
}
