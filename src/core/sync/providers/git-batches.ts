// What the git provider sends in pieces (git.ts): which files go together, and the commits written by `git fast-import`, which
// puts every object it makes in one pack. Pure. Why packs: a loose object costs tens of ms on Windows with an antivirus, so the
// thousands of blobs and trees of a first sync, one file each, take minutes.
import { SYNC_EXTENSIONS_DIR } from '../../storage/areas.ts'

export interface BatchLimits {
  files: number
  bytes: number
}

/** One line of `git diff --raw`: what the path is on the new side; `sha` undefined when it is gone. */
export interface RawEntry { path: string; mode: string; sha: string | undefined }

/** `git diff --raw -z --no-renames --no-abbrev`. */
export function parseRaw(out: string): RawEntry[] {
  const parts = out.split('\0')
  const entries: RawEntry[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, , sha, status] = parts[i]!.split(' ')
    entries.push({ path: parts[i + 1]!, mode: mode!, sha: status === 'D' ? undefined : sha! })
  }
  return entries
}

/** In order, as many as fit the limits; one bigger than them goes by itself. */
export function inBatches<T>(items: readonly T[], sizeOf: (item: T) => number, limits: BatchLimits): T[][] {
  const batches: T[][] = []
  let bytes = 0
  for (const item of items) {
    const size = sizeOf(item)
    const last = batches.at(-1)
    if (last && last.length < limits.files && bytes + size <= limits.bytes) { last.push(item); bytes += size } else { batches.push([item]); bytes = size }
  }
  return batches
}

/**
 * The steps a change goes to the remote in: the engine's own collections first and together (half an arrangement is never seen
 * by another machine), then the extensions' files by the limits, and what was removed at the end (a thing that moved is never
 * nowhere). The extensions' files go in the order of their paths, whatever order git gave (the person's diff.orderFile changes
 * it): of a new thing, the file whose name comes last in its folder arrives last, and a reader may take it for "complete".
 */
export function remoteSteps(entries: readonly RawEntry[], sizeOf: (sha: string) => number, limits: BatchLimits): RawEntry[][] {
  const isOwn = (e: RawEntry): boolean => !e.path.startsWith(`${SYNC_EXTENSIONS_DIR}/`)
  const theirs = entries.filter((e) => !isOwn(e)).sort((a, b) => (a.path < b.path ? -1 : 1))
  const folders = new Set<string>()
  for (const e of theirs) if (e.sha) for (let i = e.path.indexOf('/'); i >= 0; i = e.path.indexOf('/', i + 1)) folders.add(e.path.slice(0, i))
  return [
    removedFirst(entries.filter(isOwn)),
    ...inBatches(theirs.filter((e) => e.sha), (e) => sizeOf(e.sha!), limits),
    // A file that gave way to a folder of the same name went when the folder came: removing it now would take the folder.
    theirs.filter((e) => !e.sha && !folders.has(e.path)),
  ].filter((step) => step.length > 0)
}

/** So a file removed never takes the folder that has its name now. */
export const removedFirst = (entries: readonly RawEntry[]): RawEntry[] => [...entries.filter((e) => !e.sha), ...entries.filter((e) => e.sha)]

const quoted = (path: string): string => `"${path.replace(/[\\"]/g, '\\$&').replaceAll('\n', '\\n')}"`

export interface ImportCommit {
  ref: string
  mark: number
  message: string
  /** A commit's name or `:mark`; absent for the first of a history. */
  from?: string | undefined
  merge?: string
  changes: readonly RawEntry[]
}

/** The input of `git fast-import --date-format=now`; the `progress` lines come back on its stdout. */
export function importScript(commits: readonly ImportCommit[]): string {
  const lines: string[] = []
  for (const c of commits) {
    lines.push(`commit ${c.ref}`, `mark :${c.mark}`, 'committer tether <tether@localhost> now', `data ${Buffer.byteLength(c.message)}`, c.message)
    if (c.from) lines.push(`from ${c.from}`)
    if (c.merge) lines.push(`merge ${c.merge}`)
    for (const e of c.changes) lines.push(e.sha ? `M ${e.mode} ${e.sha} ${quoted(e.path)}` : `D ${quoted(e.path)}`)
    lines.push('', `progress ${c.mark}`)
  }
  return `${lines.join('\n')}\n`
}

/** Git's own progress, which it writes on stderr with what went wrong. */
export function withoutProgress(stderr: string): string {
  return stderr.replace(/[^\n]*\r(?!\n)/g, '').split('\n')
    .filter((l) => !/^(remote: )?(Enumerating|Counting|Compressing|Writing|Receiving|Resolving|Unpacking|Updating|Total) [^:]*(:|\(delta)/.test(l)).join('\n')
}
