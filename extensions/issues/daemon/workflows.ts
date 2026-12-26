// The shared workflows: <home>/issues/workflows/<id>.json  { id, name, line, rules, by, at }. A name is unique (case and accents do
// not count). Nothing here runs at rest: a file is read only when a list, a read, an apply or a save asks for it; memory keeps just
// the small map from a folded name to its id, built the first time a name is asked for and kept in step by this module's own writes
// (only this daemon writes the folder). A removed workflow moves to workflows/.removed/, never deleted: the issues that copied its
// rules keep them, and a read of such an issue says the model is gone.
import { join } from 'node:path'
import { moveToRemoved } from '../../../src/daemon/attachment-files.ts'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import type { Choice, Conflict } from '../conflict-rules.ts'
import { IssueError, type Who } from '../rules.ts'
import { readStored, SharedWorkflow, type WorkflowEvent } from '../schema.ts'

export type { SharedWorkflow }

export const WF_ID_RE = /^w_[0-9a-z]{7}$/
const ID_TRIES = 50

/** How names are compared: the case and the accents do not count. */
export const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
/** An id or a name, also when it came as the workflow's link. */
export const wfRef = (ref: string): string => ref.trim().replace(/^tether:\/\/workflow\//, '')
const isMissing = (e: unknown): boolean => (e as { code?: string } | undefined)?.code === 'ENOENT'

/** A version of a workflow that gave way to another one: when and by whom, why in words, and all it said, in the text form the editor takes. */
export interface KeptVersion { at: string; by: string; byName: string; said: string; text: string; /** The lost versions the choice that kept it settled. */ about?: string[] }

/** A shared workflow with what only the store that travels (synced/workflows.ts) knows of it. */
export type SeenWorkflow = SharedWorkflow & {
  /** Where it was made. */
  machine?: 'this' | 'other'
  /** How many versions written here wait for the person to choose. */
  choices?: number
  /** It was removed on another machine while it was changed here: it stays in sight until she chooses. */
  removedAway?: true
  /** The file cannot be read whole, or was made by a newer tether: shown, never written over. */
  problem?: { kind: 'newer' | 'unreadable'; why: string }
  /** The versions that gave way, the oldest first. */
  before?: KeptVersion[]
}

export interface Workflows {
  /** Every shared workflow (a read of the folder, now). */
  list(): Promise<SeenWorkflow[]>
  /** One by id or by name; refused with `no-workflow` when none. */
  get(ref: string): Promise<SeenWorkflow>
  /** Whether a shared workflow of this id still exists (one stat). */
  exists(id: string): Promise<boolean>
  /** Creates one, or updates the one the name (or `id`) names. */
  save(input: { id?: string; name: string; line: string; rules: string[] }, who: Who): Promise<{ workflow: SharedWorkflow; created: boolean }>
  /** Takes it away: here the file moves to workflows/.removed/. */
  remove(ref: string, who?: Who): Promise<SharedWorkflow>
  /** Where what it said is after `remove`, in words; absent: in workflows/.removed. */
  removedWords?: string
  /** What became of an id: here, removed, or `away`: this machine never had it. Absent where nothing travels. */
  fate?(id: string): Promise<'here' | 'removed' | 'away'>
  /** The two versions of a workflow changed on two machines, for the person to choose. */
  conflicts?(id: string): Promise<Conflict[]>
  /** What she chose; the version that goes is kept in `before`. */
  choose?(id: string, who: Who, a: { conflict: string; choice: Choice; shown: string }): Promise<void>
}

/** `onChange` hears each write of this module: one call per save or remove (the daemon turns it into the event `workflow`). */
export function openWorkflows(opts: { io: DaemonIo; home: string; now?: () => Date; random?: () => string; onChange?: (e: WorkflowEvent) => void }): Workflows {
  const { io } = opts
  const dir = join(opts.home, 'issues', 'workflows')
  const now = opts.now ?? ((): Date => new Date())
  const random = opts.random ?? ((): string => Math.random().toString(36).slice(2).padEnd(7, '0'))
  const pathOf = (id: string): string => join(dir, `${id}.json`)
  /** folded name -> id; undefined until a name is first asked for. */
  let names: Map<string, string> | undefined

  async function readFile(id: string): Promise<SharedWorkflow | undefined> {
    const text = await io.tryReadText(pathOf(id))
    if (text === undefined) return undefined
    return readStored(SharedWorkflow, JSON.parse(text) as unknown, pathOf(id))
  }

  async function all(): Promise<SharedWorkflow[]> {
    let entries: Awaited<ReturnType<DaemonIo['readdir']>>
    try { entries = await io.readdir(dir) } catch (e) { if (isMissing(e)) return []; throw e }
    const out: SharedWorkflow[] = []
    for (const f of entries) {
      if (!f.isFile || !f.name.endsWith('.json')) continue
      const w = await readFile(f.name.slice(0, -5))
      if (w) out.push(w)
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  async function nameMap(): Promise<Map<string, string>> {
    if (!names) names = new Map((await all()).map((w) => [fold(w.name), w.id]))
    return names
  }

  async function find(ref: string): Promise<SharedWorkflow | undefined> {
    const text = wfRef(ref)
    if (WF_ID_RE.test(text)) return readFile(text)
    const id = (await nameMap()).get(fold(text))
    return id === undefined ? undefined : readFile(id)
  }

  const missing = (ref: string): IssueError => new IssueError('no-workflow', `não existe workflow compartilhado com o nome ou id ${JSON.stringify(ref)}; veja os que existem com workflow op list`)

  return {
    list: all,
    async get(ref) { const w = await find(ref); if (!w) throw missing(ref); return w },
    async exists(id) { return WF_ID_RE.test(id) && (await io.exists(pathOf(id))) },
    async save(input, who) {
      const map = await nameMap()
      const byName = map.get(fold(input.name))
      const target = input.id ?? byName
      if (byName !== undefined && byName !== target) throw new IssueError('name-taken', `já existe um workflow compartilhado chamado ${JSON.stringify(input.name)} (${byName}); escolha outro nome, ou atualize esse com shared "${byName}"`)
      const old = target === undefined ? undefined : await readFile(target)
      if (input.id !== undefined && !old) throw missing(input.id)
      let id = old?.id
      if (id === undefined) {
        for (let i = 0; i < ID_TRIES && id === undefined; i++) {
          const c = `w_${random().replace(/[^0-9a-z]/g, '').slice(0, 7).padEnd(7, '0')}`
          if (!(await io.exists(pathOf(c)))) id = c
        }
        if (id === undefined) throw new IssueError('bad-workflow', 'não achei um id livre para o workflow; repita')
      }
      const workflow: SharedWorkflow = { id, name: input.name, line: input.line, rules: input.rules, by: who.name, at: now().toISOString() }
      await io.writeTextAtomic(pathOf(id), `${JSON.stringify(workflow, null, 2)}\n`)
      if (old) names?.delete(fold(old.name))
      names?.set(fold(workflow.name), id)
      opts.onChange?.({ workflow: id })
      return { workflow, created: old === undefined }
    },
    async remove(ref) {
      const w = await find(ref)
      if (!w) throw missing(ref)
      await moveToRemoved(io, dir, `${w.id}.json`)
      names?.delete(fold(w.name))
      opts.onChange?.({ workflow: w.id, removed: true })
      return w
    },
  }
}
