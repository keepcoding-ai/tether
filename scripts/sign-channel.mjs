// Signs the update channel manifest (src/update/manifest.ts verifies it).
//   node scripts/sign-channel.mjs <channel.json>                      writes <channel.json>.sig (base64)
//   node scripts/sign-channel.mjs --check <channel.json> --pub <b64>  verifies <channel.json> against <channel.json>.sig
//   node scripts/sign-channel.mjs --gen-test-key <folder>             a throwaway pair for trials: private.pem, public.b64
// The private key comes from TETHER_UPDATE_SIGNING_KEY (PKCS8, PEM or base64 of the DER) and is never printed or written.
import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { currentUserSid, system32 } from '../src/core/private-dir.ts'
import { parseManifest, verifyChannel } from '../src/update/manifest.ts'

const USAGE = 'uso: sign-channel.mjs <channel.json> | --check <channel.json> --pub <b64> | --gen-test-key <pasta>'

const rawPublic = (key) => key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')

function signingKey() {
  const text = process.env.TETHER_UPDATE_SIGNING_KEY?.trim()
  if (!text) throw new Error('a variável TETHER_UPDATE_SIGNING_KEY não está definida; nada foi assinado')
  let key
  // The parser's own error is dropped: nothing derived from the key reaches the output.
  try {
    key = createPrivateKey(text.includes('-----BEGIN') ? text : { key: Buffer.from(text, 'base64'), format: 'der', type: 'pkcs8' })
  } catch {
    throw new Error('TETHER_UPDATE_SIGNING_KEY não é uma chave PKCS8 (PEM ou base64) legível')
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('TETHER_UPDATE_SIGNING_KEY não é uma chave Ed25519')
  return key
}

function signChannel(file) {
  const key = signingKey()
  const bytes = readFileSync(file)
  parseManifest(bytes) // a manifest the app would refuse is not signed
  writeFileSync(`${file}.sig`, sign(null, bytes, key).toString('base64') + '\n')
  console.log(`assinado: ${file}.sig (pública ${rawPublic(createPublicKey(key))})`)
}

function checkChannel(file, publicKey) {
  const manifest = verifyChannel(readFileSync(file), readFileSync(`${file}.sig`, 'utf8'), [publicKey])
  console.log(`assinatura válida: versão ${manifest.version}, sequência ${manifest.sequence}`)
}

function genTestKey(folder) {
  const dir = resolve(folder)
  const file = join(dir, 'private.pem')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  mkdirSync(dir, { recursive: true })
  // Created empty and closed to others before the key goes in; an existing file is never overwritten.
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
  if (process.platform === 'win32') {
    execFileSync(system32('icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${currentUserSid()}:F`, '/q'], { windowsHide: true, stdio: 'ignore' })
  }
  writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }))
  const pub = rawPublic(publicKey)
  writeFileSync(join(dir, 'public.b64'), pub + '\n')
  console.log(`chave descartável em ${dir}\npública: ${pub}`)
}

const args = process.argv.slice(2)
try {
  if (args[0] === '--gen-test-key' && args.length === 2) genTestKey(args[1])
  else if (args[0] === '--check' && args[2] === '--pub' && args.length === 4) checkChannel(args[1], args[3])
  else if (args.length === 1 && !args[0].startsWith('--')) signChannel(args[0])
  else throw new Error(USAGE)
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
