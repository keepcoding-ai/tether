// The pipe's key: who may speak to tetherd. Each tetherd draws a fresh 256-bit key once it owns the pipe and writes it to
// <home>/tetherd.key, readable only by the user who runs it (Windows: born with an explicit DACL of that user and
// SYSTEM, no inheritance; elsewhere: mode 0600 in a 0700 home). When the file cannot be made private, tetherd
// refuses to start (prepareKeyFile; elsewhere than Windows, a folder that is private already will do). A client proves it read the file without sending it, by a
// challenge-response over HMAC-SHA256, and tetherd proves the same to the client, so a program that took the pipe's name
// first (the pipe namespace is global to the machine) cannot pass for it:
//
//   client -> { t:'auth', nonce: cn }                     cn: 32 random bytes, hex
//   daemon -> { ok, auth: { nonce: sn, proof: Sd } }      Sd = HMAC(key, "tetherd-daemon\n" + cn + "\n" + sn)
//   client checks Sd, then
//   client -> { t:'hello', ..., proof: Sc }               Sc = HMAC(key, "tetherd-client\n" + sn + "\n" + cn)
//
// A client uses the key only when the FILE is the user's and nobody else can read or write it (readKeyFile): in a folder open to
// other accounts, one of them could have left a key of its own there and answered on the pipe with it.
//
// The two labels keep one side's answer from ever serving as the other's. The key is a secret: it never goes into a log
// line, an error message, a reply or stdout; only its path does.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { open, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentExecutor } from '../agents/agent-exec.ts'
import { readPrivateFile } from '../core/private-file.ts'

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

/** A key file that is there but that another account may have read or planted: the client does not use it. */
export class KeyRefusedError extends Error {
  constructor(path: string, why: string) {
    super(`recusei a chave em ${path}: ${why}. Outra conta da máquina pode ter lido ou trocado essa chave`)
    this.name = 'KeyRefusedError'
  }
}

/**
 * Reads a key file (64 hex); undefined when missing or malformed, KeyRefusedError when the file is not private to the user
 * (readPrivateFile). A key the previous versions wrote passes: the user's or Administrators', with or without inherited entries.
 */
export async function readKeyFile(path: string): Promise<Buffer | undefined> {
  const r = await readPrivateFile(path)
  if ('refused' in r) throw new KeyRefusedError(path, r.refused)
  const text = 'text' in r ? r.text.trim() : ''
  return NONCE_RE.test(text) ? Buffer.from(text, 'hex') : undefined
}

/** Constant-time comparison of a proof from the wire with the expected one. */
export function sameProof(got: unknown, want: string): boolean {
  if (typeof got !== 'string' || got.length !== want.length) return false
  return timingSafeEqual(Buffer.from(got, 'utf8'), Buffer.from(want, 'utf8'))
}

/** The key a client presents: read fresh at every connection (a restarted tetherd draws a new one). Throws like readKeyFile. */
export function readPipeKey(home: string): Promise<Buffer | undefined> {
  return readKeyFile(pipeKeyPath(home))
}

// The key file's native calls and the whoami / icacls children are made by the executor (createKeyFile, placeKeyFile, dropKeyFile and
// isPrivateFolder in src/exec/ops-os.ts): they block the calling thread, so tetherd's loop never makes them (test/unit/arch.sync-ratchet.test.ts).
// tetherd registers its worker executor; the hosts (tether-procd, tether-ptyd) use the inline fallback, as they do for killTree.

/** Bench only: TETHER_TEST_KEY_ACL_FAIL=1 makes creating the private key file fail, to prove what happens then. */
const ENV_TEST_ACL_FAIL = 'TETHER_TEST_KEY_ACL_FAIL'

/** Windows: the open handle of each staged file born private, from its birth until the rename or the discard (by staged path). */
const heldHandles = new Map<string, number>()

/**
 * A NEW empty file at `staged`, private. Windows: born with the DACL of the user and SYSTEM, never open to another account, and
 * held open so that nobody swaps it (src/exec/win-key-file.ts). Elsewhere: created 0600 and checked. Throws when it cannot be.
 */
async function createPrivate(staged: string): Promise<void> {
  if (process.env[ENV_TEST_ACL_FAIL] === '1') throw new Error(`falha simulada (${ENV_TEST_ACL_FAIL}=1)`)
  if (process.platform === 'win32') {
    heldHandles.set(staged, await agentExecutor().run('createKeyFile', [staged]))
    return
  }
  await createPlain(staged)
  await agentExecutor().run('restrictKeyFile', [staged])
}

/**
 * Whether only the user (and SYSTEM / Administrators) can reach the folder: Windows, every allow entry of its DACL, read as
 * SDDL (the same in every system language); elsewhere, no permission bit for group or others. Unreadable counts as not private.
 */
export async function folderIsPrivate(dir: string): Promise<boolean> {
  return agentExecutor().run('isPrivateFolder', [dir]).catch(() => false)
}

/** The key file could not be made private: the process refuses to serve. */
export class KeyNotPrivateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyNotPrivateError'
  }
}

/**
 * Makes a key file ready for `path` (in `home`) and returns its staged path, `<path>.<pid>-<rand>.new`: a NEW file, so nothing
 * planted is ever reused (a file another account left at the key's path, with its own entries and its own owner, is replaced
 * by the rename in fillKeyFile, never written into), private from its birth (createPrivate). When that fails, KeyNotPrivateError
 * says why. Windows: always, whatever the home: a folder that reads as private now may have been opened before, by someone who
 * kept a handle that can open it again. Elsewhere a plain new file is accepted in a folder private to the user. Runs before the process serves anything, so a refusal serves nothing. The key's own path
 * is not touched here: a process that then loses the pipe's race never removes the winner's key.
 */
export async function prepareKeyFile(home: string, path: string, log: (msg: string) => void): Promise<string> {
  const staged = stagedPath(path)
  try {
    await createPrivate(staged)
    return staged
  } catch (e) {
    const why = (e as Error).message
    await discardKeyFile(staged) // whatever the failure left is never used
    if (process.platform === 'win32') {
      throw new KeyNotPrivateError(`não consegui criar ${path} já legível só por você (${why}): recusei subir, porque outra conta da máquina `
        + 'poderia ler a chave. A pasta do tether (TETHER_HOME) precisa ficar num disco NTFS em que você possa escrever; se a causa for o koffi, reinstale o tether')
    }
    if (!(await folderIsPrivate(home))) {
      throw new KeyNotPrivateError(`não consegui deixar ${path} legível só por você (${why}), e a pasta ${home} não é privada: `
        + 'recusei subir, porque outra conta da máquina poderia ler a chave. Corrija as permissões da pasta ou aponte TETHER_HOME para uma pasta só sua')
    }
    log(`key: could not restrict ${path} (${why}); the folder ${home} is private to the user, so the key is written there`)
    const plain = stagedPath(path)
    await createPlain(plain)
    return plain
  }
}

const stagedPath = (path: string): string => `${path}.${process.pid}-${randomBytes(4).toString('hex')}.new`

/** A NEW empty file (`wx`: an existing one, planted or left, makes this throw and is never written into), with the folder's entries. */
async function createPlain(staged: string): Promise<void> {
  const fh = await open(staged, 'wx', 0o600)
  await fh.close()
}

/** Removes a staged key file that will not be used (the process failed to serve); a missing one is fine. */
export async function discardKeyFile(staged: string): Promise<void> {
  const handle = takeHandle(staged)
  if (handle !== undefined) await agentExecutor().run('dropKeyFile', [handle]).catch(() => {})
  await unlink(staged).catch(() => {})
}

/** The staged file's handle, given up by the map: whoever takes it ends it, once. */
function takeHandle(staged: string): number | undefined {
  const handle = heldHandles.get(staged)
  heldHandles.delete(staged)
  return handle
}

/**
 * Draws a key into the file prepareKeyFile staged and puts it at `path`, replacing whatever was there (the old key, or a file
 * someone planted). Called once the process owns its pipe: one that lost the race never replaces the winner's. A client reads
 * either the whole old key or the whole new one, never half a file. Throws (and the caller stops serving) when the rename fails.
 */
export async function fillKeyFile(path: string, staged: string): Promise<Buffer> {
  const key = randomBytes(32)
  const handle = takeHandle(staged)
  if (handle !== undefined) {
    try {
      await agentExecutor().run('placeKeyFile', [handle, path, key.toString('hex')])
      return key
    } catch (e) {
      await discardKeyFile(staged)
      throw new KeyNotPrivateError(`não consegui pôr a chave nova em ${path} (${(e as Error).message}): recusei servir. Apague o arquivo e suba de novo`)
    }
  }
  if (process.platform === 'win32') { // no file born private, no key: a plain one is never filled
    await discardKeyFile(staged)
    throw new KeyNotPrivateError(`não consegui escrever a chave nova para ${path} (o arquivo preparado não está aberto por este processo): recusei servir`)
  }
  try {
    await writeFile(staged, key.toString('hex'), { encoding: 'utf8', mode: 0o600 })
  } catch (e) {
    await discardKeyFile(staged)
    throw new KeyNotPrivateError(`não consegui escrever a chave nova para ${path} (${(e as Error).message}): recusei servir`)
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(staged, path)
      return key
    } catch (e) {
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) {
        await discardKeyFile(staged)
        throw new KeyNotPrivateError(`não consegui pôr a chave nova em ${path} (${(e as Error).message}): recusei servir. Apague o arquivo e suba de novo`)
      }
      await new Promise((r) => setTimeout(r, 50))
    }
  }
}
