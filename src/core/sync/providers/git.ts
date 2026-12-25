// Git provider: the sync folder is a git repo whose `origin` is the remote. Credentials are the machine's own
// git credentials (helper, ssh agent); we never prompt and never put a secret anywhere. Conflicts are resolved
// per file with "the remote wins", after the local version is saved in the trash.
// Every git call runs isolated from the person's git setup (ISOLATION below): what reaches the remote (credentials, proxy,
// certificates, url rewrites, ssh) is inherited; what could stop or change a commit (hooks, signing, fsmonitor, global
// ignores and attributes, merge policy, colour, a GIT_DIR left in the environment) is overridden. Before each commit of
// local changes the tether's own pre-commit runs in this process (`guard`): it refuses a sealed field or a sync key in clear.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { retryBusy } from '../../../exec/atomic-write-async.ts'
import { SYNC_EXTENSIONS_DIR } from '../../storage/areas.ts'
import { guardFiles } from '../keyring.ts'
import { guardMessage, type GuardFinding } from '../seal.ts'
import {
  SyncError,
  type ConnectResult,
  type ProviderStatus,
  type PullConflict,
  type PullResult,
  type PushResult,
  type SyncProvider,
} from '../provider.ts'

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
  timeoutMs?: number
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
 * endings): every file is stored and checked out byte for byte, and merged by git's own rules.
 */
const RAW_ATTRIBUTES = '* -text !eol -ident !filter !working-tree-encoding !merge\n'

/** Every file of the folder but the temps of a write in flight (all of tether's atomic writes end the temp in `.tmp`). */
const NO_TEMPS = ':(exclude,glob)**/*.tmp'

/** The pre-commit reads the staged files in batches of about this many bytes: attachments are not all in memory at once. */
const GUARD_BATCH_BYTES = 32 * 1024 * 1024

/** Where the isolation lives inside the repo's .git (never committed): an empty hooks folder and an empty file. */
const ISOLATION_DIR = ['.git', 'tether']

/**
 * The `-c` overrides every call carries (command-line config wins over system, global, includes and the repo's own).
 * `<hooks>` and `<empty>` are tether's own empty hooks folder and empty file. Kept on purpose: credential.*, http.*,
 * url.*.insteadOf, core.sshCommand, safe.directory, transfer.fsckObjects (how to reach and trust the remote). Aliases
 * cannot shadow the built-in commands used here, so they need no override.
 */
export function isolationArgs(hooks: string, empty: string): string[] {
  const pairs = [
    `core.hooksPath=${hooks}`, // no foreign hook (husky, gitleaks, a global secret guard, git-lfs) runs
    `core.excludesFile=${empty}`, // a global ignore must not silently drop entity files
    `core.attributesFile=${empty}`, // no global attributes: no filter (lfs, clean/smudge), no eol conversion, no diff driver
    'core.fsmonitor=false', // no fsmonitor hook or daemon
    'core.autocrlf=false',
    'core.safecrlf=false',
    'core.quotepath=false',
    'core.longpaths=true', // Windows: deep entity paths
    'commit.gpgSign=false', // no signing: no gpg/ssh prompt, no missing key
    'tag.gpgSign=false',
    'push.gpgSign=false',
    'merge.ff=true', // a global merge.ff=only would refuse the sync merge
    'merge.renames=false', // files join by path: a removed file and a similar new one are not the same thing
    'merge.directoryRenames=false',
    'merge.verifySignatures=false', // a global true would refuse unsigned remote commits
    'color.ui=false', // plain output to parse
    'status.renames=false',
    'user.name=tether',
    'user.email=tether@localhost',
    'user.useConfigOnly=false',
  ]
  return pairs.flatMap((p) => ['-c', p])
}

/** The GIT_* variables that still reach git: where the person's config lives and how to reach the remote. */
export const KEPT_GIT_ENV: readonly string[] = [
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_ASKPASS', 'GIT_PROXY_COMMAND',
  'GIT_SSL_NO_VERIFY', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_HTTP_PROXY_AUTHMETHOD', 'GIT_EXEC_PATH',
]

/** The environment of every git call: the person's, minus GIT_* that would point git elsewhere, plus tether's identity. */
export function gitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(base)) {
    if (/^GIT_/i.test(k) && !KEPT_GIT_ENV.includes(k.toUpperCase())) continue // GIT_DIR, GIT_INDEX_FILE, GIT_CONFIG_PARAMETERS, GIT_AUTHOR_*…
    out[k] = v
  }
  return {
    ...out,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    GIT_AUTHOR_NAME: 'tether',
    GIT_AUTHOR_EMAIL: 'tether@localhost',
    GIT_COMMITTER_NAME: 'tether',
    GIT_COMMITTER_EMAIL: 'tether@localhost',
    LC_ALL: 'C',
    LANGUAGE: 'C',
  }
}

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
  const branch = opts.branch ?? 'main'
  const gitBin = opts.git ?? 'git'
  const now = opts.now ?? Date.now
  const timeout = opts.timeoutMs ?? 60_000
  const remoteRef = `origin/${branch}`
  const guard = opts.guard === undefined ? guardFiles : opts.guard
  const isoDir = join(dir, ...ISOLATION_DIR)
  const hooksDir = join(isoDir, 'hooks')
  const emptyFile = join(isoDir, 'empty')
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

  function exec(args: string[]): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      execFile(
        gitBin,
        [...base, ...args],
        {
          cwd: dir,
          timeout,
          encoding: 'buffer',
          windowsHide: true,
          maxBuffer: 256 * 1024 * 1024,
          env,
        },
        (err, stdout, stderr) => {
          const errText = stderr.toString('utf8')
          if (!err) return resolve({ code: 0, stdout, stderr: errText })
          const e = err as NodeJS.ErrnoException & { killed?: boolean }
          if (e.code === 'ENOENT') {
            return reject(new SyncError('git-missing', `git não encontrado (${gitBin})`))
          }
          if (e.killed) return reject(new SyncError('network', `o git não respondeu em ${Math.round(timeout / 1000)}s`))
          const code = typeof e.code === 'number' ? e.code : 1
          resolve({ code, stdout, stderr: errText })
        },
      )
    })
  }

  function fail(args: string[], r: RunResult): SyncError {
    const cause = causeOf(r.stderr)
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
    const check = (): void => { findings.push(...guard(batch)); batch = []; size = 0 }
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
  async function git(args: string[]): Promise<string> {
    const r = await exec(args)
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

  /** Commits whatever is pending in the folder. Returns true when a commit was made. */
  async function commitPending(): Promise<boolean> {
    ensureIsolation()
    await git(['add', '-A', '--', '.', NO_TEMPS])
    // A .gitignore the repo carries must not hold back an extension's file (an attachment `x.log`) without a word.
    if (existsSync(join(dir, SYNC_EXTENSIONS_DIR))) {
      const ignored = await git(['ls-files', '-o', '-i', '--exclude-standard', '-z', '--', SYNC_EXTENSIONS_DIR])
      if (ignored.split('\0').some((f) => f !== '' && !f.endsWith('.tmp'))) await git(['add', '-A', '-f', '--', SYNC_EXTENSIONS_DIR, NO_TEMPS])
    }
    // What is staged decides, not the folder: a write that lands after the add waits for the next commit.
    if ((await git(['diff', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z'])) === '') return false
    await preCommit()
    await git(['commit', '-q', '-m', `sync: ${machine}`])
    return true
  }

  async function fetchRemote(): Promise<void> {
    await git(['fetch', '-q', 'origin'])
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

  async function resolveConflicts(): Promise<PullConflict[]> {
    const stamp = new Date(now()).toISOString().replace(/:/g, '')
    const conflicts: PullConflict[] = []
    for (const [path, stages] of [...(await unmerged())].sort(([a], [b]) => (a < b ? -1 : 1))) {
      let trashed = false
      const trash = (folder: string, bytes: Buffer): void => {
        const target = join(trashDir, folder, ...path.split('/'))
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, bytes)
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
      if (ours) trash(stamp, ours)
      // The remote's version takes the place in one rename, right after the last look at what is there: a local write that
      // landed since the merge goes to the trash too, never under it.
      const file = join(dir, ...path.split('/'))
      if (theirs) {
        const incoming = join(isoDir, 'incoming')
        writeFileSync(incoming, theirs)
        await mkdir(dirname(file), { recursive: true })
        const late = await lateWrite(file, [ours, theirs])
        if (late) trash(`${stamp}-late`, late)
        await retryBusy(() => rename(incoming, file))
        await git(['add', '-f', '--', path])
      } else {
        const late = await lateWrite(file, [ours])
        if (late) trash(`${stamp}-late`, late)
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

  async function headOrEmpty(): Promise<string> {
    return (await hasHead()) ? (await git(['rev-parse', 'HEAD'])).trim() : EMPTY_TREE
  }

  return {
    kind: 'git',

    async connect(): Promise<ConnectResult> {
      mkdirSync(dir, { recursive: true })
      if (!isRepo()) await git(['init', '-q', '--template=', '-b', branch])
      ensureIsolation()
      const cur = await exec(['remote', 'get-url', 'origin'])
      if (cur.code !== 0) await git(['remote', 'add', 'origin', url])
      else if (cur.stdout.toString('utf8').trim() !== url) await git(['remote', 'set-url', 'origin', url])
      await fetchRemote()
      return { remoteEmpty: !(await hasRemoteRef()) }
    },

    async pull(): Promise<PullResult> {
      const unfinished = existsSync(join(dir, '.git', 'MERGE_HEAD')) ? await headOrEmpty() : undefined
      const resumed = (await finishMerge()) ?? []
      await commitPending()
      await fetchRemote()
      if (!(await hasRemoteRef())) return { changed: [], conflicts: resumed }
      const before = unfinished ?? await headOrEmpty()
      try {
        const merge = await exec([
          'merge', '--no-edit', '--allow-unrelated-histories', '-m', `sync: ${machine} merge`, remoteRef,
        ])
        let conflicts: PullConflict[] = []
        if (merge.code !== 0) {
          if ((await unmerged()).size === 0) throw fail(['merge'], merge)
          conflicts = await resolveConflicts()
          await git(['commit', '-q', '--no-edit'])
        }
        const after = await headOrEmpty()
        return { changed: await changedBetween(before, after), conflicts: [...resumed, ...conflicts] }
      } catch (e) {
        if (e instanceof SyncError) e.merging = true
        throw e
      }
    },

    async push(): Promise<PushResult> {
      await commitPending()
      if (!(await hasHead())) return { pushed: false }
      const ahead = (await hasRemoteRef()) ? await count(`${remoteRef}..HEAD`) : await count('HEAD')
      if (ahead === 0) return { pushed: false }
      const args = ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]
      const r = await exec(args)
      if (r.code === 0) {
        await exec(['update-ref', `refs/remotes/${remoteRef}`, 'HEAD']) // keep the tracking ref honest if fetch refspec is odd
        return { pushed: true }
      }
      if (/non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i.test(r.stderr) && !/permission|denied|authentication/i.test(r.stderr)) {
        return { pushed: false, reason: 'behind' }
      }
      throw fail(args, r)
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
