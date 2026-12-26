// The folder of an issue in the synced area, `registros/<id>/`: read whole, and written part by part. A reading costs one listing and
// the parts that are not as they were read last; a write only lands over what was read (`was`), so what another machine wrote
// meanwhile is never lost: it is `moved` when nothing was written yet, and the act looks again.
import { createHash } from 'node:crypto'
import { limiter } from '../../../../src/core/limit.ts'
import type { DaemonSynced, SyncedFile } from '../../../../src/daemon/ext-api.ts'
import { RECORD } from '../../parts-rules.ts'
import { markOf } from './index-file.ts'

/** Files read at the same time, whoever asks: the disk lane is shared with the rest of tetherd. */
const READS = 16
export const RECORDS = 'registros'
const PART = /^(?:registro|(?:partes|blocos)\/[^/]+)\.json$/
const ACTIVITY = /^atividade\/([^/]+)\.jsonl$/

/** What was read of an issue: the text of each part, and what the listing said of every file. */
export interface FolderFiles {
  texts: ReadonlyMap<string, string>
  /** Of each part, the file as it was when its text was read; none for one written here since: it is read again. */
  seen: ReadonlyMap<string, SyncedFile>
  /** The size of what is not a part: the attachments, and the activity of the other machines. */
  others: ReadonlyMap<string, number>
  /** The machines that wrote in its activity. */
  machines: ReadonlySet<string>
  /** What the listing said of all of them (index-file.ts), taken before any was read; none after a write of ours. */
  mark?: string
}

/** What a write of several parts did: `moved`, nothing was written, as one of them is not what was read; else which were, and what stopped it. */
export type Wrote = { moved: string } | { moved?: undefined; written: string[]; failed?: unknown }

const isChanged = (e: unknown): boolean => (e as { code?: string } | null)?.code === 'changed'

export interface IssueFolders {
  /** The files of an issue, or of every one of them, as `list` gives them. */
  files(id?: string): Promise<SyncedFile[]>
  /** `last`: what was read of it before; a part that did not change since is not read again. `listed`: its files, for who listed them already. */
  read(id: string, last?: FolderFiles, listed?: readonly SyncedFile[]): Promise<FolderFiles>
  write(id: string, parts: ReadonlyMap<string, string>, read: ReadonlyMap<string, string>): Promise<Wrote>
  /** Under the folder of an issue. */
  path(id: string, inside: string): string
}

export function openFolders(synced: DaemonSynced, machine: string): IssueFolders {
  const lane = limiter(READS)
  const path = (id: string, inside: string): string => `${RECORDS}/${id}/${inside}`
  const files = (id?: string): Promise<SyncedFile[]> => synced.list(id === undefined ? RECORDS : `${RECORDS}/${id}`)
  return {
    path, files,
    async read(id, last, listed) {
      const root = path(id, '')
      const [texts, seen, others, machines] = [new Map<string, string>(), new Map<string, SyncedFile>(), new Map<string, number>(), new Set<string>()]
      const all = listed ?? await files(id)
      const found = all.map((f) => ({ ...f, path: f.path.slice(root.length) }))
      const read = await Promise.all(found.map(async (f): Promise<string | undefined> => {
        if (!PART.test(f.path)) return undefined
        const was = last?.seen.get(f.path)
        return was && was.size === f.size && was.mtimeMs === f.mtimeMs ? last!.texts.get(f.path) : lane(() => synced.tryReadText(path(id, f.path)))
      }))
      found.forEach((f, i) => {
        const writer = ACTIVITY.exec(f.path)?.[1]
        if (writer !== undefined) machines.add(writer)
        if (!PART.test(f.path)) { if (writer !== machine) others.set(f.path, f.size) } else if (read[i] !== undefined) { texts.set(f.path, read[i]); seen.set(f.path, f) }
      })
      return { texts, seen, others, machines, mark: markOf(all, machine) }
    },
    async write(id, parts, read) {
      // One part is checked by its own write.
      if (parts.size > 1) for (const inside of parts.keys()) if ((await synced.tryReadText(path(id, inside))) !== read.get(inside)) return { moved: inside }
      const written: string[] = []
      for (const [inside, text] of parts) {
        try { await synced.write(path(id, inside), text, { was: read.get(inside) ?? null }) } catch (failed) {
          if (written.length > 0) return { written, failed }
          if (isChanged(failed)) return { moved: inside }
          throw failed
        }
        written.push(inside)
      }
      return { written }
    },
  }
}

/** The reading after a write of ours, with no trip to the disk. */
export function withWritten({ mark: _, ...read }: FolderFiles, parts: ReadonlyMap<string, string>, others: ReadonlyMap<string, number> = new Map()): FolderFiles {
  return { ...read, texts: new Map([...read.texts, ...parts]), seen: new Map([...read.seen].filter(([path]) => !parts.has(path))), others: new Map([...read.others, ...others]) }
}

export const isWhole = (read: FolderFiles): boolean => read.texts.has(RECORD)

/** A short hash of all that was read: the same content gives the same one, in whatever order it came. */
export function printOf({ texts, others }: FolderFiles): string {
  const hash = createHash('sha1')
  for (const [path, what] of [...texts, ...others].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`${path}\0${what}\0`)
  return hash.digest('base64url').slice(0, 16)
}

/** The issue a path of the extension's folder belongs to. */
const IN_ISSUE = new RegExp(`^${RECORDS}/([^/]+)/`)
export const issueOfPath = (path: string): string | undefined => IN_ISSUE.exec(path)?.[1]
