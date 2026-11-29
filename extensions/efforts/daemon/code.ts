// The code of an effort at the daemon's edge: a repository named by a path (or by a place) becomes the place the effort keeps, and
// a stored place becomes this machine's folder again, only to be asked about. The map of places is the machine's own file
// (<home>/places.json, read and written through the daemon's io: the sync extension keeps the same file). What git says is the
// reader's (git.ts); nothing here changes a repository.
import { isAbsolute, join, win32 } from 'node:path'
import type { DaemonIo } from '../../../src/daemon/ext-api.ts'
import { ensureRef, fromRef, parsePlaceMap, PLACES_FILE, stringifyPlaceMap, toRef, type PlaceMap, type PlaceOpts, type PlaceRef } from '../../../src/core/sync/places-core.ts'
import { refuse } from '../../channels/daemon/verbs/common.ts'
import { parsePlaceText, type CodeRef } from '../code-rules.ts'
import { createCodeReader, type CodeReader, type CodeState, type GitRunner, type ReaderOptions } from './git.ts'

export interface CodeKit {
  /** This machine's map of places. */
  places(): Promise<PlaceMap>
  /**
   * The place a repository is kept as. `input`: an absolute folder (any folder of the repository, a worktree's too: the
   * repository is the main one), a place text (`tether`, `home:code/x`) or a PlaceRef. A folder outside every place gets a place
   * of its own when `create` (written to the map); without `create` it is `undefined`. Refuses a folder that is no repository.
   */
  refOf(input: string | PlaceRef, create: boolean): Promise<PlaceRef | undefined>
  /** Is `path` (an absolute folder) inside a git repository, and which branch is it on now. Reads only; never refuses. */
  probe(path: string): Promise<CodeProbe>
  /** What git says about each repository of an effort, in order. */
  states(refs: readonly CodeRef[], fresh?: boolean): Promise<CodeState[]>
}

/** What a folder is to git: `repo` when it is inside a repository; `branch` when HEAD is on a branch (not detached, not unborn-less). */
export interface CodeProbe { repo: boolean; branch?: string }

export interface KitDeps {
  run: GitRunner
  io: Pick<DaemonIo, 'tryReadText' | 'writeTextAtomic'>
  /** TETHER_HOME: where places.json is. */
  home: string
  place?: PlaceOpts
  reader?: Omit<ReaderOptions, 'run'>
}

const isAbsolutePath = (s: string): boolean => win32.isAbsolute(s) || isAbsolute(s)
const lastSeg = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
const parentOf = (p: string): string => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '')

export function createCodeKit(deps: KitDeps): CodeKit {
  const reader: CodeReader = createCodeReader({ ...deps.reader, run: deps.run })
  const file = join(deps.home, PLACES_FILE) // a disk path of this machine

  const places = async (): Promise<PlaceMap> => parsePlaceMap((await deps.io.tryReadText(file)) ?? '')

  /** The main repository's folder of any folder inside it (or inside one of its worktrees). */
  async function rootOf(folder: string): Promise<string | undefined> {
    const common = await deps.run(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    if (common.code !== 0) return undefined
    const dir = common.out.trim()
    if (dir === '') return undefined
    if (lastSeg(dir) === '.git') return parentOf(dir)
    // A bare repository (the folder is the git dir) or a submodule (a git dir inside the superproject's): the work tree's top.
    const top = await deps.run(folder, ['rev-parse', '--show-toplevel'])
    return top.code === 0 && top.out.trim() !== '' ? top.out.trim() : dir
  }

  return {
    places,
    async refOf(input, create) {
      if (typeof input !== 'string') {
        const r = parsePlaceText(input.rel === '' ? input.place : `${input.place}:${input.rel}`)
        if (!r) refuse('bad-repo', `lugar inválido: ${JSON.stringify(input)}`)
        return r
      }
      if (!isAbsolutePath(input)) {
        const r = parsePlaceText(input)
        if (!r) refuse('bad-repo', `repo: esperava um caminho absoluto ou um lugar (nome ou nome:subpasta), recebi ${JSON.stringify(input)}`)
        return r
      }
      const root = await rootOf(input)
      if (root === undefined) refuse('not-a-repo', `${input} não é uma pasta de repositório git (ou não existe nesta máquina)`)
      const map = await places()
      if (!create) return toRef(root, map, deps.place)
      const got = ensureRef(root, map, deps.place)
      if (got.added) await deps.io.writeTextAtomic(file, stringifyPlaceMap(got.map))
      return got.ref
    },
    async probe(path) {
      if (!isAbsolutePath(path)) return { repo: false }
      const inside = await deps.run(path, ['rev-parse', '--is-inside-work-tree'])
      if (inside.code !== 0 || inside.out.trim() !== 'true') return { repo: false }
      // symbolic-ref also answers on a repository with no commit yet; a detached HEAD exits 1 with no output.
      const head = await deps.run(path, ['symbolic-ref', '--short', '-q', 'HEAD'])
      const branch = head.code === 0 ? head.out.trim() : ''
      return branch === '' ? { repo: true } : { repo: true, branch }
    },
    async states(refs, fresh = false) {
      if (refs.length === 0) return []
      const map = await places()
      return Promise.all(refs.map(async (c): Promise<CodeState> => {
        const base = { repo: c.repo, branch: c.branch, ...(c.delivery ? { delivery: c.delivery } : {}), ...(c.pr ? { pr: c.pr } : {}) }
        const path = fromRef(c.repo, map, deps.place)
        if (path === undefined) return { ...base, missing: true }
        return { ...base, ...(await reader.read(path, c.branch, c.delivery, fresh)) }
      }))
    },
  }
}
