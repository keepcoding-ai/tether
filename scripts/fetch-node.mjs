// Puts the official Windows x64 Node (node.exe and its LICENSE) in app/dist-node/ for `npm run dist:node`. The zip comes from
// nodejs.org, is checked against that release's SHASUMS256.txt and is kept in .tmp/node-cache/ for the next build.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const VERSION = '24.22.1'
const NAME = `node-v${VERSION}-win-x64`
const BASE = `https://nodejs.org/dist/v${VERSION}`
const root = resolve(import.meta.dirname, '..')
const cache = join(root, '.tmp', 'node-cache')
const out = join(root, 'app', 'dist-node')
const zip = join(cache, `${NAME}.zip`)

async function download(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const sha256 = data => createHash('sha256').update(data).digest('hex')

const sums = (await download(`${BASE}/SHASUMS256.txt`)).toString('utf8')
const expected = sums.split('\n').map(line => line.trim().split(/\s+/)).find(([, file]) => file === `${NAME}.zip`)?.[0]
if (!expected) throw new Error(`SHASUMS256.txt não lista ${NAME}.zip`)

mkdirSync(cache, { recursive: true })
if (!existsSync(zip) || sha256(readFileSync(zip)) !== expected) {
  const data = await download(`${BASE}/${NAME}.zip`)
  if (sha256(data) !== expected) throw new Error(`${NAME}.zip: o SHA256 não confere com o SHASUMS256.txt`)
  writeFileSync(zip, data)
}

// Windows' own tar (bsdtar) reads zip; by full path, since a GNU tar earlier on PATH does not.
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
execFileSync(tar, ['-xf', zip, '-C', cache, `${NAME}/node.exe`, `${NAME}/LICENSE`], { stdio: 'inherit' })
mkdirSync(out, { recursive: true })
for (const file of ['node.exe', 'LICENSE']) copyFileSync(join(cache, NAME, file), join(out, file))
console.log(`node ${VERSION} em ${out} (${expected})`)
