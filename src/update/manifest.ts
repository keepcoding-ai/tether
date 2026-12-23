// The signed update channel: a JSON manifest plus a detached Ed25519 signature over its exact bytes (made by
// scripts/sign-channel.mjs). Pure: no I/O. The public key is built into the app (app/build.mjs, from TETHER_UPDATE_PUBKEY);
// without it the list is empty and updates are off. The define only reaches bundled code: run from source, it is empty too.
import { createPublicKey, verify } from 'node:crypto'

declare const __TETHER_UPDATE_PUBKEY__: string | undefined

export interface Asset { name: string; url: string; size: number; sha256: string }

/** A zip with only resources/ of a version: it goes over a copy of a runtime of the same Electron (stage.ts). */
export interface AppLayer extends Asset { electron: string }

/** The channel's fields this version reads. Unknown fields (and layers other than `app`, and `hostProtocol`, for now) are dropped. */
export interface Manifest {
  sequence: number
  version: string
  minVersion?: string
  blocked?: string[]
  notes?: string[]
  assets?: Asset[]
  /** Smaller downloads of the same version, one per system and variant (asset.ts). */
  layers?: { app: AppLayer[] }
  /** The share of the machines, 0 to 100, offered this version (rollout.ts). Absent: all. */
  rollout?: number
}

export type ManifestErrorCode = 'signature' | 'format'

export class ManifestError extends Error {
  readonly code: ManifestErrorCode
  constructor(code: ManifestErrorCode, message: string) {
    super(message)
    this.name = 'ManifestError'
    this.code = code
  }
}

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const SHA256 = /^[0-9a-f]{64}$/i
/** DER header of an Ed25519 SubjectPublicKeyInfo; the 32 raw bytes of the key follow it. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const isVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const isCount = (v: unknown, min: number): v is number => Number.isSafeInteger(v) && (v as number) >= min

function invalid(what: string): never {
  throw new ManifestError('format', `manifesto de atualização em formato inválido: ${what}`)
}

function list<T>(value: unknown, field: string, item: (v: unknown) => v is T): T[] {
  if (!Array.isArray(value) || !value.every(item)) invalid(`o campo "${field}" não é uma lista válida`)
  return value
}

const isAsset = (v: unknown): v is Asset =>
  isObject(v) && isText(v.name) && isText(v.url) && isCount(v.size, 0) && typeof v.sha256 === 'string' && SHA256.test(v.sha256)

const isAppLayer = (v: unknown): v is AppLayer => isAsset(v) && isText((v as { electron?: unknown }).electron)

/** The format check alone, with no signature: for the signer, and for `verifyChannel` after the signature holds. */
export function parseManifest(bytes: Buffer): Manifest {
  let raw: unknown
  try { raw = JSON.parse(bytes.toString('utf8')) } catch { invalid('o conteúdo não é um JSON') }
  if (!isObject(raw)) invalid('o conteúdo não é um objeto')
  const { sequence, version, minVersion, blocked, notes, assets, layers, rollout } = raw
  if (!isCount(sequence, 1)) invalid('"sequence" deve ser um inteiro a partir de 1')
  if (!isVersion(version)) invalid('"version" deve estar no formato x.y.z')
  const manifest: Manifest = { sequence, version }
  if (minVersion !== undefined) {
    if (!isVersion(minVersion)) invalid('"minVersion" deve estar no formato x.y.z')
    manifest.minVersion = minVersion
  }
  if (blocked !== undefined) manifest.blocked = list(blocked, 'blocked', isVersion)
  if (notes !== undefined) manifest.notes = list(notes, 'notes', (v): v is string => typeof v === 'string')
  if (assets !== undefined) manifest.assets = list(assets, 'assets', isAsset).map(({ name, url, size, sha256 }) => ({ name, url, size, sha256 }))
  if (isObject(layers) && layers.app !== undefined) {
    manifest.layers = { app: list(layers.app, 'layers.app', isAppLayer).map(({ name, url, size, sha256, electron }) => ({ name, url, size, sha256, electron })) }
  }
  if (rollout !== undefined) {
    if (typeof rollout !== 'number' || !(rollout >= 0 && rollout <= 100)) invalid('"rollout" deve ser um número de 0 a 100')
    manifest.rollout = rollout
  }
  return manifest
}

function signedBy(bytes: Buffer, signature: Buffer, publicKey: string): boolean {
  try {
    const raw = Buffer.from(publicKey, 'base64')
    if (raw.length !== 32) return false
    return verify(null, bytes, createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' }), signature)
  } catch { return false }
}

/**
 * The manifest in `bytes`, once one of `publicKeys` (base64 of the 32 raw bytes; more than one during a rotation) signed exactly
 * those bytes. The signature is checked before anything is parsed. Throws ManifestError.
 */
export function verifyChannel(bytes: Buffer, sigBase64: string, publicKeys: string[]): Manifest {
  const signature = Buffer.from(sigBase64.trim(), 'base64')
  if (!publicKeys.some((key) => signedBy(bytes, signature, key))) {
    throw new ManifestError('signature', 'a assinatura do manifesto de atualização não confere; o manifesto foi ignorado')
  }
  return parseManifest(bytes)
}

/** -1, 0 or 1, comparing x.y.z number by number. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

interface Offer { sequence: number; version: string; notes?: string[] }

export type Assessment =
  | { kind: 'rollback-refused'; sequence: number; lastSequence: number }
  | (Offer & { kind: 'none' | 'available' | 'required' | 'blocked-current' })

/**
 * What a verified manifest means for the running version. A sequence below the last one seen is refused first (an old,
 * validly signed manifest must not force a downgrade); a blocked current version wins over one below the minimum.
 */
export function assess(manifest: Manifest, { current, lastSequence }: { current: string; lastSequence?: number }): Assessment {
  const { sequence, version, notes, minVersion, blocked } = manifest
  if (lastSequence !== undefined && sequence < lastSequence) return { kind: 'rollback-refused', sequence, lastSequence }
  const offer: Offer = notes ? { sequence, version, notes } : { sequence, version }
  if (blocked?.some((v) => compareVersions(v, current) === 0)) return { kind: 'blocked-current', ...offer }
  if (minVersion !== undefined && compareVersions(current, minVersion) < 0) return { kind: 'required', ...offer }
  return { kind: compareVersions(version, current) > 0 ? 'available' : 'none', ...offer }
}

/** The keys built into this build (TETHER_UPDATE_PUBKEY, comma separated during a rotation). Empty: updates are off. */
export function updatePublicKeys(): string[] {
  const built = typeof __TETHER_UPDATE_PUBKEY__ !== 'undefined' ? __TETHER_UPDATE_PUBKEY__ : ''
  return (built ?? '').split(',').map((key) => key.trim()).filter(Boolean)
}
