// Makes the app layer of a Windows distributable: tether-<version>-win-x64[-node]-app.zip, resources/ alone of the unpacked
// app, which an install puts over a copy of the runtime it has when the Electron is the same (src/update/stage.ts).
//   node scripts/app-layer.mjs <dist folder> [--out <folder>] [--channel <channel.json> --url <address of the zip>]
// <dist folder> holds win-unpacked (electron-builder.yml `directories.output`); run it after each variant is built, before the
// next one overwrites that folder. With --channel, the entry goes into the manifest's layers.app, to be signed after
// (scripts/sign-channel.mjs). What changes in the executable with the same Electron (fuses, icon) does not travel in a
// layer: publish none for such a version.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { system32 } from '../src/core/private-dir.ts'
import { isVersion, parseManifest } from '../src/update/manifest.ts'

const USAGE = 'uso: app-layer.mjs <pasta do dist> [--out <pasta>] [--channel <channel.json> --url <endereço do zip>]'

async function sha256Of(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function pack(dist, out, version) {
  const unpacked = resolve(dist, 'win-unpacked')
  if (!existsSync(join(unpacked, 'resources', 'app.asar'))) throw new Error(`não achei resources/app.asar em ${unpacked}`)
  const electron = readFileSync(join(unpacked, 'version'), 'utf8').trim().replace(/^v/, '')
  if (!electron) throw new Error(`o arquivo version de ${unpacked} está vazio: não sei qual é o Electron`)
  const node = existsSync(join(unpacked, 'resources', 'node'))
  const name = `tether-${version}-win-x64${node ? '-node' : ''}-app.zip`
  mkdirSync(out, { recursive: true })
  const zip = resolve(out, name)
  // Windows' own tar (bsdtar) writes zip; GNU tar, which may come first on PATH, does not.
  const tar = process.platform === 'win32' ? system32('tar.exe') : 'tar'
  execFileSync(tar, ['-a', '-cf', relative(unpacked, zip), 'resources'], { cwd: unpacked, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] })
  return { zip, entry: { name, size: statSync(zip).size, sha256: await sha256Of(zip), electron } }
}

/** Puts the entry in the manifest's layers.app, replacing the one of the same name; every other field stays. */
function record(file, entry) {
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const others = (manifest.layers?.app ?? []).filter(a => a.name !== entry.name)
  manifest.layers = { ...manifest.layers, app: [...others, entry] }
  const text = JSON.stringify(manifest, null, 2) + '\n'
  parseManifest(Buffer.from(text)) // a manifest the app would refuse is not written
  writeFileSync(file, text)
}

try {
  const [dist, ...rest] = process.argv.slice(2)
  const flags = {}
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--out', '--channel', '--url'].includes(rest[i]) || rest[i + 1] === undefined) throw new Error(USAGE)
    flags[rest[i].slice(2)] = rest[i + 1]
  }
  if (!dist || dist.startsWith('--') || !flags.channel !== !flags.url) throw new Error(USAGE)
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'))
  if (!isVersion(version)) throw new Error('package.json não tem uma versão x.y.z')
  const { zip, entry } = await pack(dist, flags.out ?? dist, version)
  if (flags.channel) record(flags.channel, { name: entry.name, url: flags.url, size: entry.size, sha256: entry.sha256, electron: entry.electron })
  console.log(`camada do app: ${zip}\n${JSON.stringify(entry)}`)
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
