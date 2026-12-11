// Where the sync key lives: outside the sync folder, protected by the system, per tether home.
//   Windows: <home>/sync-key.dpapi, the key ring sealed by DPAPI for the current user (Windows PowerShell's ProtectedData).
//   macOS:   the login Keychain (`security`), service `tether-sync`, account derived from the home.
//   Linux:   libsecret (`secret-tool`), same names; without it, <home>/sync-key.secret with mode 0600 and a warning.
// The key crosses into the helper processes only through stdin, never through argv or env; nothing here writes it to a log,
// stdout or an error message (helper stderr is never repeated). The ring is created on first need (ensureRing); the
// pairing of machines uses encodeKey / importKey. Once the sync passphrase was typed on this machine the ring also keeps
// its lock (seal.ts RingLock), so the ring in the folder (keyring.ts) is kept up to date without asking it again.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { decodeKey, encodeKey, KEY_BYTES, newKey, type KeyRing, type RingLock, type SyncKey } from './seal.ts'

export interface KeyStore {
  /** Where the key lives, for messages (never the key). */
  readonly where: string
  /** The ring, or undefined when this machine has no key yet. Throws KeyStoreError when the store cannot be read. */
  load(): Promise<KeyRing | undefined>
  save(ring: KeyRing): Promise<void>
  /** Set when the store had to use something weaker than the system's protection. */
  warning(): string | undefined
}

export class KeyStoreError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyStoreError'
  }
}

const RING_HEAD = 'tether-sync-ring:v1'
/** A ring that carries the lock of the sync passphrase (an older tether refuses it instead of dropping the lock). */
const RING_HEAD_LOCKED = 'tether-sync-ring:v2'
const LOCK_PREFIX = 'lock:'

const unreadable = (): KeyStoreError => new KeyStoreError('a chave de sincronização guardada nesta máquina está ilegível')

function encodeLock(l: RingLock): string {
  return `${LOCK_PREFIX}${l.salt.toString('base64url')}:${l.kdf.N}:${l.kdf.r}:${l.kdf.p}:${l.kek.toString('base64url')}`
}

function decodeLock(line: string): RingLock {
  const m = /^lock:([A-Za-z0-9_-]{16,}):(\d+):(\d+):(\d+):([A-Za-z0-9_-]{43})$/.exec(line)
  if (!m) throw unreadable()
  const kek = Buffer.from(m[5]!, 'base64url')
  if (kek.length !== KEY_BYTES) throw unreadable()
  return { salt: Buffer.from(m[1]!, 'base64url'), kdf: { N: Number(m[2]), r: Number(m[3]), p: Number(m[4]) }, kek }
}

/**
 * The ring as stored text: a header line, then one key per line (the first one seals), then the passphrase's lock when the
 * ring has one (header v2).
 */
export function encodeRing(ring: KeyRing): string {
  return [ring.lock ? RING_HEAD_LOCKED : RING_HEAD, ...ring.keys.map(encodeKey), ...(ring.lock ? [encodeLock(ring.lock)] : [])].join('\n')
}

export function decodeRing(text: string): KeyRing {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const locked = lines[0] === RING_HEAD_LOCKED
  if (lines[0] !== RING_HEAD && !locked) throw unreadable()
  const keys: SyncKey[] = []
  let lock: RingLock | undefined
  for (const line of lines.slice(1)) {
    if (locked && line.startsWith(LOCK_PREFIX) && !lock) { lock = decodeLock(line); continue }
    try { keys.push(decodeKey(line)) } catch { throw unreadable() }
  }
  if (keys.length === 0) throw new KeyStoreError('a chave de sincronização guardada nesta máquina está vazia')
  return lock ? { keys, lock } : { keys }
}

/** The ring of this machine, drawing a new key and saving it the first time. */
export async function ensureRing(store: KeyStore): Promise<KeyRing> {
  const ring = await store.load()
  if (ring) return ring
  const fresh: KeyRing = { keys: [newKey()] }
  await store.save(fresh)
  return fresh
}

/** The key that seals, as text (`tsk1:…`), for pairing another machine. The caller must not log it. */
export function exportKey(ring: KeyRing): string {
  const key = ring.keys[0]
  if (!key) throw new KeyStoreError('não há chave de sincronização nesta máquina')
  return encodeKey(key)
}

/**
 * Adds a key given as text (`tsk1:…`) to this machine's ring and makes it the one that seals; the keys already here stay, so
 * what they sealed still opens. Returns the kid. A bad text throws without repeating it.
 */
export async function importKey(store: KeyStore, text: string): Promise<string> {
  const key = decodeKey(text)
  const ring = await store.load()
  const others = (ring?.keys ?? []).filter((k) => k.kid !== key.kid)
  await store.save({ keys: [key, ...others], ...(ring?.lock ? { lock: ring.lock } : {}) })
  return key.kid
}

/** A store in memory (tests, or a caller that keeps the ring itself). */
export function memoryKeyStore(initial?: KeyRing): KeyStore & { saves: number } {
  let ring = initial
  const store = {
    where: 'memória',
    saves: 0,
    load: async () => ring,
    save: async (r: KeyRing) => { ring = { keys: [...r.keys], ...(r.lock ? { lock: r.lock } : {}) }; store.saves++ },
    warning: () => undefined,
  }
  return store
}

// ---------- the system stores ----------

export interface RunResult { code: number | null; stdout: string; missing?: true }
/** Runs a helper with `input` on stdin. Never rejects; stderr is dropped on purpose (it could echo what came in). */
export type Runner = (cmd: string, args: readonly string[], input?: string) => Promise<RunResult>

export const runHelper: Runner = (cmd, args, input) =>
  new Promise((done) => {
    const child = execFile(cmd, [...args], { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return done({ code: null, stdout: '', missing: true })
      const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : 1) : 0
      done({ code, stdout: String(stdout) })
    })
    child.stdin?.on('error', () => { /* the helper went away early; its exit code says so */ })
    child.stdin?.end(input ?? '')
  })

export interface SystemKeyStoreOpts {
  platform?: NodeJS.Platform
  run?: Runner
  /** Windows: the system root (powershell.exe is taken from there, never from PATH). */
  systemRoot?: string
}

const SERVICE = 'tether-sync'

/** One account per tether home: a test home never reads or overwrites the person's key. */
export function accountOf(home: string): string {
  return `ring-${createHash('sha256').update(resolve(home)).digest('hex').slice(0, 16)}`
}

async function writePrivate(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, text, { mode: 0o600 })
  await chmod(tmp, 0o600).catch(() => undefined)
  await rename(tmp, file)
}

async function readOptional(file: string): Promise<string | undefined> {
  try { return await readFile(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new KeyStoreError(`não consegui ler a chave de sincronização em ${file}`)
  }
}

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
const unb64 = (s: string): string => Buffer.from(s.trim(), 'base64').toString('utf8')

/** The PowerShell that seals (Protect) or opens (Unprotect) stdin's base64 with DPAPI, current user, and writes base64. */
function dpapiScript(op: 'Protect' | 'Unprotect'): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$in = [Console]::In.ReadToEnd().Trim()',
    "$entropy = [Text.Encoding]::UTF8.GetBytes('tether-sync-v1')",
    `$out = [Security.Cryptography.ProtectedData]::${op}([Convert]::FromBase64String($in), $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ')
}

function dpapiStore(home: string, run: Runner, systemRoot: string): KeyStore {
  const file = join(home, 'sync-key.dpapi')
  const ps = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const call = async (op: 'Protect' | 'Unprotect', input: string): Promise<string> => {
    const encoded = Buffer.from(dpapiScript(op), 'utf16le').toString('base64')
    const r = await run(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], input)
    if (r.missing) throw new KeyStoreError(`não achei o Windows PowerShell (${ps}) para proteger a chave de sincronização com o DPAPI`)
    if (r.code !== 0 || r.stdout.trim() === '') throw new KeyStoreError(`o DPAPI do Windows recusou ${op === 'Protect' ? 'proteger' : 'abrir'} a chave de sincronização (código ${r.code ?? '?'}); confira se é o mesmo usuário do Windows que a criou`)
    return r.stdout.trim()
  }
  return {
    where: `DPAPI do usuário do Windows (${file})`,
    async load() {
      const blob = await readOptional(file)
      if (blob === undefined || blob.trim() === '') return undefined
      return decodeRing(unb64(await call('Unprotect', blob.trim())))
    },
    async save(ring) {
      const blob = await call('Protect', b64(encodeRing(ring)))
      await mkdir(home, { recursive: true })
      await writePrivate(file, blob + '\n')
    },
    warning: () => undefined,
  }
}

function keychainStore(home: string, run: Runner): KeyStore {
  const account = accountOf(home)
  const security = '/usr/bin/security'
  return {
    where: `Keychain do macOS (serviço ${SERVICE}, conta ${account})`,
    async load() {
      const r = await run(security, ['find-generic-password', '-s', SERVICE, '-a', account, '-w'])
      if (r.missing) throw new KeyStoreError('não achei o comando security do macOS para ler a chave de sincronização')
      if (r.code === 44) return undefined // errSecItemNotFound
      if (r.code !== 0) throw new KeyStoreError(`o Keychain recusou ler a chave de sincronização (código ${r.code ?? '?'}); confira se o Keychain está desbloqueado`)
      return decodeRing(unb64(r.stdout))
    },
    async save(ring) {
      // `security -i` reads the command from stdin: the secret never shows in the process list.
      const r = await run(security, ['-i'], `add-generic-password -U -s ${SERVICE} -a ${account} -l tether-sync -w ${b64(encodeRing(ring))}\n`)
      if (r.missing) throw new KeyStoreError('não achei o comando security do macOS para guardar a chave de sincronização')
      if (r.code !== 0) throw new KeyStoreError(`o Keychain recusou guardar a chave de sincronização (código ${r.code ?? '?'}); confira se o Keychain está desbloqueado`)
    },
    warning: () => undefined,
  }
}

function secretServiceStore(home: string, run: Runner): KeyStore {
  const account = accountOf(home)
  const file = join(home, 'sync-key.secret')
  let warn: string | undefined
  const fallback = (): void => {
    warn = `sem libsecret (secret-tool) nesta máquina: a chave de sincronização está num arquivo só seu (${file}, modo 0600), sem a proteção do sistema`
  }
  return {
    where: `libsecret (serviço ${SERVICE}, conta ${account}), ou ${file}`,
    async load() {
      const r = await run('secret-tool', ['lookup', 'service', SERVICE, 'account', account])
      if (!r.missing && r.code === 0 && r.stdout.trim() !== '') return decodeRing(unb64(r.stdout))
      const text = await readOptional(file)
      if (text === undefined || text.trim() === '') return undefined
      fallback()
      return decodeRing(unb64(text))
    },
    async save(ring) {
      const secret = b64(encodeRing(ring))
      const r = await run('secret-tool', ['store', `--label=${SERVICE}`, 'service', SERVICE, 'account', account], secret)
      if (!r.missing && r.code === 0) return
      await mkdir(home, { recursive: true })
      await writePrivate(file, secret + '\n')
      fallback()
    },
    warning: () => warn,
  }
}

/** The system's store for this tether home. */
export function systemKeyStore(home: string, opts: SystemKeyStoreOpts = {}): KeyStore {
  const platform = opts.platform ?? process.platform
  const run = opts.run ?? runHelper
  if (platform === 'win32') return dpapiStore(home, run, opts.systemRoot ?? process.env.SystemRoot ?? 'C:\\Windows')
  if (platform === 'darwin') return keychainStore(home, run)
  return secretServiceStore(home, run)
}
