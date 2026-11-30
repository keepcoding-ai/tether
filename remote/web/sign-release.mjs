#!/usr/bin/env node
// The offline side of the web client's signed release (debt A-5; the steps are in RELEASE.md). Three commands:
//   keygen --private <file> --public <file>   makes the Ed25519 release pair; prints only the public key
//   sign   --key <private file> [--dir <dist>] signs <dist>/release.json into <dist>/release.sig
//   verify --release-key <pub> (--dir <dist> | --url <https://origin/path/>)  proves a release as the worker will
// The private key is read only from the path given, never from the environment and never from inside the repository, and
// nothing here prints it. The script refuses to sign a folder whose files no longer match the manifest, or whose manifest
// names another key: what is signed is exactly what is on disk.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { webDir } from './bundle.mjs'
import { insideRepo, publicKeyFrom } from './release-key.mjs'
import { loadShell, parseManifest, RELEASE_MANIFEST, RELEASE_SIGNATURE, releaseMessage, sha256Hex, verifyRelease } from './src/release.ts'

const [cmd, ...args] = process.argv.slice(2)
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const fail = (msg) => { console.error(`sign-release  ${msg}`); process.exit(2) }
const bytesOf = (b) => new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))

function keygen() {
  const priv = flag('private')
  const pub = flag('public')
  if (!priv || !pub) fail('uso: keygen --private <arquivo> --public <arquivo>')
  if (insideRepo(priv)) fail(`a chave privada não pode morar dentro do repositório: ${resolve(priv)}`)
  for (const p of [priv, pub]) if (existsSync(p)) fail(`já existe, não sobrescrevo: ${resolve(p)}`)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ format: 'jwk' }).x
  writeFileSync(priv, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
  writeFileSync(pub, `${key}\n`, { flag: 'wx' })
  console.log(`sign-release  par gerado. Chave pública (vai no build com --release-key): ${key}`)
  console.log(`sign-release  privada em ${resolve(priv)}: leve-a para fora desta máquina (RELEASE.md)`)
}

function readPrivate(path) {
  if (!path) fail('uso: sign --key <arquivo da chave privada> [--dir <pasta do build>]')
  if (insideRepo(path)) fail(`recuso ler chave privada de dentro do repositório: ${resolve(path)}`)
  let k
  try { k = createPrivateKey(readFileSync(path)) } catch { fail(`não consegui ler uma chave privada em ${resolve(path)}`) }
  if (k.asymmetricKeyType !== 'ed25519') fail(`a chave não é Ed25519 (é ${k.asymmetricKeyType})`)
  return k
}

/** The published file `path` of a release, from a folder or from an origin, as bytes; throws when it is not there. */
function getter(dir, url) {
  if (url) {
    const base = new URL(url)
    if (!base.pathname.endsWith('/')) base.pathname += '/'
    return async (path) => {
      const res = await fetch(new URL(path, base), { cache: 'no-store' })
      if (!res.ok) throw new Error(`${path}: ${res.status}`)
      return { bytes: new Uint8Array(await res.arrayBuffer()) }
    }
  }
  return async (path) => {
    let b
    try { b = readFileSync(join(dir, path)) } catch { throw new Error(`${path}: não existe em ${dir}`) }
    return { bytes: bytesOf(b) }
  }
}

/** The manifest's files and sw.js, as found through `get`, against the manifest; returns why not, or undefined. */
async function matches(m, get, key) {
  for (const [path, want] of Object.entries(m.files)) {
    const got = await get(path)
    if ((await sha256Hex(got.bytes)) !== want) return `${path} não confere com o manifesto`
  }
  const sw = await get('sw.js')
  if ((await sha256Hex(sw.bytes)) !== m.worker) return 'sw.js não confere com o manifesto'
  if (!new TextDecoder().decode(sw.bytes).includes(JSON.stringify(key))) return 'o sw.js não traz esta chave pública'
  return undefined
}

async function signCmd() {
  const k = readPrivate(flag('key'))
  const dir = resolve(flag('dir') ?? join(webDir, 'dist'))
  const key = createPublicKey(k).export({ format: 'jwk' }).x
  let manifestBytes
  try { manifestBytes = bytesOf(readFileSync(join(dir, RELEASE_MANIFEST))) } catch { fail(`sem ${RELEASE_MANIFEST} em ${dir}: faça o build com --release-key`) }
  const m = parseManifest(manifestBytes)
  if (typeof m === 'string') fail(`${RELEASE_MANIFEST}: ${m}`)
  if (m.key !== key) fail(`o build foi feito para a chave ${m.key.slice(0, 8)}…, e esta chave é ${key.slice(0, 8)}…`)
  const why = await matches(m, getter(dir), key)
  if (why) fail(`a pasta mudou depois do build: ${why}`)
  const signature = sign(null, releaseMessage(manifestBytes), k)
  const v = await verifyRelease({ key, manifest: manifestBytes, signature: bytesOf(signature), expect: { version: m.version, files: Object.keys(m.files) } })
  if (!v.ok) fail(`a assinatura feita não confere (${v.why})`)
  writeFileSync(join(dir, RELEASE_SIGNATURE), signature)
  console.log(`sign-release  assinado: versão ${m.version}, ${Object.keys(m.files).length} arquivos, ${join(dir, RELEASE_SIGNATURE)}`)
}

async function verifyCmd() {
  const given = flag('release-key')
  if (!given) fail('uso: verify --release-key <chave pública ou arquivo> (--dir <pasta> | --url <origem>)')
  const pk = publicKeyFrom(given)
  if (pk.refusal) fail(pk.refusal)
  const url = flag('url')
  const dir = resolve(flag('dir') ?? join(webDir, 'dist'))
  const get = getter(dir, url)
  let manifest, signature
  try { [manifest, signature] = await Promise.all([get(RELEASE_MANIFEST), get(RELEASE_SIGNATURE)]) } catch (e) { fail(`release ausente: ${e.message}`) }
  const v = await verifyRelease({ key: pk.key, manifest: manifest.bytes, signature: signature.bytes })
  if (!v.ok) fail(`release recusado: ${v.why}`)
  const m = v.manifest
  try { await loadShell({ key: pk.key, version: m.version, files: Object.keys(m.files), get }) } catch (e) { fail(`release recusado: ${e.message}`) }
  const why = await matches(m, get, pk.key)
  if (why) fail(`release recusado: ${why}`)
  console.log(`sign-release  confere: versão ${m.version}, ${Object.keys(m.files).length} arquivos e o sw.js, chave ${pk.key.slice(0, 8)}… (${url ?? dir})`)
}

if (cmd === 'keygen') keygen()
else if (cmd === 'sign') await signCmd()
else if (cmd === 'verify') await verifyCmd()
else fail('uso: sign-release.mjs keygen | sign | verify (veja remote/web/RELEASE.md)')
