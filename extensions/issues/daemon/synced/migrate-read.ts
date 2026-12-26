// The original record of the issues (`<home>/issues/`) as the migration reads it: through today's reader (../store.ts), over a disk
// that refuses every write, plus what that reader does not show (what was removed, the raw activity, who put each attachment). Nothing
// here can write, rename or delete in the original: `io` is wrapped, and node's own calls are only of reading.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { parseFrontmatter } from '../../../../app/shared/records/frontmatter.ts'
import { REMOVED_DIR } from '../../../../app/shared/records/names.ts'
import type { DaemonIo } from '../../../../src/daemon/ext-api.ts'
import { ISSUE_ID_RE, ITEM_ID_RE, numberOfId } from '../../rules.ts'
import { openIssuesStore, type IssueRecord, type IssuesStore } from '../store.ts'
import { todaysWorkflows } from './workflows.ts'

/** Something of the original that does not travel, and why. `name`: a path inside the original, or of an attachment. */
export interface Left {
  issue?: string
  name?: string
  /**
   * `broken`: the folder does not open today either. `too-big`: over what the sync takes; the attachment opens on this machine. `old-block`:
   * a block of an attachment that is not there any more, nor among the removed ones. `not-utf8`: carried as it is shown today, with the bytes that are
   * no text replaced. `unknown`: no file of the record. `arriving`: the same issue is coming from another machine; the next start takes it up.
   * `hidden`: she said it is a secret; `name` is the place, as in the finding.
   */
  reason: 'broken' | 'too-big' | 'old-block' | 'not-utf8' | 'unknown' | 'arriving' | 'hidden'
}
/** The size and the date of ISSUE.md and of items.json: what tells that somebody wrote there later. A file that is missing has null. */
export type Stats = (number | null)[]

export interface OldFile {
  path: string
  name: string
  size: number
  /** When its bytes were written. */
  at: string
  sha256: string
  removed: boolean
  note: { by?: string; byName?: string; mark?: string; id?: string }
  block?: string
  /** The blocks it had before, taken out. */
  kept: string[]
}
export interface OldIssue {
  id: string
  record: IssueRecord
  /** The block of each item that has one. */
  blocks: Map<string, string>
  /** The last text of the blocks that were taken out, or whose item is gone. */
  outBlocks: Map<string, string>
  /** The ones taken out before the block an item has, or before the last it had. */
  keptBlocks: Map<string, string[]>
  files: OldFile[]
  /** The lines of the activity, the ones that cannot be read too. */
  lines: string[]
  left: Left[]
  stats: Stats
  hash: string
}
export interface OldRest {
  /** The shared workflows as the files that travel, by path. */
  workflows: [string, string][]
  /** Of each file of a workflow, by its name: its size and its date. */
  stats: Record<string, [number, number]>
  hash: string
  left: Left[]
}

export interface Original {
  readonly root: string
  /** The issues' folders. */
  ids(): Promise<string[]>
  stats(id: string): Promise<Stats>
  /** Undefined: it does not open today either. */
  read(id: string): Promise<OldIssue | undefined>
  /** The number a folder that does not open says it has: nobody else gets it. */
  numberOf(id: string): Promise<number>
  rest(machine: string): Promise<OldRest>
  workflowStats(): Promise<Record<string, [number, number]>>
  /** The next number it would give. */
  nextNumber(): Promise<number>
  /** How many issues its own list shows. */
  listed(): Promise<number>
  close(): Promise<void>
}

/** The files of the root that are made again from the rest, or belong to this machine. */
const ROOT_FILES = ['index.json', 'closed.json', 'clock.json']
const SMALL = 1024 * 1024
const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as { code?: string } | null)?.code ?? '')
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** The hash of a file, a piece at a time: a big one does not hold the event loop. */
export async function hashFile(path: string, size: number): Promise<string> {
  if (size <= SMALL) return sha256(await readFile(path))
  const hash = createHash('sha256')
  for await (const piece of createReadStream(path)) hash.update(piece as Buffer)
  return hash.digest('hex')
}

const refuse = async (): Promise<never> => { throw Object.assign(new Error('the original of the issues is only read'), { code: 'EROFS' }) }

/** `only`: the issues to look at; the others are not even opened. */
export function openOriginal(o: { io: DaemonIo; home: string; only?: ReadonlySet<string> }): Original {
  const root = join(o.home, 'issues')
  const { only } = o
  const io: DaemonIo = {
    ...o.io, writeTextAtomic: refuse, writeBytes: refuse, appendText: refuse, rename: refuse, rm: refuse, mkdirp: refuse,
    // Its caches are not believed: every folder is read.
    tryReadText: async (path) => (ROOT_FILES.some((f) => path === join(root, f)) ? undefined : o.io.tryReadText(path)),
    readdir: async (path) => (await o.io.readdir(path)).filter((e) => path !== root || !only || only.has(e.name)),
  }
  let opened: IssuesStore | undefined
  const store = async (): Promise<IssuesStore> => {
    // What it logs may cite what a broken file holds: it is not passed on.
    opened ??= openIssuesStore({ io, home: o.home, log: () => {}, flushMs: 2 ** 31 - 1 })
    await opened.ready
    return opened
  }
  const statOf = (path: string): Promise<[number, number] | undefined> => stat(path).then((s) => [s.size, s.mtimeMs], (e: unknown) => { if (isMissing(e)) return undefined; throw e })
  const entriesOf = (dir: string) => readdir(dir, { withFileTypes: true }).catch((e: unknown) => { if (isMissing(e)) return []; throw e })

  /** Every file under a folder, with '/' in its path, and what is no file nor folder. */
  async function walk(dir: string): Promise<{ files: string[]; odd: string[] }> {
    const all = await readdir(dir, { withFileTypes: true, recursive: true }).catch((e: unknown) => { if (isMissing(e)) return []; throw e })
    const nameOf = (e: (typeof all)[number]): string => join(e.parentPath, e.name).slice(dir.length + 1).split(sep).join('/')
    return { files: all.filter((e) => e.isFile()).map(nameOf).sort(compare), odd: all.filter((e) => !e.isFile() && !e.isDirectory()).map(nameOf) }
  }
  const stats = async (id: string): Promise<Stats> => (await Promise.all(['ISSUE.md', 'items.json'].map((f) => statOf(join(root, id, f))))).flatMap((s) => s ?? [null, null])

  async function notesOf(dir: string): Promise<Map<string, OldFile['note'] & { block?: string }>> {
    const text = await o.io.tryReadText(join(dir, '.by.json'))
    let raw: unknown
    try { raw = JSON.parse(text ?? '{}') } catch { raw = {} }
    const out = new Map<string, OldFile['note'] & { block?: string }>()
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
    for (const [name, note] of Object.entries(raw)) {
      const own = Object.entries((note ?? {}) as Record<string, unknown>).filter(([k, v]) => ['by', 'byName', 'mark', 'id', 'block'].includes(k) && typeof v === 'string' && v !== '')
      out.set(name, Object.fromEntries(own))
    }
    return out
  }

  async function read(id: string): Promise<OldIssue | undefined> {
    const dir = join(root, id)
    // Before any reading: what is written meanwhile is seen as newer at the next start.
    const at = await stats(id)
    const s = await store()
    if (s.broken().some((b) => b.id === id)) return undefined
    const record = await s.get(id)
    const { files: names, odd } = await walk(dir)
    const left: Left[] = odd.map((name) => ({ issue: id, name, reason: 'unknown' }))
    const hashes = new Map<string, { sha: string; size: number; mtime: number }>()
    for (const name of names) {
      const [size, mtime] = (await statOf(join(dir, name)))!
      hashes.set(name, { sha: await hashFile(join(dir, name), size), size, mtime })
    }
    const taken = new Set(['ISSUE.md', 'items.json', 'activity.jsonl', 'attachments/.by.json', `attachments/${REMOVED_DIR}/.by.json`])
    /** A text of the record; bytes that are no text are told, as today's reader changes them. */
    const textOf = async (name: string): Promise<string> => {
      const text = await o.io.readText(join(dir, name))
      if (text.includes('\ufffd') && sha256(text) !== hashes.get(name)?.sha) left.push({ issue: id, name, reason: 'not-utf8' })
      return text
    }
    if (!(await textOf('ISSUE.md')).endsWith(record.description)) throw Object.assign(new Error('the description is not the end of ISSUE.md'), { code: 'differs' })
    const lines = names.includes('activity.jsonl') ? (await textOf('activity.jsonl')).split('\n').map((l) => l.replaceAll('\r', '')).filter((l) => l !== '') : []

    // ---- the blocks of the items
    const { doc } = record
    const items = new Map([...doc.questions, ...doc.plan, ...doc.yours, ...doc.deliverables, ...doc.workflow, ...doc.dev, ...doc.used].map((i) => [i.id, i]))
    const blocks = new Map<string, string>()
    const outBlocks = new Map<string, string>()
    const keptBlocks = new Map<string, string[]>()
    /** The files that may hold the last text of a block that is out, the newest last. */
    const old = new Map<string, string[]>()
    for (const name of names) {
      const own = new RegExp(`^blocks/(${REMOVED_DIR.replace('.', '\\.')}/)?([^/]+?)(?: \\(\\d+\\))?\\.md$`).exec(name)
      const item = own?.[2]
      if (item === undefined || !(ITEM_ID_RE.test(item) || items.has(item)) || numberOfId(item) >= doc.next) continue
      taken.add(name)
      if (!own![1] && items.get(item)?.block) blocks.set(item, await textOf(name))
      else old.set(item, [...old.get(item) ?? [], name])
    }
    for (const [item, all] of old) {
      // One still in its place was written after the ones that were taken away.
      const byAge = all.sort((a, b) => Number(!a.includes(REMOVED_DIR)) - Number(!b.includes(REMOVED_DIR)) || hashes.get(a)!.mtime - hashes.get(b)!.mtime || compare(a, b))
      const last = blocks.has(item) ? undefined : byAge.pop()
      if (last !== undefined) outBlocks.set(item, await textOf(last))
      for (const name of byAge) keptBlocks.set(item, [...keptBlocks.get(item) ?? [], await textOf(name)])
    }

    // ---- the attachments
    const files: OldFile[] = []
    const hashOf = (name: string): string => sha256(name).slice(0, 40)
    /** By the hash their blocks are named by, the attachments that may own one: the ones that are there first, the removed ones by the block they took along, then by their names. */
    const owners: Map<string, OldFile>[] = [new Map(), new Map(), new Map()]
    for (const removed of [false, true]) {
      const folder = removed ? `attachments/${REMOVED_DIR}/` : 'attachments/'
      const notes = await notesOf(join(dir, folder))
      for (const name of names) {
        if (!name.startsWith(folder) || name.slice(folder.length).includes('/') || taken.has(name)) continue
        const own = name.slice(folder.length)
        if (own.startsWith('.')) continue
        taken.add(name)
        const { block: kept, ...note } = notes.get(own) ?? {}
        const { sha, size, mtime } = hashes.get(name)!
        let block: string | undefined
        if (!removed) {
          const path = `blocks/files/${hashOf(own)}.md`
          if (names.includes(path)) { taken.add(path); block = await textOf(path) }
        } else if (kept !== undefined && names.includes(`blocks/files/${REMOVED_DIR}/${kept}`)) {
          taken.add(`blocks/files/${REMOVED_DIR}/${kept}`)
          block = await textOf(`blocks/files/${REMOVED_DIR}/${kept}`)
        }
        const file: OldFile = { path: join(dir, name), name: own, size, at: new Date(mtime).toISOString(), sha256: sha, removed, note, kept: [], ...(block === undefined ? {} : { block }) }
        files.push(file)
        if (!removed) owners[0]!.set(hashOf(own), file)
        else {
          if (kept !== undefined) owners[1]!.set(kept.slice(0, 40), file)
          // Among the removed ones a name that was taken is numbered.
          for (const n of [own.replace(/ \(\d+\)(?=\.[^.]*$|$)/, ''), own]) owners[2]!.set(hashOf(n), file)
        }
      }
    }
    for (const name of names) {
      const hash = /^blocks\/files\/(?:\.removed\/)?([0-9a-f]{40})(?: \(\d+\))?\.md$/.exec(name)?.[1]
      const owner = hash === undefined || taken.has(name) ? undefined : owners.map((m) => m.get(hash)).find((f) => f !== undefined)
      if (!owner) continue
      taken.add(name)
      owner.kept.push(await textOf(name))
    }
    for (const name of names) if (!taken.has(name)) left.push({ issue: id, name, reason: name.startsWith('blocks/files/') ? 'old-block' : 'unknown' })
    return { id, record, blocks, outBlocks, keptBlocks, files, lines, left, stats: at, hash: sha256([...hashes].map(([name, h]) => `${name}\0${h.sha}\0`).join('')) }
  }

  const workflowFiles = async (): Promise<string[]> => (await walk(join(root, 'workflows'))).files
  const workflowStats = async (): Promise<Record<string, [number, number]>> => {
    const out: Record<string, [number, number]> = {}
    for (const name of await workflowFiles()) { const s = await statOf(join(root, 'workflows', name)); if (s) out[name] = s }
    return out
  }

  return {
    root, stats, read, workflowStats,
    ids: async () => (await entriesOf(root)).filter((e) => e.isDirectory() && ISSUE_ID_RE.test(e.name) && (!only || only.has(e.name))).map((e) => e.name).sort(compare),
    async numberOf(id) {
      const text = await o.io.tryReadText(join(root, id, 'ISSUE.md')).catch(() => undefined)
      const number = text === undefined ? 0 : Number(parseFrontmatter(text).meta.number)
      return Number.isSafeInteger(number) && number > 0 ? number : 0
    },
    async rest(machine) {
      const at = await workflowStats()
      const hash = createHash('sha256')
      for (const name of Object.keys(at).sort(compare)) hash.update(`${name}\0${sha256(await o.io.readText(join(root, 'workflows', name)))}\0`)
      const { files, broken } = await todaysWorkflows(o.io, join(root, 'workflows'), machine)
      const left = broken.map(({ file }): Left => ({ name: file.slice(root.length + 1).split(sep).join('/'), reason: 'broken' }))
      for (const e of await entriesOf(root)) if (e.isDirectory() ? !ISSUE_ID_RE.test(e.name) && e.name !== 'workflows' : !ROOT_FILES.includes(e.name)) left.push({ name: e.name, reason: 'unknown' })
      return { workflows: [...files], stats: at, hash: hash.digest('hex'), left }
    },
    async nextNumber() {
      try {
        const next = (JSON.parse(await o.io.tryReadText(join(root, 'index.json')) ?? '{}') as { nextNumber?: unknown } | null)?.nextNumber
        return Number.isSafeInteger(next) && (next as number) > 0 ? next as number : 1
      } catch { return 1 }
    },
    listed: async () => { const { total, hibernated } = await (await store()).list({ closed: true, limit: 1 }); return total + (hibernated ?? 0) },
    // Its last write is of its index, which the disk refuses.
    close: async () => { await opened?.dispose().catch(() => undefined) },
  }
}
