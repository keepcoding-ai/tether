// The release key on the machine's side (debt A-5; the worker's side is src/release.ts): how the build and the signing script
// read the PUBLIC key they are given, and the one rule for where a PRIVATE key may be read from. Node only, never bundled.
import { createPublicKey } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { repoRoot } from './bundle.mjs'

const B64URL_KEY = /^[A-Za-z0-9_-]{43}$/

/**
 * The public key as base64url (32 raw bytes), from what the build or the script was given: the key itself in base64url, or the
 * path of a file holding it (the `.pub` that `sign-release.mjs keygen` writes, or a PEM "PUBLIC KEY" as openssl writes it).
 * Returns why it is not one as `{ refusal }`.
 */
export function publicKeyFrom(value) {
  const v = String(value).trim()
  if (B64URL_KEY.test(v)) return { key: v }
  if (!existsSync(v)) return { refusal: `chave pública não é base64url de 32 bytes nem um arquivo: ${v}` }
  const text = readFileSync(v, 'utf8').trim()
  if (B64URL_KEY.test(text)) return { key: text }
  if (!text.includes('-----BEGIN PUBLIC KEY-----')) return { refusal: `arquivo sem chave pública Ed25519: ${v}` }
  let k
  try { k = createPublicKey(text) } catch { return { refusal: `arquivo sem chave pública Ed25519: ${v}` } }
  if (k.asymmetricKeyType !== 'ed25519') return { refusal: `a chave pública não é Ed25519 (é ${k.asymmetricKeyType}): ${v}` }
  return { key: k.export({ format: 'jwk' }).x }
}

/** True when `path` is inside the repository (a private key there is one commit away from being public). */
export function insideRepo(path) {
  const real = (p) => {
    // The deepest folder that exists, resolved through links, then the rest as given.
    let at = resolve(p)
    const rest = []
    while (!existsSync(at)) { const up = dirname(at); if (up === at) break; rest.unshift(at.slice(up.length)); at = up }
    return resolve(realpathSync(at), ...rest.map((s) => s.replace(/^[\\/]+/, '')))
  }
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s)
  const rel = relative(norm(real(repoRoot)), norm(real(path)))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
