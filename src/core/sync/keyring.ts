// The sync passphrase: the whole key ring travels in the sync folder as keyring.json, locked by a key derived from a
// passphrase the person chooses once, so a new machine (or a restored tether) opens every sealed field after typing it
// once, and keeps the ring, with the lock, in the system's store from then on (keystore.ts): no machine asks it again.
//   keyring.json = { format, v, note, kdf: { name: 'scrypt', N, r, p, salt }, cipher: 'aes-256-gcm', kids, nonce, box }
//   kek  = scrypt(passphrase NFC, salt, 32 bytes, N, r, p)      (DEFAULT_KDF: N 2^17, r 8, p 1 → 128 MiB, ~0.3 s)
//   box  = AES-256-GCM(kek, nonce, JSON { keys: [tsk1…] }) ‖ tag, with every other field of the file as the AAD
// `kids` are the keys' ids (a hash of each key, never the key; they already ride in every enc:v1 value): a machine sees
// whether its keys are in the ring without the passphrase. A machine that typed the passphrase keeps `kek` (RingLock) and
// joins its own keys to the folder's ring at every sync (reconcileKeyring), so two machines that sealed with keys of their
// own (M1) both stay legible to whoever has the passphrase.
// Nothing here writes the passphrase, a key or the kek to a log, stdout, an error message or the folder in clear; the
// tether's pre-commit refuses a key in clear in any file (checkKeyFiles).
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureRing, KeyStoreError, type KeyStore } from './keystore.ts'
import { checkFiles, decodeKey, encodeKey, KEY_BYTES, newKey, type GuardFinding, type KdfParams, type KeyRing, type RingLock, type SyncKey } from './seal.ts'

export const KEYRING_FILE = 'keyring.json'
export const KEYRING_FORMAT = 'tether-sync-keyring'
export const KEYRING_VERSION = 1
/** OWASP's scrypt floor for an interactive login (N 2^17, r 8, p 1): 128 MiB and a fraction of a second per try. */
export const DEFAULT_KDF: KdfParams = { N: 2 ** 17, r: 8, p: 1 }
export const MIN_PASSPHRASE = 8
const SALT_BYTES = 16
const NONCE_BYTES = 12
const TAG_BYTES = 16
const CIPHER = 'aes-256-gcm'
/** What a file in the folder may never contain: a key as text, or the system store's ring as text. */
const KEY_TEXT = /tsk1:[A-Za-z0-9_-]{43}/
const RING_TEXT = 'tether-sync-ring:'
const NOTE = 'Chaves da sincronização do tether, trancadas pela senha da sincronização. Sem a senha este arquivo não abre.'

export type KeyringErrorCode = 'wrong-passphrase' | 'no-keyring' | 'exists' | 'damaged' | 'weak' | 'store'

/** A refusal of a passphrase operation: the message says the cause and what to do, never the passphrase or a key. */
export class KeyringError extends Error {
  readonly code: KeyringErrorCode
  constructor(code: KeyringErrorCode, message: string) {
    super(message)
    this.name = 'KeyringError'
    this.code = code
  }
}

export const KEYRING_MESSAGES: Readonly<Record<KeyringErrorCode, string>> = {
  'wrong-passphrase': 'a senha da sincronização não confere. Confira maiúsculas, acentos e o teclado e tente de novo; se não lembrar, use "Esqueci a senha".',
  'no-keyring': 'este repositório ainda não tem senha da sincronização. Crie uma ("Criar senha" no app, ou tether sync passphrase set).',
  exists: 'este repositório já tem uma senha da sincronização, criada em outra máquina. Digite essa senha ("Digitar a senha" no app, ou tether sync passphrase unlock); se não lembrar, use "Esqueci a senha".',
  damaged: `o arquivo ${KEYRING_FILE} da pasta de sincronização está danificado ou foi mudado fora do tether; nada foi alterado. Se ninguém mais tem a senha aberta, use "Esqueci a senha" para refazê-lo com as chaves desta máquina.`,
  weak: `a senha da sincronização precisa ter pelo menos ${MIN_PASSPHRASE} caracteres.`,
  store: 'não consegui guardar a chave no cofre do sistema desta máquina; nada foi alterado no repositório.',
}

const fail = (code: KeyringErrorCode, detail?: string): KeyringError =>
  new KeyringError(code, detail ? `${KEYRING_MESSAGES[code].replace(/\.$/, '')} (${detail}).` : KEYRING_MESSAGES[code])

// ---------- the file ----------

export interface KeyringDoc {
  kdf: KdfParams
  salt: Buffer
  kids: string[]
  nonce: Buffer
  box: Buffer
}

type Obj = Record<string, unknown>
const isObject = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
const B64URL = /^[A-Za-z0-9_-]+$/
const isPow2 = (n: number): boolean => Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0
const TOP_FIELDS = new Set(['format', 'v', 'note', 'kdf', 'cipher', 'kids', 'nonce', 'box'])
const KDF_FIELDS = new Set(['name', 'N', 'r', 'p', 'salt'])

/** The cost a file may ask for: bounded both ways (a file from the remote must not make this machine allocate gigabytes). */
export function kdfAllowed(k: KdfParams): boolean {
  return isPow2(k.N) && k.N >= 2 ** 10 && k.N <= 2 ** 20 && Number.isInteger(k.r) && k.r >= 1 && k.r <= 32 &&
    Number.isInteger(k.p) && k.p >= 1 && k.p <= 16 && 128 * k.N * k.r <= 256 * 1024 * 1024
}

/** keyring.json back from its text; throws KeyringError('damaged') for anything that is not exactly a locked ring. */
export function parseKeyring(text: string): KeyringDoc {
  let doc: unknown
  try { doc = JSON.parse(text) } catch { throw fail('damaged') }
  if (!isObject(doc) || doc.format !== KEYRING_FORMAT || doc.v !== KEYRING_VERSION || doc.cipher !== CIPHER) throw fail('damaged')
  if (Object.keys(doc).some((k) => !TOP_FIELDS.has(k)) || (doc.note !== undefined && typeof doc.note !== 'string')) throw fail('damaged')
  const kdf = doc.kdf
  if (!isObject(kdf) || kdf.name !== 'scrypt' || Object.keys(kdf).some((k) => !KDF_FIELDS.has(k))) throw fail('damaged')
  const params = { N: kdf.N, r: kdf.r, p: kdf.p } as KdfParams
  if (typeof kdf.N !== 'number' || typeof kdf.r !== 'number' || typeof kdf.p !== 'number' || !kdfAllowed(params)) throw fail('damaged')
  if (typeof kdf.salt !== 'string' || !B64URL.test(kdf.salt) || typeof doc.nonce !== 'string' || !B64URL.test(doc.nonce) || typeof doc.box !== 'string' || !B64URL.test(doc.box)) throw fail('damaged')
  if (!Array.isArray(doc.kids) || doc.kids.length === 0 || !doc.kids.every((k) => typeof k === 'string' && /^[0-9a-f]{8}$/.test(k))) throw fail('damaged')
  const salt = Buffer.from(kdf.salt, 'base64url')
  const nonce = Buffer.from(doc.nonce, 'base64url')
  const box = Buffer.from(doc.box, 'base64url')
  if (salt.length < SALT_BYTES || nonce.length !== NONCE_BYTES || box.length <= TAG_BYTES) throw fail('damaged')
  return { kdf: params, salt, kids: [...doc.kids] as string[], nonce, box }
}

/** Everything the file says besides the box: bound to the box as GCM's additional data (a changed cost or kid list fails). */
function aadOf(kdf: KdfParams, salt: Buffer, kids: readonly string[]): Buffer {
  return Buffer.from(JSON.stringify([KEYRING_FORMAT, KEYRING_VERSION, 'scrypt', kdf.N, kdf.r, kdf.p, salt.toString('base64url'), CIPHER, kids]), 'utf8')
}

/** The ring locked under `lock`, as the text of keyring.json. */
export function lockRingText(keys: readonly SyncKey[], lock: RingLock): string {
  const kids = keys.map((k) => k.kid)
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv(CIPHER, lock.kek, nonce)
  cipher.setAAD(aadOf(lock.kdf, lock.salt, kids))
  const box = Buffer.concat([cipher.update(JSON.stringify({ keys: keys.map(encodeKey) }), 'utf8'), cipher.final(), cipher.getAuthTag()])
  const doc = {
    format: KEYRING_FORMAT,
    v: KEYRING_VERSION,
    note: NOTE,
    kdf: { name: 'scrypt', N: lock.kdf.N, r: lock.kdf.r, p: lock.kdf.p, salt: lock.salt.toString('base64url') },
    cipher: CIPHER,
    kids,
    nonce: nonce.toString('base64url'),
    box: box.toString('base64url'),
  }
  return JSON.stringify(doc, null, 2) + '\n'
}

/** The keys in the file, or undefined when `kek` does not open it (a wrong passphrase, or a file changed by hand). */
export function openKeyring(doc: KeyringDoc, kek: Buffer): SyncKey[] | undefined {
  if (kek.length !== KEY_BYTES) return undefined
  try {
    const decipher = createDecipheriv(CIPHER, kek, doc.nonce)
    decipher.setAAD(aadOf(doc.kdf, doc.salt, doc.kids))
    decipher.setAuthTag(doc.box.subarray(doc.box.length - TAG_BYTES))
    const plain = Buffer.concat([decipher.update(doc.box.subarray(0, doc.box.length - TAG_BYTES)), decipher.final()]).toString('utf8')
    const body = JSON.parse(plain) as unknown
    if (!isObject(body) || !Array.isArray(body.keys)) return undefined
    const keys = body.keys.map((t) => decodeKey(String(t)))
    // The ids in clear must be the keys in the box, in order.
    if (keys.length !== doc.kids.length || keys.some((k, i) => k.kid !== doc.kids[i])) return undefined
    return keys
  } catch {
    return undefined
  }
}

/** Unicode in one form (the same passphrase typed on macOS and on Windows derives the same key). */
const normalize = (passphrase: string): string => passphrase.normalize('NFC')

export function checkPassphrase(passphrase: unknown): string {
  if (typeof passphrase !== 'string' || [...normalize(passphrase)].length < MIN_PASSPHRASE) throw fail('weak')
  return normalize(passphrase)
}

/** The key derived from the passphrase (scrypt), with the salt and cost given, or a fresh salt and DEFAULT_KDF. */
export function deriveLock(passphrase: string, kdf: KdfParams = DEFAULT_KDF, salt: Buffer = randomBytes(SALT_BYTES)): Promise<RingLock> {
  if (!kdfAllowed(kdf)) return Promise.reject(fail('damaged'))
  return new Promise((done, reject) => {
    scrypt(normalize(passphrase), salt, KEY_BYTES, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * kdf.N * kdf.r + 64 * 1024 * 1024 }, (err, kek) => {
      // The error of scrypt names only its parameters; it is not repeated anyway.
      if (err) reject(new KeyringError('damaged', 'não consegui derivar a chave da senha da sincronização nesta máquina (memória insuficiente?); nada foi alterado.'))
      else done({ salt, kdf: { ...kdf }, kek })
    })
  })
}

const sameLock = (lock: RingLock, doc: KeyringDoc): boolean =>
  lock.salt.equals(doc.salt) && lock.kdf.N === doc.kdf.N && lock.kdf.r === doc.kdf.r && lock.kdf.p === doc.kdf.p

// ---------- the folder's file ----------

const fileOf = (dir: string): string => join(dir, KEYRING_FILE)

async function readKeyringText(dir: string): Promise<string | undefined> {
  try { return await readFile(fileOf(dir), 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw fail('damaged', `não consegui ler ${KEYRING_FILE}`)
  }
}

async function writeKeyring(dir: string, text: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  const file = fileOf(dir)
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, file)
}

/** The keys of `a`, then those of `b` it does not have (the first key, the one that seals, stays this machine's). */
function union(a: readonly SyncKey[], b: readonly SyncKey[]): SyncKey[] {
  const seen = new Set(a.map((k) => k.kid))
  return [...a, ...b.filter((k) => !seen.has(k.kid))]
}

async function loadRing(keys: KeyStore): Promise<KeyRing | undefined> {
  try { return await keys.load() } catch (e) { throw new KeyringError('store', `${(e as Error).message}; nada foi alterado no repositório.`) }
}

async function saveRing(keys: KeyStore, ring: KeyRing): Promise<void> {
  try { await keys.save(ring) } catch (e) { throw new KeyringError('store', e instanceof KeyStoreError ? `${e.message}; nada foi alterado no repositório.` : KEYRING_MESSAGES.store) }
}

export interface KeyringOpDeps {
  /** The sync folder. */
  dir: string
  keys: KeyStore
  /** The cost of a new lock (tests use a cheap one). Default DEFAULT_KDF. */
  kdf?: KdfParams
}

export interface KeyringOpResult {
  /** Keys this machine did not have and now has (the folder's). */
  gained: number
  /** Keys of this machine the folder's ring did not have and now has. */
  sent: number
  /** forgot: keys of the old ring that nobody here can open any more (what they sealed stays "cifrado"). */
  lost?: number
}

/**
 * First passphrase of a repo: this machine's ring (a key is drawn when it has none) goes to the folder locked by it. The
 * lock is saved here first: a store that refuses leaves the folder as it was. Refused when the folder already has a ring.
 */
export async function setPassphrase(d: KeyringOpDeps, passphrase: string): Promise<KeyringOpResult> {
  const pass = checkPassphrase(passphrase)
  const text = await readKeyringText(d.dir)
  if (text !== undefined) throw fail('exists')
  let ring: KeyRing
  try { ring = await ensureRing(d.keys) } catch (e) { throw new KeyringError('store', `${(e as Error).message}; nada foi alterado no repositório.`) }
  const lock = await deriveLock(pass, d.kdf)
  await saveRing(d.keys, { keys: ring.keys, lock })
  await writeKeyring(d.dir, lockRingText(ring.keys, lock))
  return { gained: 0, sent: ring.keys.length }
}

/**
 * The passphrase typed on a machine that joins: the folder's ring opens, its keys join this machine's (and this machine's
 * own join the folder's, under the same lock), and the lock is kept here. A wrong passphrase changes nothing.
 */
export async function unlockPassphrase(d: KeyringOpDeps, passphrase: string): Promise<KeyringOpResult> {
  const text = await readKeyringText(d.dir)
  if (text === undefined) throw fail('no-keyring')
  const doc = parseKeyring(text)
  const lock = await deriveLock(normalize(passphrase), doc.kdf, doc.salt)
  const folder = openKeyring(doc, lock.kek)
  if (!folder) throw fail('wrong-passphrase')
  const local = (await loadRing(d.keys))?.keys ?? []
  const keys = union(local, folder)
  const mine = local.filter((k) => !doc.kids.includes(k.kid))
  await saveRing(d.keys, { keys, lock })
  if (mine.length > 0) await writeKeyring(d.dir, lockRingText(union(folder, mine), lock))
  return { gained: keys.length - local.length, sent: mine.length }
}

/** A new passphrase for the same ring: the current one must open the folder's ring first. */
export async function changePassphrase(d: KeyringOpDeps, current: string, next: string): Promise<KeyringOpResult> {
  const pass = checkPassphrase(next)
  const text = await readKeyringText(d.dir)
  if (text === undefined) throw fail('no-keyring')
  const doc = parseKeyring(text)
  const old = await deriveLock(normalize(current), doc.kdf, doc.salt)
  const folder = openKeyring(doc, old.kek)
  if (!folder) throw fail('wrong-passphrase')
  const local = (await loadRing(d.keys))?.keys ?? []
  const keys = union(local, folder)
  const lock = await deriveLock(pass, d.kdf)
  // The folder first: if the store then refuses, the person still knows the passphrase that opens the folder.
  await writeKeyring(d.dir, lockRingText(union(folder, local), lock))
  await saveRing(d.keys, { keys, lock })
  return { gained: keys.length - local.length, sent: local.filter((k) => !doc.kids.includes(k.kid)).length }
}

/**
 * The passphrase is lost: a new key (it seals from now on) joins this machine's ring, and the folder's ring is replaced by
 * this one under the new passphrase. What only the old ring's keys sealed stays unreadable here ("cifrado"); a machine that
 * still has those keys gives them back to the ring when the new passphrase is typed there.
 */
export async function forgotPassphrase(d: KeyringOpDeps, next: string): Promise<KeyringOpResult> {
  const pass = checkPassphrase(next)
  const text = await readKeyringText(d.dir)
  let oldKids: string[] = []
  if (text !== undefined) { try { oldKids = parseKeyring(text).kids } catch { /* a damaged file is what this replaces */ } }
  const local = (await loadRing(d.keys))?.keys ?? []
  const keys = [newKey(), ...local]
  const lock = await deriveLock(pass, d.kdf)
  await writeKeyring(d.dir, lockRingText(keys, lock))
  await saveRing(d.keys, { keys, lock })
  const have = new Set(keys.map((k) => k.kid))
  return { gained: 1, sent: keys.length, lost: oldKids.filter((k) => !have.has(k)).length }
}

// ---------- every sync ----------

export type KeyringState = 'none' | 'open' | 'needs-passphrase' | 'damaged' | 'unavailable'

export interface KeyringStatus {
  /**
   * `none`: the folder has no ring (no passphrase yet). `open`: this machine holds the lock of the folder's ring.
   * `needs-passphrase`: it does not (a new machine; or `changed`, the passphrase changed on another machine).
   * `damaged`: keyring.json is not a ring this lock opens. `unavailable`: the system's store could not be read.
   */
  state: KeyringState
  changed?: true
  /** Keys that came from the folder's ring into this machine's. */
  gained: number
  /** Keys of this machine that went into the folder's ring. */
  sent: number
  /** For `unavailable` and `damaged`: the cause, never a key. */
  message?: string
}

/**
 * Keeps the folder's ring and this machine's together without the passphrase: with the lock kept here, the keys the folder
 * has and this machine lacks are saved here, and this machine's keys the folder lacks are locked into it (same lock, new
 * nonce). Without a lock that opens the folder's ring, nothing is written.
 */
export async function reconcileKeyring(dir: string, keys: KeyStore): Promise<KeyringStatus> {
  let text: string | undefined
  try { text = await readKeyringText(dir) } catch (e) { return { state: 'damaged', gained: 0, sent: 0, message: (e as Error).message } }
  if (text === undefined) return { state: 'none', gained: 0, sent: 0 }
  let doc: KeyringDoc
  try { doc = parseKeyring(text) } catch (e) { return { state: 'damaged', gained: 0, sent: 0, message: (e as Error).message } }
  let ring: KeyRing | undefined
  try { ring = await keys.load() } catch (e) { return { state: 'unavailable', gained: 0, sent: 0, message: (e as Error).message } }
  if (!ring?.lock) return { state: 'needs-passphrase', gained: 0, sent: 0 }
  if (!sameLock(ring.lock, doc)) return { state: 'needs-passphrase', changed: true, gained: 0, sent: 0 }
  const folder = openKeyring(doc, ring.lock.kek)
  if (!folder) return { state: 'damaged', gained: 0, sent: 0, message: KEYRING_MESSAGES.damaged }
  const local = ring.keys
  const merged = union(local, folder)
  const gained = merged.length - local.length
  const mine = local.filter((k) => !doc.kids.includes(k.kid))
  try {
    if (gained > 0) await keys.save({ keys: merged, lock: ring.lock })
  } catch (e) { return { state: 'unavailable', gained: 0, sent: 0, message: (e as Error).message } }
  if (mine.length > 0) await writeKeyring(dir, lockRingText(union(folder, mine), ring.lock))
  return { state: 'open', gained, sent: mine.length }
}

// ---------- the guard ----------

/**
 * The pre-commit's part about keys: no file may carry a key as text or the system store's ring, and keyring.json must be
 * exactly a locked ring. Findings name the file and what was found, never the value.
 */
export function checkKeyFiles(files: Iterable<{ file: string; text: string }>): GuardFinding[] {
  const out: GuardFinding[] = []
  for (const { file, text } of files) {
    if (KEY_TEXT.test(text)) out.push({ file, field: 'uma chave da sincronização em claro (tsk1:…)', kind: 'key' })
    else if (text.includes(RING_TEXT)) out.push({ file, field: 'o anel de chaves do cofre desta máquina em claro', kind: 'key' })
    else if (file === KEYRING_FILE) {
      try { parseKeyring(text) } catch { out.push({ file, field: `${KEYRING_FILE} sem a tranca da senha da sincronização`, kind: 'key' }) }
    }
  }
  return out
}

/** The tether's whole pre-commit: sealed fields in clear (seal.ts) and keys in clear. */
export function guardFiles(files: readonly { file: string; text: string }[]): GuardFinding[] {
  return [...checkKeyFiles(files), ...checkFiles(files)]
}
