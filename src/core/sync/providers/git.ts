// Git provider: the sync folder is a git repo whose `origin` is the remote. Credentials are the machine's own
// git credentials (helper, ssh agent); we never prompt and never put a secret anywhere. Conflicts are resolved
// per file with "the remote wins", after the local version is saved in the trash.
// Every git call runs isolated from the person's git setup (ISOLATION below): what reaches the remote (credentials, proxy,
// certificates, url rewrites, ssh) is inherited; what could stop or change a commit (hooks, signing, fsmonitor, global
// ignores and attributes, merge policy, colour, a GIT_DIR left in the environment) is overridden. Before each commit of
// local changes the tether's own pre-commit runs in this process (`guard`): it refuses a sealed field or a sync key in clear.
// Many files are staged and committed in packs (git-batches.ts), and go to the remote in steps, each one a commit and a push: a
// cycle cut in the middle leaves the earlier steps there. A call is given up by its silence, not by how long it takes; what a
// killed one leaves is taken away by the next cycle (git-recovery.ts).
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { retryBusy } from '../../../exec/atomic-write-async.ts'
import { SYNC_EXTENSIONS_DIR, SYNCED_FILE_MAX } from '../../storage/areas.ts'
import { guardFiles } from '../keyring.ts'
import { guardMessage, type GuardFinding } from '../seal.ts'
import { importScript, inBatches, parseRaw, remoteSteps, removedFirst, withoutProgress, type BatchLimits, type ImportCommit } from './git-batches.ts'
import { markEnded, markRunning, recoverRepository } from './git-recovery.ts'
import { gitEnv, isolationArgs, isolationPaths, SYNC_BRANCH } from './git-isolation.ts'
import {
  SyncError,
  type ConnectResult,
  type ProviderStatus,
  type PullConflict,
  type PullResult,
  type PushResult,
  type SyncProvider,
} from '../provider.ts'

export { gitEnv, isolationArgs, KEPT_GIT_ENV } from './git-isolation.ts'

export interface GitProviderOpts {
  /** The sync folder (becomes the working tree). */
  dir: string
  /** The remote location, as `git remote add` takes it. */
  url: string
  /** Where local versions go when the remote wins a conflict. */
  trashDir: string
  /** This machine's name, used in commit messages. */
  machine: string
  branch?: string
  /** The git binary. */
  git?: string
  now?: () => number
  /** A git call that says nothing for this long is killed (default 60 s); `add`, `fetch`, `merge` and `push` are told to say how they go. */
  silenceMs?: number
  /** The longest a git call may last, whatever it says (default 10 min). */
  ceilingMs?: number
  /** From how many pending files on they are staged and committed in packs. */
  bulkFiles?: number
  /** The most that goes to the remote in one step. */
  batch?: BatchLimits
  /** After this long in one push, the steps left stay for the next one (PushResult.more). Default: all of them go. */
  pushBudgetMs?: number
  /** Called whenever git says something or ends: the cycle is alive. */
  onSign?: () => void
  /** The command line of every process of the machine (recovery). */
  commandLines?: () => Promise<string[]>
  /** The environment git starts from (default process.env); the GIT_* variables outside KEPT_GIT_ENV are dropped. */
  env?: NodeJS.ProcessEnv
  /**
   * The tether's pre-commit: looks at the files a commit of local changes would carry and returns what it refuses.
   * Default: no sealed field in clear and no sync key in clear (keyring.ts guardFiles). `null` turns it off.
   */
  guard?: ((files: { file: string; text: string }[]) => GuardFinding[]) | null
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/**
 * .git/info/attributes, which wins over any .gitattributes the repo carries (a template's `* text=auto` would rewrite line
 * endings): every file is stored and checked out byte for byte. The engine's own files merge by git's rules; an extension's never
 * by lines (two changes far apart would join into a state nobody wrote): changed on both sides, it is a conflict, each version whole.
 */
const RAW_ATTRIBUTES = `* -text !eol -ident !filter !working-tree-encoding !merge\n${SYNC_EXTENSIONS_DIR}/** -merge\n`

/** Every file of the folder but the temps of a write in flight (all of tether's atomic writes end the temp in `.tmp`). */
const NO_TEMPS = ':(exclude,glob)**/*.tmp'

/** The pre-commit reads the staged files in batches of about this many bytes: attachments are not all in memory at once. */
const GUARD_BATCH_BYTES = 32 * 1024 * 1024

/** Measured on Windows: a pack costs 1 s whatever the count; loose objects 5 s for 25 files, 12 s for 50. Fewer stay loose, or each small cycle would leave a pack. */
const BULK_FILES = 25
const BATCH: BatchLimits = { files: 2_000, bytes: 20 * 1024 * 1024 }
/** On `git add` alone: every file goes straight into one pack. Anywhere else it would make git take texts for binaries. */
const INTO_A_PACK = ['-c', 'core.bigFileThreshold=1']
const WRITES = new Set(['add', 'commit', 'fast-import', 'fetch', 'maintenance', 'merge', 'push', 'reset', 'rm', 'update-ref'])
/** Where the commits of the steps are made; gone as soon as their names are known. */
const STEP_REF = 'refs/tether/step'
const KEEP_REF = 'refs/tether/keep'
const TIDY_AGAIN_MS = 24 * 60 * 60_000

/** The git subcommand of an argument list: the first word that is not an option nor the value of a `-c`. */
export function subcommandOf(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '-c' || a === '-C') { i++; continue }
    if (a.startsWith('-')) continue
    return a
  }
  return '(sem subcomando)'
}

/** Most of git's error text kept for a message: masked, CRLF and blank lines out, bounded so a runaway output stays readable. */
const CAUSE_MAX = 8000
export function causeOf(stderr: string): string {
  const lines = maskUrl(stderr).split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim() !== '')
  let text = lines.join('\n')
  if (text.length > CAUSE_MAX) text = `${text.slice(0, CAUSE_MAX)}\n… (${text.length - CAUSE_MAX} caracteres omitidos)`
  return text
}

/** Hides `user:pass@` (and `token@`) embedded in a URL; safe to call on any text. */
export function maskUrl(text: string): string {
  return text.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]+@/g, '$1***@')
}

interface RunResult { code: number; stdout: Buffer; stderr: string }

export function createGitProvider(opts: GitProviderOpts): SyncProvider {
  const { dir, url, trashDir, machine } = opts
  const branch = opts.branch ?? SYNC_BRANCH
  const gitBin = opts.git ?? 'git'
  const now = opts.now ?? Date.now
  const silenceMs = opts.silenceMs ?? 60_000
  const ceilingMs = opts.ceilingMs ?? 10 * 60_000
  const bulkFiles = opts.bulkFiles ?? BULK_FILES
  const batch = opts.batch ?? BATCH
  const sign = opts.onSign ?? ((): void => {})
  const commandLines = opts.commandLines ?? (async () => await (await import('../../../update/cleanup.ts')).processCommandLines())
  const remoteRef = `origin/${branch}`
  const guard = opts.guard === undefined ? guardFiles : opts.guard
  const { isoDir, hooksDir, emptyFile } = isolationPaths(dir)
  const base = isolationArgs(hooksDir, emptyFile)
  const env = gitEnv(opts.env ?? process.env)

  /** The empty hooks folder and empty file the overrides point at (inside .git, so they exist only once the repo does). */
  function ensureIsolation(): void {
    if (!existsSync(join(dir, '.git'))) return
    mkdirSync(hooksDir, { recursive: true })
    if (!existsSync(emptyFile)) writeFileSync(emptyFile, '')
    const attributes = join(dir, '.git', 'info', 'attributes')
    if (existsSync(attributes) && readFileSync(attributes, 'utf8') === RAW_ATTRIBUTES) return
    mkdirSync(dirname(attributes), { recursive: true })
    writeFileSync(attributes, RAW_ATTRIBUTES)
  }

  function exec(args: string[], input?: string): Promise<RunResult> {
    const sub = subcommandOf(args)
    const writes = WRITES.has(sub)
    if (writes) markRunning(dir)
    return new Promise((resolve, reject) => {
      let gaveUp = false
      let silence: NodeJS.Timeout | undefined
      let settled = false
      const hung = (): SyncError => {
        // A fetch has nothing to go on from: what it had received goes with it.
        const e = new SyncError('timeout', sub === 'fetch'
          ? 'o remoto parou de responder e a busca foi interrompida; a próxima sincronização tenta de novo'
          : 'o git parou de responder e foi interrompido; a próxima sincronização continua de onde esta parou')
        if (sub !== 'fetch') e.resumable = true
        return e
      }
      const child = execFile(
        gitBin,
        [...base, ...args],
        { cwd: dir, encoding: 'buffer', windowsHide: true, maxBuffer: 256 * 1024 * 1024, env },
        (err, stdout, stderr) => {
          clearTimeout(silence)
          clearTimeout(ceiling)
          settled = true
          if (gaveUp) return reject(hung())
          if (writes) markEnded(dir)
          sign()
          const errText = stderr.toString('utf8')
          if (!err) return resolve({ code: 0, stdout, stderr: errText })
          const e = err as NodeJS.ErrnoException
          if (e.code === 'ENOENT') {
            return reject(new SyncError('git-missing', `git não encontrado (${gitBin})`))
          }
          const code = typeof e.code === 'number' ? e.code : 1
          resolve({ code, stdout, stderr: errText })
        },
      )
      const giveUp = (): void => {
        if (gaveUp || settled) return
        gaveUp = true // the mark stays: the next cycle looks at what it left
        void import('../../../exec/ops-os.ts').then((os) => os.killTree(child.pid ?? 0)).finally(() => {
          child.kill('SIGKILL')
          setTimeout(() => { if (!settled) reject(hung()) }, 5_000).unref() // something of its tree still holds the pipes
        })
      }
      const ceiling = setTimeout(giveUp, ceilingMs)
      const heard = (): void => { clearTimeout(silence); silence = setTimeout(giveUp, silenceMs) }
      heard()
      for (const out of [child.stdout, child.stderr]) out?.on('data', () => { if (!gaveUp && !settled) { heard(); sign() } })
      child.stdin?.on('error', () => { /* git left before reading it all: its exit says why */ })
      if (input !== undefined) child.stdin?.end(input)
    })
  }

  function fail(args: string[], r: RunResult): SyncError {
    const cause = causeOf(withoutProgress(r.stderr))
    const sub = subcommandOf(args)
    const shown = cause ? `\n${cause}` : ` (código ${r.code}, sem mensagem do git)`
    if (/authentication failed|permission denied|could not read (username|password)|access denied|invalid credentials|requested url returned error: 40[13]|repository not found|terminal prompts disabled/i.test(cause)) {
      return new SyncError('auth', `falha de autenticação no remoto (git ${sub}):${shown}`)
    }
    if (/could not resolve host|unable to access|connection (refused|timed out|reset)|network is unreachable|does not appear to be a git repository|could not read from remote|operation timed out|unable to connect|early eof/i.test(cause)) {
      return new SyncError('network', `remoto inalcançável (git ${sub}):${shown}`)
    }
    return new SyncError('git', `git ${sub} falhou (código ${r.code}):${shown}`)
  }

  /** The tether's pre-commit: the files staged for a commit of local changes must pass the guard. */
  async function preCommit(): Promise<void> {
    if (!guard) return
    const out = await git(['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '--diff-filter=ACMR', '-z'])
    const findings: GuardFinding[] = []
    let batch: { file: string; text: string }[] = []
    let size = 0
    const check = (): void => { findings.push(...guard(batch)); batch = []; size = 0; sign() }
    for (const file of out.split('\0').filter(Boolean)) {
      let bytes: Buffer
      try { bytes = await readFile(join(dir, ...file.split('/'))) } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue // gone since add: nothing to check
        throw e
      }
      // An extension's file may be any bytes: latin1 keeps each one, and what the guard looks for is ASCII.
      batch.push({ file, text: bytes.toString(file.startsWith(`${SYNC_EXTENSIONS_DIR}/`) ? 'latin1' : 'utf8') })
      size += bytes.length
      if (size >= GUARD_BATCH_BYTES) check()
    }
    check()
    if (findings.length > 0) throw new SyncError('guard', guardMessage(findings))
  }

  /** Runs git, throws SyncError on a non-zero exit. */
  async function git(args: string[], input?: string): Promise<string> {
    const r = await exec(args, input)
    if (r.code !== 0) throw fail(args, r)
    return r.stdout.toString('utf8')
  }

  const isRepo = (): boolean => existsSync(join(dir, '.git'))

  async function ok(args: string[]): Promise<boolean> {
    return (await exec(args)).code === 0
  }

  const hasHead = (): Promise<boolean> => ok(['rev-parse', '--verify', '-q', 'HEAD'])
  const hasRemoteRef = (): Promise<boolean> => ok(['rev-parse', '--verify', '-q', `refs/remotes/${remoteRef}`])

  async function count(range: string): Promise<number> {
    const r = await exec(['rev-list', '--count', range])
    return r.code === 0 ? Number(r.stdout.toString('utf8').trim()) || 0 : 0
  }

  async function dirtyFiles(): Promise<string[]> {
    const out = await git(['status', '--porcelain', '-z', '-uall', '--', '.', NO_TEMPS])
    return out.split('\0').filter(Boolean)
  }

  /** The extensions' files a .gitignore the repo carries would hold back. */
  async function ignoredFiles(): Promise<string[]> {
    if (!existsSync(join(dir, SYNC_EXTENSIONS_DIR))) return []
    const out = await git(['ls-files', '-o', '-i', '--exclude-standard', '-z', '--', SYNC_EXTENSIONS_DIR])
    return out.split('\0').filter((f) => f !== '' && !f.endsWith('.tmp'))
  }

  /** The size of each of these files of the folder; one that is gone is not there. */
  async function sizesHere(files: readonly string[]): Promise<Map<string, number>> {
    const sizes = new Map<string, number>()
    for (const f of files) {
      const size = (await lstat(join(dir, ...f.split('/'))).catch(() => undefined))?.size
      if (size !== undefined) sizes.set(f, size)
    }
    return sizes
  }

  /** Stages many files, some at a time (a cycle cut here keeps the ones before), straight into packs. */
  async function addInBulk(files: readonly string[], sizes: ReadonlyMap<string, number>): Promise<void> {
    const bytes = files.reduce((sum, f) => sum + sizes.get(f)!, 0)
    if (files.length < bulkFiles && bytes <= batch.bytes) return
    for (const some of inBatches(files, (f) => sizes.get(f)!, batch)) {
      const args = ['--literal-pathspecs', ...INTO_A_PACK, 'add', '-f', '--verbose', '--pathspec-from-file=-', '--pathspec-file-nul']
      const r = await exec(args, some.join('\0'))
      // One that went away meanwhile refuses the whole call: the plain add that follows takes the others.
      if (r.code !== 0 && !/did not match any files/.test(r.stderr)) throw fail(args, r)
    }
  }

  /** Commits what is staged, with every tree it makes in one pack. */
  async function commitInBulk(message: string): Promise<void> {
    const changes = removedFirst(parseRaw(await git(['diff', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev', '--no-ext-diff'])))
    const from = (await hasHead()) ? (await git(['rev-parse', 'HEAD'])).trim() : undefined
    await fastImport([{ ref: `refs/heads/${branch}`, mark: 1, message, from, changes }])
  }

  /** Makes the commits and answers their names by mark. */
  async function fastImport(commits: readonly ImportCommit[]): Promise<Map<number, string>> {
    const marks = join(isoDir, 'marks')
    await git(['-c', 'fastimport.unpackLimit=1', 'fast-import', '--quiet', '--force', '--date-format=now', `--export-marks=${marks}`], importScript(commits))
    return new Map((await readFile(marks, 'utf8')).split('\n').filter(Boolean).map((l) => {
      const [mark, sha] = l.split(' ')
      return [Number(mark!.slice(1)), sha!]
    }))
  }

  /** `git add -A` of a part of the folder but the temps and `without`; those go by stdin, as many as they are. */
  async function addAll(flags: readonly string[], part: string, without: readonly string[]): Promise<void> {
    if (without.length === 0) { await git(['add', '-A', ...flags, '--', part, NO_TEMPS]); return }
    await git(['add', '-A', ...flags, '--pathspec-from-file=-', '--pathspec-file-nul'], [part, NO_TEMPS, ...without.map((f) => `:(exclude,literal)${f}`)].join('\0'))
  }

  /** Commits whatever is pending in the folder, but the files too big for the remote, which it answers. */
  async function commitPending(): Promise<string[]> {
    ensureIsolation()
    const pending = await dirtyFiles()
    const ignored = await ignoredFiles()
    if (pending.length === 0 && ignored.length === 0) return []
    const sizes = await sizesHere([...pending.map((l) => l.slice(3)), ...ignored])
    const tooBig = [...sizes].filter(([, size]) => size > SYNCED_FILE_MAX).map(([f]) => f).sort()
    const goes = (f: string): boolean => sizes.has(f) && !tooBig.includes(f)
    // `XY path`: Y is the folder against the index; a file only staged (an add cut short) is not added again.
    await addInBulk([...pending.filter((l) => l[1] !== ' ' && l[1] !== 'D').map((l) => l.slice(3)), ...ignored].filter(goes), sizes)
    await addAll([], '.', tooBig.filter((f) => !ignored.includes(f))) // git refuses an ignored file by its name, even to leave it out
    // A .gitignore the repo carries must not hold back an extension's file (an attachment `x.log`) without a word.
    if (ignored.length > 0) await addAll(['-f'], SYNC_EXTENSIONS_DIR, tooBig)
    for (const l of pending) if (l[0] !== ' ' && l[0] !== '?' && tooBig.includes(l.slice(3))) await git(['reset', '-q', '--', `:(literal)${l.slice(3)}`]) // staged by hand
    // What is staged decides, not the folder: a write that lands after the add waits for the next commit.
    const staged = await git(['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z'])
    if (staged === '') return tooBig
    await preCommit()
    if (staged.split('\0').length > bulkFiles) await commitInBulk(`sync: ${machine}`)
    else await git(['commit', '-q', '-m', `sync: ${machine}`])
    return tooBig
  }

  async function fetchRemote(): Promise<void> {
    await git(['fetch', '--progress', 'origin'])
  }

  /** Unmerged paths with the stages each has (1 base, 2 ours/local, 3 theirs/remote). */
  async function unmerged(): Promise<Map<string, Set<number>>> {
    const out = await git(['ls-files', '-u', '-z'])
    const map = new Map<string, Set<number>>()
    for (const entry of out.split('\0').filter(Boolean)) {
      const m = /^\d+ [0-9a-f]+ (\d)\t([\s\S]+)$/.exec(entry)
      if (!m) continue
      const path = m[2]!
      const set = map.get(path) ?? new Set<number>()
      set.add(Number(m[1]))
      map.set(path, set)
    }
    return map
  }

  /**
   * What is in the folder at an unmerged path when it is not something the merge left there (one of the sides, or both between
   * conflict marks): a write that landed after the merge.
   */
  async function lateWrite(file: string, sides: readonly (Buffer | undefined)[]): Promise<Buffer | undefined> {
    let bytes: Buffer
    try { bytes = await readFile(file) } catch { return undefined } // absent
    if (sides.some((s) => s?.equals(bytes)) || (bytes.includes('<<<<<<< HEAD') && bytes.includes(`>>>>>>> ${remoteRef}`))) return undefined
    return bytes
  }

  const stampNow = (): string => new Date(now()).toISOString().replace(/:/g, '')

  /**
   * A file left out for its size where the remote changed the same path: git would refuse the whole merge rather than write over
   * it. It goes to the trash, as a write git never saw, and the remote's version comes.
   */
  async function giveWay(tooBig: readonly string[]): Promise<PullConflict[]> {
    if (tooBig.length === 0) return []
    const head = await headOrEmpty()
    const base = await exec(['merge-base', head, remoteRef]) // none: unrelated histories, or nothing here yet
    const differs = new Set(await changedBetween(head, remoteRef))
    const theirs = base.code === 0 ? await changedBetween(base.stdout.toString('utf8').trim(), remoteRef) : [...differs]
    const moved: PullConflict[] = []
    for (const path of theirs) {
      if (!differs.has(path) || !tooBig.includes(path)) continue
      const file = join(dir, ...path.split('/'))
      const target = join(trashDir, `${stampNow()}-late`, ...path.split('/'))
      await mkdir(dirname(target), { recursive: true })
      try { await retryBusy(() => rename(file, target)) } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
        const half = join(dirname(target), 'losing.tmp') // the trash is on another disk
        await copyFile(file, half)
        await retryBusy(() => rename(half, target))
        await retryBusy(() => rm(file))
      }
      moved.push({ path, trashed: true })
    }
    return moved
  }

  async function resolveConflicts(): Promise<PullConflict[]> {
    const stamp = stampNow()
    const conflicts: PullConflict[] = []
    for (const [path, stages] of [...(await unmerged())].sort(([a], [b]) => (a < b ? -1 : 1))) {
      let trashed = false
      // Whole or not there: an extension may be reading the trash (api.synced.readLost), and what it reads may be written back.
      const trash = async (folder: string, bytes: Buffer): Promise<void> => {
        const target = join(trashDir, folder, ...path.split('/'))
        await mkdir(dirname(target), { recursive: true })
        const half = join(dirname(target), 'losing.tmp')
        await writeFile(half, bytes)
        await retryBusy(() => rename(half, target))
        trashed = true
      }
      const side = async (stage: 2 | 3): Promise<Buffer | undefined> => {
        if (!stages.has(stage)) return undefined
        const args = ['show', `:${stage}:${path}`]
        const r = await exec(args)
        if (r.code !== 0) throw fail(args, r)
        return r.stdout
      }
      const ours = await side(2)
      const theirs = await side(3)
      if (ours) await trash(stamp, ours)
      // The remote's version takes the place in one rename, right after the last look at what is there: a local write that
      // landed since the merge goes to the trash too, never under it.
      const file = join(dir, ...path.split('/'))
      if (theirs) {
        const incoming = join(isoDir, 'incoming')
        writeFileSync(incoming, theirs)
        await mkdir(dirname(file), { recursive: true })
        const late = await lateWrite(file, [ours, theirs])
        if (late) await trash(`${stamp}-late`, late)
        await retryBusy(() => rename(incoming, file))
        await git(['add', '-f', '--', path])
      } else {
        const late = await lateWrite(file, [ours])
        if (late) await trash(`${stamp}-late`, late)
        await git(['rm', '-f', '-q', '--', path]) // the remote deleted it
      }
      conflicts.push({ path, trashed })
    }
    return conflicts
  }

  /** A merge an earlier cycle left half done (the process died or a file was busy): resolved before `add -A` could stage its conflict marks. */
  async function finishMerge(): Promise<PullConflict[] | undefined> {
    if (!existsSync(join(dir, '.git', 'MERGE_HEAD'))) return undefined
    ensureIsolation()
    const conflicts = await resolveConflicts()
    await git(['commit', '-q', '--no-edit'])
    return conflicts
  }

  async function changedBetween(before: string, after: string): Promise<string[]> {
    if (before === after) return []
    const out = await git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z', before, after])
    return out.split('\0').filter(Boolean).sort()
  }

  /** Whether the commits not yet on the remote, with every version of every file, weigh more than one step takes. */
  async function heavy(range: string): Promise<boolean> {
    const objects = (await git(['rev-list', '--objects', '--no-object-names', range])).split('\n').filter(Boolean)
    const blobs = [...(await sizesOf(objects)).values()]
    return blobs.length > batch.files || blobs.reduce((a, b) => a + b, 0) > batch.bytes
  }

  /** The size of each blob among these objects. */
  async function sizesOf(shas: readonly string[]): Promise<Map<string, number>> {
    const out = shas.length ? await git(['cat-file', '--batch-check=%(objecttype) %(objectname) %(objectsize)'], `${shas.join('\n')}\n`) : ''
    return new Map(out.split('\n').flatMap((l) => {
      const [type, sha, size] = l.split(' ')
      return type === 'blob' ? [[sha!, Number(size)] as const] : []
    }))
  }

  /** One push of `commit` as the remote's branch; false when the remote moved on. */
  async function send(commit: string): Promise<boolean> {
    const args = ['push', '--progress', 'origin', `${commit}:refs/heads/${branch}`]
    const r = await exec(args)
    if (r.code === 0) {
      await exec(['update-ref', `refs/remotes/${remoteRef}`, commit]) // keep the tracking ref honest if fetch refspec is odd
      return true
    }
    if (/non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i.test(r.stderr) && !/permission|denied|authentication/i.test(r.stderr)) return false
    throw fail(args, r)
  }

  /**
   * Sends what the remote lacks in steps. They are commits of their own, in line after the remote's (the ones made here may have a
   * merge between them, which no push could cross halfway), so each step is a push that only adds. Before each push this machine's
   * branch gets a commit that has that step as a parent, with the same files: cut anywhere, the next merge knows the step as
   * common ground, and what the person changed since is a plain change over it.
   */
  async function sendInSteps(known: boolean): Promise<PushResult> {
    const started = performance.now()
    if (known && !(await ok(['merge-base', '--is-ancestor', remoteRef, 'HEAD']))) return { pushed: false, reason: 'behind' }
    const entries = parseRaw(await git(['diff', '--raw', '-z', '--no-renames', '--no-abbrev', '--no-ext-diff', known ? remoteRef : EMPTY_TREE, 'HEAD']))
    const sizes = await sizesOf(entries.flatMap((e) => e.sha ? [e.sha] : []))
    const steps = remoteSteps(entries, (sha) => sizes.get(sha) ?? 0, batch)
    if (steps.length === 0) return (await send('HEAD')) ? { pushed: true } : { pushed: false, reason: 'behind' }
    let head = (await git(['rev-parse', 'HEAD'])).trim()
    const top = known ? (await git(['rev-parse', remoteRef])).trim() : undefined
    const n = steps.length
    const marks = await fastImport(steps.flatMap((changes, i): ImportCommit[] => {
      const message = n > 1 ? `sync: ${machine} (${i + 1}/${n})` : `sync: ${machine}`
      const step: ImportCommit = { ref: STEP_REF, mark: i + 1, message, from: i > 0 ? `:${i}` : top, changes }
      return i < n - 1 ? [step, { ref: KEEP_REF, mark: n + i + 1, message, from: head, merge: `:${i + 1}`, changes: [] }] : [step]
    }))
    for (const ref of [STEP_REF, KEEP_REF]) await exec(['update-ref', '-d', ref])
    if ((await git(['rev-parse', `${marks.get(n)!}^{tree}`])) !== (await git(['rev-parse', 'HEAD^{tree}']))) throw new SyncError('git', 'os passos do envio não somam o que esta máquina tem; nada foi enviado')
    for (let i = 1; i <= n; i++) {
      const step = marks.get(i)!
      const mine = i < n ? marks.get(n + i)! : step
      await git(['update-ref', `refs/heads/${branch}`, mine, head])
      head = mine
      if (!(await send(step))) return { pushed: false, reason: 'behind' }
      if (i < n && opts.pushBudgetMs !== undefined && performance.now() - started > opts.pushBudgetMs) return { pushed: true, more: true }
    }
    return { pushed: true }
  }

  async function sendCommits(): Promise<PushResult> {
    if (!(await hasHead())) return { pushed: false }
    const known = await hasRemoteRef()
    const range = known ? `${remoteRef}..HEAD` : 'HEAD'
    if ((await count(range)) === 0) {
      await tidy()
      return { pushed: false }
    }
    if (await heavy(range)) return await sendInSteps(known)
    return (await send('HEAD')) ? { pushed: true } : { pushed: false, reason: 'behind' }
  }

  /** Git's own repacking, when it finds it due and nothing waits to go. One that failed is not tried again for a day. */
  async function tidy(): Promise<void> {
    const failed = join(isoDir, 'tidy-failed')
    const at = (await lstat(failed).catch(() => undefined))?.mtimeMs
    if (at !== undefined && Date.now() - at < TIDY_AGAIN_MS) return
    if (!(await ok(['maintenance', 'run', '--auto', '--quiet']).catch(() => false))) writeFileSync(failed, '')
  }

  const recover = async (): Promise<void> => { if (isRepo()) await recoverRepository(dir, { ceilingMs, commandLines }) }

  async function headOrEmpty(): Promise<string> {
    return (await hasHead()) ? (await git(['rev-parse', 'HEAD'])).trim() : EMPTY_TREE
  }

  return {
    kind: 'git',

    async connect(): Promise<ConnectResult> {
      mkdirSync(dir, { recursive: true })
      if (!isRepo()) await git(['init', '-q', '--template=', '-b', branch])
      ensureIsolation()
      await recover()
      const cur = await exec(['remote', 'get-url', 'origin'])
      if (cur.code !== 0) await git(['remote', 'add', 'origin', url])
      else if (cur.stdout.toString('utf8').trim() !== url) await git(['remote', 'set-url', 'origin', url])
      await fetchRemote()
      return { remoteEmpty: !(await hasRemoteRef()) }
    },

    async pull(): Promise<PullResult> {
      await recover()
      const unfinished = existsSync(join(dir, '.git', 'MERGE_HEAD')) ? await headOrEmpty() : undefined
      const resumed = (await finishMerge()) ?? []
      const tooBig = await commitPending()
      await fetchRemote()
      if (!(await hasRemoteRef())) return { changed: [], conflicts: resumed }
      const before = unfinished ?? await headOrEmpty()
      try {
        const moved = await giveWay(tooBig)
        const merge = await exec([
          'merge', '--progress', '--no-edit', '--allow-unrelated-histories', '-m', `sync: ${machine} merge`, remoteRef,
        ])
        let conflicts: PullConflict[] = []
        if (merge.code !== 0) {
          if ((await unmerged()).size === 0) throw fail(['merge'], merge)
          conflicts = await resolveConflicts()
          await git(['commit', '-q', '--no-edit'])
        }
        const after = await headOrEmpty()
        return { changed: await changedBetween(before, after), conflicts: [...resumed, ...moved.filter((m) => !conflicts.some((c) => c.path === m.path)), ...conflicts] }
      } catch (e) {
        if (e instanceof SyncError) e.merging = true
        throw e
      }
    },

    async push(): Promise<PushResult> {
      await recover()
      const tooBig = await commitPending()
      const sent = await sendCommits()
      return tooBig.length > 0 ? { ...sent, tooBig } : sent
    },

    async status(): Promise<ProviderStatus> {
      if (!isRepo()) return { connected: false, dirty: 0, ahead: 0, behind: 0 }
      const cur = await exec(['remote', 'get-url', 'origin'])
      const connected = cur.code === 0
      const dirty = (await dirtyFiles()).length
      const headOk = await hasHead()
      const refOk = await hasRemoteRef()
      const ahead = !headOk ? 0 : refOk ? await count(`${remoteRef}..HEAD`) : await count('HEAD')
      const behind = !refOk ? 0 : headOk ? await count(`HEAD..${remoteRef}`) : await count(remoteRef)
      const out: ProviderStatus = { connected, dirty, ahead, behind }
      if (connected) out.url = maskUrl(cur.stdout.toString('utf8').trim())
      return out
    },

    async disconnect(): Promise<void> {
      if (!isRepo()) return
      if ((await exec(['remote', 'get-url', 'origin'])).code === 0) await git(['remote', 'remove', 'origin'])
    },
  }
}
