// The signed release of the web client's shell (debt A-5 of the security review): a manifest that names the version and the
// SHA-256 of every file of the shell, signed with Ed25519 by a release key that lives offline (never in the CI, never in the
// repository). The build embeds the release key's PUBLIC half into sw.js; at install the worker fetches the manifest and its
// signature, verifies them with WebCrypto and checks every file it is about to keep against the manifest. Anything off and
// the install rejects: the browser drops the new worker and the old version keeps serving.
//
// Pure (WebCrypto only, no worker globals, no Node module), so the worker, the build, the signing script and a test share it.
//
// What is signed is the label, a zero byte and the manifest's exact bytes, so there is no canonical form to get wrong (the
// verifier checks the bytes it received and only then parses them) and a signature of this key means nothing elsewhere.

export const RELEASE_MANIFEST = 'release.json'
export const RELEASE_SIGNATURE = 'release.sig'
export const RELEASE_LABEL = 'tether/web-release/v1'
export const MANIFEST_MAX = 64 * 1024
export const SIGNATURE_LENGTH = 64

/** The manifest of one release. `key`: the public key (base64url, 32 bytes) the build embedded; `worker`: SHA-256 of sw.js. */
export interface ReleaseManifest {
  v: 1
  version: string
  key: string
  files: Record<string, string>
  worker: string
}

type Bytes = Uint8Array<ArrayBuffer>

const B64URL_KEY = /^[A-Za-z0-9_-]{43}$/
const HEX64 = /^[0-9a-f]{64}$/
const VERSION = /^[0-9a-f]{12}$/

/** The raw 32 bytes of an Ed25519 public key written as base64url, or `undefined` when it is not one. */
export function keyBytes(key: string): Bytes | undefined {
  if (!B64URL_KEY.test(key)) return undefined
  const bin = atob(`${key.replaceAll('-', '+').replaceAll('_', '/')}=`)
  if (bin.length !== 32) return undefined
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** What the release key signs: the label, 0x00, the manifest's bytes. */
export function releaseMessage(manifest: Uint8Array): Bytes {
  const label = new TextEncoder().encode(RELEASE_LABEL)
  const out = new Uint8Array(label.length + 1 + manifest.length)
  out.set(label, 0)
  out.set(manifest, label.length + 1)
  return out
}

/** The manifest's text, as the build writes it: fixed field order, files sorted by path. */
export function encodeManifest(m: ReleaseManifest): string {
  const files = Object.fromEntries(Object.keys(m.files).sort().map(k => [k, m.files[k]]))
  return JSON.stringify({ v: m.v, version: m.version, key: m.key, files, worker: m.worker })
}

export async function sha256Hex(bytes: Bytes): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let s = ''
  for (const b of d) s += b.toString(16).padStart(2, '0')
  return s
}

/** The manifest's fields, or why the text is not a manifest. Only called on bytes whose signature already passed. */
export function parseManifest(bytes: Uint8Array): ReleaseManifest | string {
  let raw: unknown
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { return 'manifesto não é JSON' }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'manifesto não é um objeto'
  const m = raw as Record<string, unknown>
  const known = ['v', 'version', 'key', 'files', 'worker']
  if (Object.keys(m).some(k => !known.includes(k))) return 'manifesto com campo desconhecido'
  if (m.v !== 1) return 'manifesto de outra versão do formato'
  if (typeof m.version !== 'string' || !VERSION.test(m.version)) return 'manifesto sem versão'
  if (typeof m.key !== 'string' || keyBytes(m.key) === undefined) return 'manifesto sem chave'
  if (typeof m.worker !== 'string' || !HEX64.test(m.worker)) return 'manifesto sem o hash do sw.js'
  const f = m.files
  if (typeof f !== 'object' || f === null || Array.isArray(f)) return 'manifesto sem arquivos'
  const files: Record<string, string> = {}
  for (const [k, h] of Object.entries(f as Record<string, unknown>)) {
    if (typeof h !== 'string' || !HEX64.test(h)) return `manifesto com hash inválido para ${k}`
    files[k] = h
  }
  return { v: 1, version: m.version, key: m.key, files, worker: m.worker }
}

export type Verdict = { ok: true; manifest: ReleaseManifest } | { ok: false; why: string }

/**
 * Verifies a release: the signature over the manifest's exact bytes with `key` (base64url), then the manifest itself. With
 * `expect` (the worker always passes it: its own version and file list), the manifest must be for exactly that version and
 * name exactly those files, no more, no fewer.
 */
export async function verifyRelease(o: {
  key: string
  manifest: Uint8Array
  signature: Uint8Array
  expect?: { version: string; files: readonly string[] }
}): Promise<Verdict> {
  const pub = keyBytes(o.key)
  if (!pub) return { ok: false, why: 'chave de release inválida' }
  if (o.manifest.length === 0 || o.manifest.length > MANIFEST_MAX) return { ok: false, why: 'manifesto vazio ou grande demais' }
  if (o.signature.length !== SIGNATURE_LENGTH) return { ok: false, why: 'assinatura com tamanho errado' }
  let good: boolean
  try {
    const k = await crypto.subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify'])
    good = await crypto.subtle.verify({ name: 'Ed25519' }, k, new Uint8Array(o.signature), releaseMessage(o.manifest))
  } catch {
    return { ok: false, why: 'este navegador não confere Ed25519' }
  }
  if (!good) return { ok: false, why: 'assinatura não confere' }
  const m = parseManifest(o.manifest)
  if (typeof m === 'string') return { ok: false, why: m }
  if (m.key !== o.key) return { ok: false, why: 'manifesto de outra chave' }
  if (o.expect) {
    if (m.version !== o.expect.version) return { ok: false, why: `manifesto da versão ${m.version}, esperada ${o.expect.version}` }
    const want = [...o.expect.files].sort()
    const have = Object.keys(m.files).sort()
    if (want.length !== have.length || want.some((f, i) => f !== have[i])) return { ok: false, why: 'manifesto com outra lista de arquivos' }
  }
  return { ok: true, manifest: m }
}

/** Why `bytes` is not the file `path` of the release, or `undefined` when it is. */
export async function checkFile(m: ReleaseManifest, path: string, bytes: Bytes): Promise<string | undefined> {
  const want = m.files[path]
  if (want === undefined) return `${path} não está no manifesto`
  return (await sha256Hex(bytes)) === want ? undefined : `${path} não confere com o manifesto`
}

/**
 * The shell's files, fetched and (with a release key) proven: what the worker's install keeps, in the order of `files`.
 * `get` fetches one published path and throws when it cannot (a 404 included). With `key` empty (a build with no release
 * key: development, the bench, the E2E) nothing is verified and the manifest is not asked for.
 * Throws on the first thing that does not hold, with the reason in its message.
 */
export async function loadShell<T extends { bytes: Bytes }>(o: {
  key: string
  version: string
  files: readonly string[]
  get(path: string): Promise<T>
}): Promise<[string, T][]> {
  let release: ReleaseManifest | undefined
  if (o.key !== '') {
    const [manifest, signature] = await Promise.all([o.get(RELEASE_MANIFEST), o.get(RELEASE_SIGNATURE)])
    const v = await verifyRelease({ key: o.key, manifest: manifest.bytes, signature: signature.bytes, expect: { version: o.version, files: o.files } })
    if (!v.ok) throw new Error(v.why)
    release = v.manifest
  }
  const out: [string, T][] = []
  for (const file of o.files) {
    const got = await o.get(file)
    if (release) {
      const why = await checkFile(release, file, got.bytes)
      if (why) throw new Error(why)
    }
    out.push([file, got])
  }
  return out
}
