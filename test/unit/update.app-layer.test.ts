// The app layer (scripts/app-layer.mjs, src/update/stage.ts): a zip of resources/ alone put over a copy of the running
// version's runtime. Zips are made by the system's tar over temp trees; no request leaves the process.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { after, describe, test } from 'node:test'
import { system32 } from '../../src/core/private-dir-core.ts'
import { Updater } from '../../src/update/apply.ts'
import { pickAsset, pickLayer } from '../../src/update/asset.ts'
import { UpdateChecker } from '../../src/update/checker.ts'
import { appExe } from '../../src/update/launch-command.ts'
import { versionDir, writeCurrent } from '../../src/update/layout.ts'
import { parseManifest, type AppLayer, type Asset } from '../../src/update/manifest.ts'
import { stageUpdate, zipEntries, type StageOptions } from '../../src/update/stage.ts'
import { readUpdateState, updateStatePath, writeUpdateState } from '../../src/update/state.ts'

const folders: string[] = []
after(() => { for (const f of folders) rmSync(f, { recursive: true, force: true, maxRetries: 10 }) })

function temp(prefix = 'tether-layer-ção-'): string {
  const folder = mkdtempSync(join(tmpdir(), prefix))
  folders.push(folder)
  return folder
}

function tree(folder: string, files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true })
    writeFileSync(join(folder, name), text)
  }
  return folder
}

/** The files under `folder`, by relative name. */
const files = (folder: string): Record<string, string> => Object.fromEntries(
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => [relative(folder, join(e.parentPath, e.name)).replaceAll('\\', '/'), readFileSync(join(e.parentPath, e.name), 'utf8')] as const)
    .sort(([a], [b]) => a.localeCompare(b)))

function zipOf(content: Record<string, string>): Buffer {
  const from = tree(temp(), content)
  const out = temp()
  const tar = process.platform === 'win32' ? system32('tar.exe') : 'tar'
  execFileSync(tar, ['-a', '-cf', relative(from, join(out, 'a.zip')), ...readdirSync(from)], { cwd: from })
  return readFileSync(join(out, 'a.zip'))
}

const ELECTRON = '45.1.0'
const APP = { 'resources/app.asar': 'the new app', 'resources/app.asar.unpacked/src/new.ts': 'new code' }
const RUNTIME = { [appExe()]: 'the runtime', 'version': ELECTRON, 'locales/pt-BR.pak': 'words' }
const OLD = { ...RUNTIME, 'resources/app.asar': 'the old app', 'resources/app.asar.unpacked/src/gone.ts': 'old code' }
const FULL = { ...RUNTIME, ...APP }

const fullZip = zipOf(FULL)
const appZip = zipOf(APP)

const asset = (name: string, bytes: Buffer): Asset => ({ name, url: `http://localhost/${name}`, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
const layerOf = (bytes: Buffer, electron = ELECTRON): AppLayer => ({ ...asset('app.zip', bytes), electron })

/** An install on 0.1.0 and a server of the two zips. */
async function world(layer: AppLayer, served: Buffer | Response | Error = appZip, base: Record<string, string> = OLD) {
  const root = temp()
  tree(versionDir(root, '0.1.0'), base)
  await writeCurrent(root, { current: '0.1.0', confirmed: '0.1.0', bad: [] })
  const requests: string[] = []
  const logs: string[] = []
  const options: StageOptions = {
    root, version: '0.2.0', statePath: updateStatePath(join(root, 'home')), asset: asset('full.zip', fullZip),
    layer: { asset: layer, base: versionDir(root, '0.1.0') }, log: m => logs.push(m),
    fetch: async url => {
      const name = String(url).split('/').pop()!
      requests.push(name)
      if (name === 'full.zip') return new Response(new Uint8Array(fullZip))
      if (served instanceof Error) throw served
      return served instanceof Response ? served.clone() : new Response(new Uint8Array(served))
    },
  }
  return { root, options, requests, logs }
}

describe('app layer: what the channel lists', () => {
  const layers = ['tether-0.2.0-win-x64-node-app.zip', 'tether-0.2.0-win-x64-app.zip'].map(name => ({ ...layerOf(appZip), name }))
  const assets = ['tether-0.2.0-win-x64.zip', 'tether-0.2.0-win-x64-node.zip'].map(name => asset(name, fullZip))

  test('the layer of the system and variant, never taken for the full zip nor the full zip for it', () => {
    const target = { platform: 'win32' as const, arch: 'x64' }
    assert.equal(pickLayer(layers, { ...target, node: false })?.name, 'tether-0.2.0-win-x64-app.zip')
    assert.equal(pickLayer(layers, { ...target, node: true })?.name, 'tether-0.2.0-win-x64-node-app.zip')
    assert.equal(pickLayer(layers, { ...target, arch: 'arm64', node: false }), undefined)
    assert.equal(pickAsset(layers, { ...target, node: false }), undefined)
    assert.equal(pickLayer(assets as AppLayer[], { ...target, node: false }), undefined)
  })

  test('layers.app is read; other layers and a `layers` of another shape are ignored; a bad entry refuses the manifest', () => {
    const read = (layersField: unknown) => parseManifest(Buffer.from(JSON.stringify({ sequence: 1, version: '0.2.0', assets, layers: layersField })))
    assert.deepEqual(read({ app: layers, electron: { url: 'x' } }).layers, { app: layers })
    assert.equal(read([]).layers, undefined)
    assert.equal(read({ electron: {} }).layers, undefined)
    assert.throws(() => read({ app: [asset('tether-0.2.0-win-x64-app.zip', appZip)] }), /layers\.app/)
  })
})

describe('app layer: staging', () => {
  test('the new version is the runtime of the current one with the layer\'s resources, and nothing of the old ones', async () => {
    const w = await world(layerOf(appZip))
    const folder = await stageUpdate(w.options)
    assert.deepEqual(files(folder), files(tree(temp(), FULL)))
    assert.deepEqual(files(versionDir(w.root, '0.1.0')), files(tree(temp(), OLD)))
    assert.deepEqual(w.requests, ['app.zip'])
  })

  test('another Electron, or one that cannot be told, takes the full zip', async () => {
    for (const w of [await world(layerOf(appZip, '46.0.0')), await world(layerOf(appZip), appZip, { [appExe()]: 'x', 'resources/app.asar': 'a' })]) {
      assert.deepEqual(files(await stageUpdate(w.options)), files(tree(temp(), FULL)))
      assert.deepEqual(w.requests, ['full.zip'])
    }
  })

  test('a corrupt layer is never unpacked and the full zip is taken', async () => {
    const broken = Buffer.from(appZip)
    broken[40] = broken[40]! ^ 0xff
    const w = await world(layerOf(appZip), broken)
    assert.deepEqual(files(await stageUpdate(w.options)), files(tree(temp(), FULL)))
    assert.deepEqual(w.requests, ['app.zip', 'app.zip', 'full.zip']) // downloaded again once, as any asset
    assert.match(w.logs.join('\n'), /não serviu/)
  })

  test('a layer that reaches out of resources, one without app.asar, a missing one and a runtime without its program', async () => {
    const stray = zipOf({ ...APP, [appExe()]: 'another' })
    const empty = zipOf({ 'resources/other': 'x' })
    const worlds = [
      await world(layerOf(stray), stray),
      await world(layerOf(empty), empty),
      await world(layerOf(appZip), new Response('no', { status: 404 })),
      await world(layerOf(appZip), appZip, { version: ELECTRON, 'resources/app.asar': 'a' }),
    ]
    for (const w of worlds) {
      assert.deepEqual(files(await stageUpdate(w.options)), files(tree(temp(), FULL)))
      assert.equal(w.requests.at(-1), 'full.zip')
    }
  })

  test('with no network the layer waits for the next try, without falling to the full zip', async () => {
    const w = await world(layerOf(appZip), new Error('offline'))
    await assert.rejects(stageUpdate(w.options), (e: unknown) => (e as { code?: unknown }).code === 'network')
    assert.deepEqual(w.requests, ['app.zip'])
    assert.equal(existsSync(versionDir(w.root, '0.2.0')), false)
  })

  test('from the signed channel to versions/<v>: the checker keeps the layer and apply stages from it', async () => {
    const w = await world(layerOf(appZip))
    const home = join(w.root, 'home')
    const node = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
    const full = { ...w.options.asset, name: `tether-0.2.0-${node}-${process.arch}.zip` }
    const layer = { ...layerOf(appZip), name: `tether-0.2.0-${node}-${process.arch}-app.zip`, url: 'http://localhost/app.zip' }
    const bytes = Buffer.from(JSON.stringify({ sequence: 1, version: '0.2.0', assets: [{ ...full, url: 'http://localhost/full.zip' }], layers: { app: [layer] } }))
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const signature = sign(null, bytes, privateKey).toString('base64')
    await new UpdateChecker({
      home, current: '0.1.0', channel: () => 'stable', url: () => 'http://localhost/stable.json', fromSource: false,
      publicKeys: [publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')],
      fetch: async url => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(url.endsWith('.sig') ? Buffer.from(signature) : bytes).buffer }),
    }).checkNow()
    const done = await new Updater({
      root: w.root, home, current: '0.1.0', nodeAsset: false, busy: () => false, fetch: w.options.fetch!,
      holdDaemon: () => {}, handoff: async () => {}, relaunch: async () => {},
    }).apply({ by: 'person', mode: 'now' })
    assert.equal(done.step, 'relaunching', done.error?.message)
    assert.deepEqual(done.layer, layer)
    assert.deepEqual(w.requests, ['app.zip'])
    assert.deepEqual(files(versionDir(w.root, '0.2.0')), files(tree(temp(), FULL)))
    assert.deepEqual((await readUpdateState(updateStatePath(home)))?.apply?.layer, layer)
  })
})

describe('app layer: the build step', () => {
  const script = join(import.meta.dirname, '../../scripts/app-layer.mjs')
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string }
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

  test('zips resources/ alone, names the variant and records it in the manifest, which then stages', async () => {
    for (const node of [false, true]) {
      const dist = temp()
      const resources = { ...APP, ...(node ? { 'resources/node/node.exe': 'node' } : {}) }
      tree(join(dist, 'win-unpacked'), { ...RUNTIME, ...resources })
      const channel = join(temp(), 'stable.json')
      writeFileSync(channel, JSON.stringify({ sequence: 4, version, rollout: 25, hostProtocol: [1], layers: { electron: { url: 'kept' } } }))
      const name = `tether-${version}-win-x64${node ? '-node' : ''}-app.zip`
      const out = run(dist, '--channel', channel, '--url', `http://localhost/${name}`)
      assert.equal(out.status, 0, out.stderr)

      const zip = join(dist, name)
      const names = (await zipEntries(zip)).filter(e => !e.folder).map(e => e.name).sort()
      assert.deepEqual(names, Object.keys(resources).sort())
      const written = JSON.parse(readFileSync(channel, 'utf8')) as { rollout: number; hostProtocol: number[]; layers: { app: AppLayer[]; electron: unknown } }
      const bytes = readFileSync(zip)
      assert.deepEqual(written.layers.app, [{ ...asset(name, bytes), electron: ELECTRON }])
      assert.deepEqual([written.rollout, written.hostProtocol, written.layers.electron], [25, [1], { url: 'kept' }])

      const w = await world(written.layers.app[0]!, bytes)
      w.options.layer!.asset = { ...written.layers.app[0]!, url: 'http://localhost/app.zip' }
      assert.deepEqual(files(await stageUpdate(w.options)), files(join(dist, 'win-unpacked')))
      assert.deepEqual(w.requests, ['app.zip'])
    }
  })

  test('a folder without the unpacked app, or half of the manifest options, is an error', () => {
    assert.equal(run(temp()).status, 1)
    assert.match(run(temp(), '--url', 'x').stderr, /uso:/)
  })
})
