// Sealed fields: what a sync folder may hold only as ciphertext. The repo is a third party's server; ids, paths and the
// shape of every entity stay readable (git diffs and merges them), but a value that carries what the person was looking at
// (a browser tab's address and title, the command-line arguments of a profile or a slot) goes out as `enc:v1:<base64url>`: AES-256-GCM with a random nonce, the field's name
// as the additional authenticated data, under the key that lives outside the repo (keystore.ts).
//   blob = kid (4 bytes) | nonce (12) | tag (16) | ciphertext
// A value this machine cannot open (no key with that kid, or a blob that fails the GCM check) does not break the entity:
// the field is left out (the address) or shows LOCKED_NOTE (the titles), and the ciphertext rides along in the `sealed`
// marker of the pane's params, so the next export sends it back unchanged.
// Pure: node:crypto only, no file, no process. The same rule backs the pre-commit guard (findClear / checkFiles).
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

export const SEAL_PREFIX = 'enc:v1:'
/** What a field this machine cannot open shows in its place. */
export const LOCKED_NOTE = 'cifrado — esta máquina não tem a chave'
/**
 * The key of a pane's `params` that keeps the ciphertexts this machine could not open (never written to the folder). In the
 * params because dockview saves nothing else of a pane that it does not know: a key of the pane itself is gone once the window saves.
 */
export const SEALED_KEY = 'sealed'
/** The dockview component of a browser tab pane (extensions/browser/manifest.ts WEB_COMPONENT). */
export const BROWSER_COMPONENT = 'browser-web'

export const KEY_BYTES = 32
const KID_BYTES = 4
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEY_TEXT_PREFIX = 'tsk1:'

export interface SyncKey {
  /** 8 hex chars, derived from the key (never the key itself). */
  kid: string
  bytes: Buffer
}

/** The scrypt cost of a passphrase lock (keyring.ts). */
export interface KdfParams { N: number; r: number; p: number }

/**
 * What opens the ring the sync folder carries (keyring.json) without asking the passphrase again: the key derived from it
 * (`kek`) with the salt and cost it was derived with. It lives only where the ring lives (the system's store), never in the folder.
 */
export interface RingLock { salt: Buffer; kdf: KdfParams; kek: Buffer }

/** The keys this machine holds; the first one seals, any of them opens. `lock`: set once the sync passphrase was typed here. */
export interface KeyRing { keys: SyncKey[]; lock?: RingLock }

export class SealError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SealError'
  }
}

type Obj = Record<string, unknown>
const isObject = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)

export function keyId(bytes: Buffer): string {
  return createHash('sha256').update('tether-sync-kid\0').update(bytes).digest().subarray(0, KID_BYTES).toString('hex')
}

export function newKey(): SyncKey {
  const bytes = randomBytes(KEY_BYTES)
  return { kid: keyId(bytes), bytes }
}

/** The key as text, for the pairing of machines and the recovery phrase: `tsk1:<base64url>:<kid>` (the kid is the checksum). */
export function encodeKey(key: SyncKey): string {
  return `${KEY_TEXT_PREFIX}${key.bytes.toString('base64url')}:${key.kid}`
}

/** The key back from its text. A text that is not a key throws a SealError that never repeats the text. */
export function decodeKey(text: string): SyncKey {
  const m = /^tsk1:([A-Za-z0-9_-]{43}):([0-9a-f]{8})$/.exec(text.trim())
  if (!m) throw new SealError('isto não é uma chave de sincronização do tether (formato tsk1)')
  const bytes = Buffer.from(m[1]!, 'base64url')
  if (bytes.length !== KEY_BYTES || keyId(bytes) !== m[2]) throw new SealError('a chave de sincronização está incompleta ou foi digitada errado (a conferência não bate)')
  return { kid: m[2]!, bytes }
}

export function isSealed(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith(SEAL_PREFIX)
}

export function sealText(plain: string, field: string, key: SyncKey): string {
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key.bytes, nonce)
  cipher.setAAD(Buffer.from(field, 'utf8'))
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const blob = Buffer.concat([Buffer.from(key.kid, 'hex'), nonce, cipher.getAuthTag(), ct])
  return SEAL_PREFIX + blob.toString('base64url')
}

export type Opened = { ok: true; value: string } | { ok: false; reason: 'no-key' | 'bad' }

/** Opens a sealed value. `no-key`: no key of the ring has its kid. `bad`: malformed, or the GCM check failed (tampered). */
export function openText(text: string, field: string, ring: KeyRing | undefined): Opened {
  if (!isSealed(text)) return { ok: false, reason: 'bad' }
  const body = text.slice(SEAL_PREFIX.length)
  if (!/^[A-Za-z0-9_-]*$/.test(body)) return { ok: false, reason: 'bad' }
  const blob = Buffer.from(body, 'base64url')
  if (blob.length < KID_BYTES + NONCE_BYTES + TAG_BYTES) return { ok: false, reason: 'bad' }
  const kid = blob.subarray(0, KID_BYTES).toString('hex')
  const key = ring?.keys.find((k) => k.kid === kid)
  if (!key) return { ok: false, reason: 'no-key' }
  const nonce = blob.subarray(KID_BYTES, KID_BYTES + NONCE_BYTES)
  const tag = blob.subarray(KID_BYTES + NONCE_BYTES, KID_BYTES + NONCE_BYTES + TAG_BYTES)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key.bytes, nonce)
    decipher.setAAD(Buffer.from(field, 'utf8'))
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(blob.subarray(KID_BYTES + NONCE_BYTES + TAG_BYTES)), decipher.final()])
    return { ok: true, value: plain.toString('utf8') }
  } catch {
    return { ok: false, reason: 'bad' }
  }
}

// ---------- the rule: which fields are sealed ----------

export interface SealedField {
  /** The field's name; it is the AAD of its ciphertext. */
  name: string
  /** Where it sits inside its holder (a pane, or the entity itself). */
  at: readonly string[]
  /** `text`: a string. `args`: a non-empty list of strings, sealed whole as its JSON (an empty list says nothing: it stays). */
  kind: 'text' | 'args'
  /**
   * Without the key: `drop` leaves the field out, `note` shows LOCKED_NOTE. In a pane the ciphertext stays in the pane's
   * `sealed` marker; an entity's `args` has no marker: the engine keeps this machine's own args, or leaves the entity out.
   */
  locked: 'drop' | 'note'
}

/** The fields of a browser tab pane that travel sealed: its address and its title (twice: the saved tab and the pane's tab). */
export const PANE_FIELDS: readonly SealedField[] = [
  { name: 'browser.url', at: ['params', 'url'], kind: 'text', locked: 'drop' },
  { name: 'browser.title', at: ['params', 'title'], kind: 'text', locked: 'note' },
  { name: 'pane.title', at: ['title'], kind: 'text', locked: 'note' },
]

/** The command-line arguments of a launch profile and of an agent's slot (they may carry a token or a URL). */
export const ENTITY_FIELDS: Readonly<Record<string, readonly SealedField[]>> = {
  profiles: [{ name: 'profile.args', at: ['args'], kind: 'args', locked: 'drop' }],
  slots: [{ name: 'slot.args', at: ['args'], kind: 'args', locked: 'drop' }],
}

/** The collections whose entities may carry sealed fields. */
export const SEALED_COLLECTIONS: readonly string[] = ['desks', ...Object.keys(ENTITY_FIELDS)]

/**
 * A browser tab pane as dockview serializes it, at any depth of a desk (its frames, or a frames pad's): by its component,
 * or by the saved tab in its params (`tabId` + `ownerSlotId`), so a pane serialized in an older shape is still caught.
 */
export function isBrowserPane(x: unknown): x is Obj {
  if (!isObject(x) || typeof x.id !== 'string') return false
  if (x.contentComponent === BROWSER_COMPONENT) return true
  if (isObject(x.view) && isObject(x.view.content) && x.view.content.id === BROWSER_COMPONENT) return true
  return isObject(x.params) && typeof x.params.tabId === 'string' && typeof x.params.ownerSlotId === 'string'
}

function getAt(o: Obj, at: readonly string[]): unknown {
  let cur: unknown = o
  for (const k of at) {
    if (!isObject(cur) || !Object.hasOwn(cur, k)) return undefined
    cur = cur[k]
  }
  return cur
}

function setAt(o: Obj, at: readonly string[], value: unknown): void {
  let cur = o
  for (const k of at.slice(0, -1)) {
    if (!isObject(cur[k])) Object.defineProperty(cur, k, { value: {}, enumerable: true, writable: true, configurable: true })
    cur = cur[k] as Obj
  }
  Object.defineProperty(cur, at[at.length - 1]!, { value, enumerable: true, writable: true, configurable: true })
}

function deleteAt(o: Obj, at: readonly string[]): void {
  const parent = getAt(o, at.slice(0, -1))
  if (isObject(parent)) delete parent[at[at.length - 1]!]
}

const escapeSeg = (s: string): string => s.replaceAll('~', '~0').replaceAll('/', '~1')

/** Calls `visit` on every browser pane in `value` (in place), with the pane at the same place in `prev`, and its JSON path. */
function walkPanes(value: unknown, prev: unknown, path: string, visit: (pane: Obj, prev: Obj | undefined, path: string) => void): void {
  if (Array.isArray(value)) { value.forEach((v, i) => walkPanes(v, Array.isArray(prev) ? prev[i] : undefined, `${path}/${i}`, visit)); return }
  if (!isObject(value)) return
  if (isBrowserPane(value)) { visit(value, isObject(prev) ? prev : undefined, path); return }
  for (const [k, v] of Object.entries(value)) walkPanes(v, isObject(prev) && Object.hasOwn(prev, k) ? prev[k] : undefined, `${path}/${escapeSeg(k)}`, visit)
}

/** Every holder of sealed fields in an entity (in place), with its counterpart in `prev`, its JSON path and its fields. */
function walkHolders(collection: string, value: unknown, prev: unknown, visit: (holder: Obj, prev: Obj | undefined, path: string, fields: readonly SealedField[], pane: boolean) => void): void {
  if (collection === 'desks') { walkPanes(value, prev, '', (pane, p, path) => visit(pane, p, path, PANE_FIELDS, true)); return }
  const fields = ENTITY_FIELDS[collection]
  if (fields && isObject(value)) visit(value, isObject(prev) ? prev : undefined, '', fields, false)
}

function markerOf(pane: Obj): Obj | undefined {
  // On the pane itself: where an older tether kept it.
  const m = getAt(pane, ['params', SEALED_KEY]) ?? pane[SEALED_KEY]
  return isObject(m) && isObject(m.fields) ? m.fields : undefined
}

function dropMarker(pane: Obj): void {
  delete pane[SEALED_KEY]
  deleteAt(pane, ['params', SEALED_KEY])
}

/** A pane that shows the note but lost its marker (the window of an older tether saved it): the folder's ciphertexts stand for it. */
function lostMarker(pane: Obj, prev: Obj | undefined): Obj | undefined {
  if (!prev || prev.id !== pane.id || !PANE_FIELDS.some((f) => getAt(pane, f.at) === LOCKED_NOTE)) return undefined
  return Object.fromEntries(PANE_FIELDS.map((f) => [f.name, getAt(prev, f.at)]))
}

/** The text a field in clear seals to, or undefined when there is nothing in clear to seal. */
function plainOf(f: SealedField, v: unknown): string | undefined {
  if (f.kind === 'text') return typeof v === 'string' && !isSealed(v) ? v : undefined
  return Array.isArray(v) && v.length > 0 ? JSON.stringify(v) : undefined
}

/** The value of an opened text; undefined when it is not what the field holds (then it counts as `bad`). */
function valueOf(f: SealedField, text: string): unknown {
  if (f.kind === 'text') return text
  try {
    const v = JSON.parse(text) as unknown
    return Array.isArray(v) && v.every((a) => typeof a === 'string') ? v : undefined
  } catch { return undefined }
}

const fieldPath = (path: string, f: SealedField): string => `${path}/${f.at.map(escapeSeg).join('/')}`

/** True when the entity has a sealed field in clear (the export needs the key). */
export function needsKey(collection: string, value: unknown): boolean {
  return findClear(collection, value).length > 0
}

/** True when the entity carries a ciphertext (the import needs the key to open it). */
export function hasSealed(collection: string, value: unknown): boolean {
  if (!SEALED_COLLECTIONS.includes(collection)) return false
  let found = false
  walkHolders(collection, value, undefined, (holder, _p, _path, fields) => { if (fields.some((f) => isSealed(getAt(holder, f.at)))) found = true })
  return found
}

/** The JSON paths of the sealed fields that are in clear in `value` (a string or a non-empty list that is not a ciphertext). */
export function findClear(collection: string, value: unknown): string[] {
  if (!SEALED_COLLECTIONS.includes(collection)) return []
  const out: string[] = []
  walkHolders(collection, value, undefined, (holder, _prev, path, fields, pane) => {
    const marker = pane ? markerOf(holder) : undefined
    for (const f of fields) {
      const v = getAt(holder, f.at)
      if (plainOf(f, v) === undefined) continue
      if (v === LOCKED_NOTE && isSealed(marker?.[f.name])) continue // stands for the ciphertext kept in the marker
      out.push(fieldPath(path, f))
    }
  })
  return out
}

/** No key to seal with: the entity cannot go out (it stays as the folder has it). */
export class SealUnavailable extends Error {
  constructor() {
    super('sem chave para cifrar')
    this.name = 'SealUnavailable'
  }
}

/**
 * The entity as it goes to the folder: every sealed field in clear becomes a ciphertext under the ring's first key. A value
 * unchanged since `prev` (the folder's copy) keeps prev's ciphertext, so an export with nothing new rewrites nothing. A
 * pane field this machine could not open goes back as the ciphertext it came with. Throws SealUnavailable when a field
 * needs sealing and there is no ring. `value` is not mutated.
 */
export function sealEntity(collection: string, value: unknown, ring: KeyRing | undefined, prev?: unknown): unknown {
  if (!SEALED_COLLECTIONS.includes(collection)) return value
  const out = structuredClone(value)
  walkHolders(collection, out, prev, (holder, prevHolder, _path, fields, pane) => {
    const marker = pane ? markerOf(holder) ?? lostMarker(holder, prevHolder) : undefined
    for (const f of fields) {
      const cur = getAt(holder, f.at)
      const kept = marker?.[f.name]
      if (isSealed(kept) && (cur === undefined || cur === LOCKED_NOTE)) { setAt(holder, f.at, kept); continue }
      const plain = plainOf(f, cur)
      if (plain === undefined) continue
      if (!ring || ring.keys.length === 0) throw new SealUnavailable()
      const before = prevHolder ? getAt(prevHolder, f.at) : undefined
      if (isSealed(before)) {
        const o = openText(before, f.name, ring)
        if (o.ok && o.value === plain) { setAt(holder, f.at, before); continue }
      }
      setAt(holder, f.at, sealText(plain, f.name, ring.keys[0]!))
    }
    if (pane) dropMarker(holder)
  })
  return out
}

export interface LockedField {
  /** `<collection>/<id>` plus the JSON path of the field. */
  path: string
  reason: 'no-key' | 'bad'
}

/**
 * The entity as this machine works with it: every ciphertext it can open becomes the value. One it cannot open is left
 * out (or shows LOCKED_NOTE); in a pane it is kept, as it came, in the pane's `sealed` marker. `value` is not mutated.
 */
export function openEntity(collection: string, id: string, value: unknown, ring: KeyRing | undefined): { value: unknown; locked: LockedField[] } {
  if (!SEALED_COLLECTIONS.includes(collection)) return { value, locked: [] }
  const locked: LockedField[] = []
  const out = structuredClone(value)
  walkHolders(collection, out, undefined, (holder, _prev, path, fields, pane) => {
    const marker: Obj = {}
    for (const f of fields) {
      const cur = getAt(holder, f.at)
      if (!isSealed(cur)) continue
      const o = openText(cur, f.name, ring)
      const v = o.ok ? valueOf(f, o.value) : undefined
      if (v !== undefined) { setAt(holder, f.at, v); continue }
      if (pane) marker[f.name] = cur
      if (f.locked === 'drop') deleteAt(holder, f.at)
      else setAt(holder, f.at, LOCKED_NOTE)
      locked.push({ path: `${collection}/${id}${fieldPath(path, f)}`, reason: o.ok ? 'bad' : o.reason })
    }
    if (!pane) return
    dropMarker(holder)
    if (Object.keys(marker).length > 0) setAt(holder, ['params', SEALED_KEY], { note: LOCKED_NOTE, fields: marker })
  })
  return { value: out, locked }
}

// ---------- the guard: nothing sensitive in clear goes into a commit ----------

export interface GuardFinding {
  /** The file, relative to the sync folder ('/' separators). */
  file: string
  /** The JSON path of the field (for `key`, what was found, never the value). */
  field: string
  /** `key`: a sync key in clear (keyring.ts checkKeyFiles); absent: a sealed field in clear. */
  kind?: 'key'
}

/** The collection of a folder file (`desks/d1.json` → `desks`), as the entity store names it; undefined for any other file. */
function collectionOf(file: string): string | undefined {
  const i = file.lastIndexOf('/')
  if (i <= 0 || !file.endsWith('.json')) return undefined
  return file.slice(0, i).replaceAll('%3A', ':')
}

/** The sealed fields in clear in these folder files. A file that is not JSON, or not of a sealed collection, is not looked at. */
export function checkFiles(files: Iterable<{ file: string; text: string }>): GuardFinding[] {
  const out: GuardFinding[] = []
  for (const { file, text } of files) {
    const collection = collectionOf(file)
    if (collection === undefined || !SEALED_COLLECTIONS.includes(collection)) continue
    let value: unknown
    try { value = JSON.parse(text) } catch { continue }
    for (const field of findClear(collection, value)) out.push({ file, field })
  }
  return out
}

/** The guard's refusal: cause, where (file and field, never the value) and the next step. */
export function guardMessage(findings: readonly GuardFinding[]): string {
  const keys = findings.filter((f) => f.kind === 'key')
  const fields = findings.filter((f) => f.kind !== 'key')
  const listed = [...keys, ...fields]
  const shown = listed.slice(0, 10).map((f) => `  - ${f.file} → ${f.field}`)
  if (listed.length > shown.length) shown.push(`  - (mais ${listed.length - shown.length})`)
  const causes: string[] = []
  if (keys.length) causes.push('a chave da sincronização iria em claro para o repositório (ela só viaja trancada pela senha da sincronização, em keyring.json)')
  if (fields.length) causes.push(`${fields.length === 1 ? 'um campo sensível está' : `${fields.length} campos sensíveis estão`} em claro (deveriam ir cifrados, enc:v1:)`)
  return [
    `tether sync: commit recusado pelo pre-commit do tether: ${causes.join('; e ')}.`,
    ...shown,
    'Nada foi enviado ao remoto. Próximo passo: rode a sincronização de novo; se repetir, relate este erro com as linhas acima (elas não contêm o valor).',
  ].join('\n')
}
