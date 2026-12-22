// Puts the hands (hands.exe, and VERSION with its version) in app/dist-hands/ for the distributables, which carry it in
// resources/hands (electron-builder.yml extraResources; read by app/main/bundled-hands.ts). The version is package.json's
// `handsVersion`, the one place it is set. The exe comes from the public release hands-v<version>, is checked against that
// release's SHA256SUMS and is kept in .tmp/hands-cache/ for the next build.
// Local source (unpublished hands): TETHER_HANDS_FILE=<path to hands.exe> skips the download and copies that file; it
// requires TETHER_HANDS_SHA256 equal to the file's SHA256, and fails without it.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).handsVersion
if (!/^\d+\.\d+\.\d+$/.test(VERSION ?? '')) throw new Error(`package.json: handsVersion inválido (${VERSION})`)
const ASSET = 'hands-windows-x64.exe'
const BASE = `https://github.com/keepcoding-ai/shared/releases/download/hands-v${VERSION}`
const cache = join(root, '.tmp', 'hands-cache', VERSION)
const out = join(root, 'app', 'dist-hands')
const cached = join(cache, ASSET)

async function download(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const sha256 = data => createHash('sha256').update(data).digest('hex')

const localFile = process.env.TETHER_HANDS_FILE
if (localFile) {
  const wanted = (process.env.TETHER_HANDS_SHA256 ?? '').trim().toLowerCase()
  if (!wanted) throw new Error('TETHER_HANDS_FILE exige TETHER_HANDS_SHA256 (o SHA256 esperado do arquivo)')
  const data = readFileSync(localFile)
  if (sha256(data) !== wanted) throw new Error(`${localFile}: o SHA256 não confere com TETHER_HANDS_SHA256`)
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'hands.exe'), data)
  writeFileSync(join(out, 'VERSION'), `${VERSION}\n`)
  console.log(`hands ${VERSION} (local: ${localFile}) em ${out} (${wanted})`)
  process.exit(0)
}

const sums = (await download(`${BASE}/SHA256SUMS`)).toString('utf8')
const expected = sums.split('\n').map(line => line.trim().split(/\s+/)).find(([, file]) => file?.replace(/^\*/, '') === ASSET)?.[0]?.toLowerCase()
if (!expected) throw new Error(`SHA256SUMS não lista ${ASSET}`)

mkdirSync(cache, { recursive: true })
if (!existsSync(cached) || sha256(readFileSync(cached)) !== expected) {
  const data = await download(`${BASE}/${ASSET}`)
  if (sha256(data) !== expected) throw new Error(`${ASSET}: o SHA256 não confere com o SHA256SUMS`)
  writeFileSync(cached, data)
}

mkdirSync(out, { recursive: true })
copyFileSync(cached, join(out, 'hands.exe'))
writeFileSync(join(out, 'VERSION'), `${VERSION}\n`)
console.log(`hands ${VERSION} em ${out} (${expected})`)
