// The pipe's key: who may speak to tetherd. Each tetherd draws a fresh 256-bit key once it owns the pipe and writes it to
// <home>/tetherd.key, readable only by the user who runs it (Windows: an explicit DACL with that user and SYSTEM, no
// inheritance; elsewhere: mode 0600 in a 0700 home), born in the private <home>/.key-staging and renamed into place. When
// the file cannot be made private, the key goes in only if the
// folder is private already; otherwise tetherd refuses to start (prepareKeyFile). A client proves it read the file without sending it, by a
// challenge-response over HMAC-SHA256, and tetherd proves the same to the client, so a program that took the pipe's name
// first (the pipe namespace is global to the machine) cannot pass for it:
//
//   client -> { t:'auth', nonce: cn }                     cn: 32 random bytes, hex
//   daemon -> { ok, auth: { nonce: sn, proof: Sd } }      Sd = HMAC(key, "tetherd-daemon\n" + cn + "\n" + sn)
//   client checks Sd, then
//   client -> { t:'hello', ..., proof: Sc }               Sc = HMAC(key, "tetherd-client\n" + sn + "\n" + cn)
//
// The two labels keep one side's answer from ever serving as the other's. The key is a secret: it never goes into a log
// line, an error message, a reply or stdout; only its path does.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { agentExecutor } from '../agents/agent-exec.ts'

export const PIPE_KEY_FILE = 'tetherd.key'
const NONCE_BYTES = 32
const NONCE_RE = /^[0-9a-f]{64}$/

export function pipeKeyPath(home: string): string {
  return join(home, PIPE_KEY_FILE)
}

/** The pipes a tetherd in THIS process serves, with their home: a client in the same process finds the key without being told the home. */
const servedHomes = new Map<string, string>()

export function servePipeHome(pipe: string, home: string): void {
  servedHomes.set(pipe, home)
}

export function unservePipeHome(pipe: string, home: string): void {
  if (servedHomes.get(pipe) === home) servedHomes.delete(pipe)
}

/** The home of a pipe served in this process, if any. */
export function servedHome(pipe: string): string | undefined {
  return servedHomes.get(pipe)
}

/** The pipe a tetherd in this process serves for `home` (what a helper it spawns must dial), if any. */
export function servedPipeOf(home: string): string | undefined {
  for (const [pipe, h] of servedHomes) if (h === home) return pipe
  return undefined
}

export function newNonce(): string {
  return randomBytes(NONCE_BYTES).toString('hex')
}

export function isNonce(x: unknown): x is string {
  return typeof x === 'string' && NONCE_RE.test(x)
}

function mac(key: Buffer, label: string, a: string, b: string): string {
  return createHmac('sha256', key).update(`${label}\n${a}\n${b}`).digest('hex')
}

/**
 * Who the handshake is with: tetherd's pipe ('tetherd') or a host's (tether-procd, tether-ptyd: 'tether-host'). The scope
 * is part of every label, so a proof made for one kind of pipe never passes on another even if two keys were ever equal.
 */
export type KeyScope = 'tetherd' | 'tether-host'

/** What the server answers to the client's nonce. */
export function daemonProof(key: Buffer, clientNonce: string, daemonNonce: string, scope: KeyScope = 'tetherd'): string {
  return mac(key, `${scope}-daemon`, clientNonce, daemonNonce)
}

/** What the client sends in its hello. */
export function clientProof(key: Buffer, clientNonce: string, daemonNonce: string, scope: KeyScope = 'tetherd'): string {
  return mac(key, `${scope}-client`, daemonNonce, clientNonce)
}

/**
 * A host's own key (tether-procd, tether-ptyd), one file per pipe: <home>/host-<16 hex of sha256(pipe)>.key. Own keys,
 * not derived from tetherd's: a host outlives tetherd (the panes survive a tetherd restart) while tetherd draws a new key
 * at every start, so a derived key would lock tetherd out of the host it must re-adopt.
 */
export function hostKeyPath(home: string, pipe: string): string {
  return join(home, `host-${createHash('sha256').update(pipe).digest('hex').slice(0, 16)}.key`)
}

/** Reads a key file (64 hex); undefined when missing or malformed. */
export async function readKeyFile(path: string): Promise<Buffer | undefined> {
  try {
    const text = (await readFile(path, 'utf8')).trim()
    return /^[0-9a-f]{64}$/.test(text) ? Buffer.from(text, 'hex') : undefined
  } catch {
    return undefined
  }
}

/** Constant-time comparison of a proof from the wire with the expected one. */
export function sameProof(got: unknown, want: string): boolean {
  if (typeof got !== 'string' || got.length !== want.length) return false
  return timingSafeEqual(Buffer.from(got, 'utf8'), Buffer.from(want, 'utf8'))
}

/** The key a client presents: read fresh at every connection (a restarted tetherd draws a new one). */
export function readPipeKey(home: string): Promise<Buffer | undefined> {
  return readKeyFile(pipeKeyPath(home))
}

// The whoami / icacls children are created by the executor (restrictKeyFile and isPrivateFolder in src/exec/ops-os.ts):
// CreateProcess runs on the calling thread, so tetherd's loop never does it (test/unit/arch.sync-ratchet.test.ts). tetherd
// registers its worker executor; the hosts (tether-procd, tether-ptyd) use the inline fallback, as they do for killTree.

/** Bench only: TETHER_TEST_KEY_ACL_FAIL=1 makes making the staging folder private fail, to prove what happens then. */
const ENV_TEST_ACL_FAIL = 'TETHER_TEST_KEY_ACL_FAIL'

/** The folder, inside the home, where key files are born before the rename to their path (same volume, so the rename is atomic). */
export const KEY_STAGING_DIR = '.key-staging'

export function keyStagingDir(home: string): string {
  return join(home, KEY_STAGING_DIR)
}

/**
 * The staging folder, private before any file is born in it (restrictKeyDir in src/exec/ops-os.ts): one this process creates
 * now is locked (the user and SYSTEM, inherited by files, no inheritance from the home, the user as owner) and read back; one
 * found there is never repaired and is accepted only if its DACL is already exact. A link or a file at its name refuses.
 */
async function privateStagingDir(home: string): Promise<string> {
  const dir = keyStagingDir(home)
  let created = false
  try {
    await mkdir(dir, { mode: 0o700 })
    created = true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    const st = await lstat(dir)
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${dir} não é uma pasta comum (link ou arquivo): recusei usá-la`)
  }
  if (process.env[ENV_TEST_ACL_FAIL] === '1') throw new Error(`falha simulada (${ENV_TEST_ACL_FAIL}=1)`)
  await agentExecutor().run('restrictKeyDir', [dir, created])
  return dir
}

/**
 * The staged file's own entries, protected, read back pinned to the user (restrictKeyFile in src/exec/ops-os.ts); 0600 elsewhere.
 * A file born with anything but the user, SYSTEM and Administrators refuses: whoever had access at its birth may hold a handle.
 */
async function restrictKeyFile(path: string): Promise<void> {
  await agentExecutor().run('restrictKeyFile', [path])
}

/**
 * Whether only the user (and SYSTEM / Administrators) can reach the folder: Windows, every allow entry of its DACL, read as
 * SDDL (the same in every system language); elsewhere, no permission bit for group or others. Unreadable counts as not private.
 */
export async function folderIsPrivate(dir: string): Promise<boolean> {
  return agentExecutor().run('isPrivateFolder', [dir]).catch(() => false)
}

/** The key file could not be made private and its folder is not private either: the process refuses to serve. */
export class KeyNotPrivateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyNotPrivateError'
  }
}

/**
 * Makes a key file ready for `path` (in `home`) and returns its staged path, `<home>/.key-staging/<name>.<pid>-<rand>.new`.
 * The staging folder is private before the file is born (privateStagingDir), so the file never exists, not for an instant,
 * with entries open to another account (one that opened a handle then would keep it through any later restriction, the write
 * and the rename). The file is NEW (`wx`: nothing planted is ever reused; a file another account left at the key's path is
 * replaced by the rename in fillKeyFile, never written into), held open by this process until the rename, given its own
 * protected entries and read back (restrictKeyFile). When the folder or the file cannot be made private, the key is accepted
 * only in a home private to the user already (the default home is), born there with the home's entries; otherwise
 * KeyNotPrivateError says what to do. Runs before the process serves anything, so a refusal serves nothing. The key's own
 * path is not touched here: a process that then loses the pipe's race never removes the winner's key.
 */
export async function prepareKeyFile(home: string, path: string, log: (msg: string) => void): Promise<string> {
  let staged: string | undefined
  try {
    const dir = await privateStagingDir(home)
    staged = await createStaged(join(dir, basename(path)))
    await restrictKeyFile(staged)
    return staged
  } catch (e) {
    const why = (e as Error).message
    // A file that failed its check is never used (whoever had access at its birth may hold a handle); one that cannot be
    // removed refuses and names the path left behind.
    if (staged) await discardKeyFile(staged, e)
    if (!(await folderIsPrivate(home))) {
      throw new KeyNotPrivateError(`não consegui deixar ${path} legível só por você (${why}), e a pasta ${home} não é privada: `
        + 'recusei subir, porque outra conta da máquina poderia ler a chave. Corrija as permissões da pasta ou aponte TETHER_HOME para uma pasta só sua')
    }
    log(`key: could not restrict ${path} (${why}); the folder ${home} is private to the user, so the key is written there`)
    return createStaged(path)
  }
}

/** The staged files this process holds open (by staged path), from their birth until the rename or the discard. */
const stagedHandles = new Map<string, FileHandle>()

/**
 * A NEW empty file at `<base>.<pid>-<rand>.new` (`wx`: an existing one, planted or left, makes this throw and is never written
 * into), kept open: the key is written through this handle, never by reopening the path.
 */
async function createStaged(base: string): Promise<string> {
  const staged = `${base}.${process.pid}-${randomBytes(4).toString('hex')}.new`
  stagedHandles.set(staged, await open(staged, 'wx', 0o600))
  return staged
}

/**
 * Removes a staged key file that will not be used (the process failed to serve); a missing one is fine. When it cannot be
 * removed it throws KeyNotPrivateError naming the file left behind (with `cause`, the failure that led here).
 */
export async function discardKeyFile(staged: string, cause?: unknown): Promise<void> {
  const fh = stagedHandles.get(staged)
  stagedHandles.delete(staged)
  await fh?.close().catch(() => {})
  try {
    await unlink(staged)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    const before = cause === undefined ? '' : `${(cause as Error)?.message ?? String(cause)}; `
    throw new KeyNotPrivateError(`${before}não consegui apagar o arquivo de chave descartado ${staged} (${(e as Error).message}): recusei subir. Apague-o à mão`)
  }
}

/**
 * Draws a key into the file prepareKeyFile staged (through the handle opened at its birth) and puts it at `path`, replacing
 * whatever was there (the old key, or a file someone planted). The rename stays on the volume and carries the file with its
 * own protected entries. Called once the process owns its pipe: one that lost the race never replaces the winner's. A client
 * reads either the whole old key or the whole new one, never half a file. Throws (and the caller stops serving) when the write
 * or the rename fails.
 */
export async function fillKeyFile(path: string, staged: string): Promise<Buffer> {
  const key = randomBytes(32)
  const fh = stagedHandles.get(staged)
  if (!fh) {
    const lost = new KeyNotPrivateError(`não consegui escrever a chave nova para ${path} (o arquivo preparado não está aberto por este processo): recusei servir`)
    await discardKeyFile(staged, lost)
    throw lost
  }
  try {
    await fh.write(key.toString('hex'), 0, 'utf8')
  } catch (e) {
    await discardKeyFile(staged, e)
    throw new KeyNotPrivateError(`não consegui escrever a chave nova para ${path} (${(e as Error).message}): recusei servir`)
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(staged, path)
      stagedHandles.delete(staged)
      await fh.close().catch(() => {})
      return key
    } catch (e) {
      // Windows: a reader that opened the old key without delete sharing holds it for a moment.
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) {
        const failed = new KeyNotPrivateError(`não consegui pôr a chave nova em ${path} (${(e as Error).message}): recusei servir. Apague o arquivo e suba de novo`)
        await discardKeyFile(staged, failed)
        throw failed
      }
      await new Promise((r) => setTimeout(r, 50))
    }
  }
}
