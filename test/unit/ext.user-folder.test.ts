// A folder of the person's own extensions (app/shared/user-ext.ts) becomes an entry of the registry linked to the folder, read
// where it is (src/core/installed-extensions.ts moveUserFolders and readLinked), and runs by the loader of the ones from outside.
// The real one is the keyboard that takes the active desk's colour: a copy of it runs here against a fake fetch and a fake
// token, so neither the network nor the person's token is ever reached.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TetherMain } from '../../app/main/ext-api.ts'
import { MainExtensionHost, type MainHostDeps } from '../../app/main/ext-host.ts'
import type { ProductExtensions } from '../../app/shared/ext-product.ts'
import { externalEntries } from '../../app/shared/external-ext.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, LINK_DIGEST, readRegistry, registryText, type InstalledEntry, type InstalledRegistry } from '../../app/shared/installed-extensions.ts'
import { readExtensionsSettings, writeExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { importInstalled, moveUserFolders, readInstalledExtensions, type InstalledExtension } from '../../src/core/installed-extensions.ts'
import { Executor } from '../../src/exec/executor.ts'

const KEYBOARD = 'C:/atrium/workspace/guga/tether-extensions/keyboard-desk-color'
const ID = 'keyboard-desk-color'
const base = mkdtempSync(join(tmpdir(), 'tether-user-folder-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let dirs = 0
const newDir = (): string => { const d = join(base, `d${dirs++}`); mkdirSync(d); return d }
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const HOUSE: ExtensionManifest = { id: 'house', version: '1', displayName: 'Casa', hosts: ['main'] }
const PRODUCT: ProductExtensions = { builtin: [], default: ['house'], companions: {} }

/** A home whose settings.json is `settings`; userDir is the home itself, as in a test or dev instance. */
function homeWith(settings: Record<string, unknown>) {
  const home = newDir()
  mkdirSync(join(home, EXTENSIONS_DIR))
  const path = join(home, 'settings.json')
  writeFileSync(path, JSON.stringify(settings, null, 2))
  const readFile = (): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  const writeFile = (file: Record<string, unknown>): void => { writeFileSync(path, JSON.stringify(file, null, 2)) }
  const logs: string[] = []
  const move = () => moveUserFolders({ home, userDir: home, taken: [HOUSE.id], exec, readFile, writeFile, log: msg => { logs.push(msg) } })
  const registryPath = join(home, EXTENSIONS_DIR, INSTALLED_FILE)
  return { home, path, readFile, writeFile, logs, move, registryPath }
}

/** Electron main's start of the extensions from outside (app/main/main.ts startExtensions) over `home`, with a fake ipc. */
async function start(h: ReturnType<typeof homeWith>) {
  const listeners = new Map<string, (e: { returnValue?: unknown }, ...a: unknown[]) => void>()
  const ipc = {
    handle: () => {}, removeHandler: () => {},
    on: (ch: string, fn: unknown) => { listeners.set(ch, fn as never) }, removeListener: (ch: string) => { listeners.delete(ch) },
  } as unknown as MainHostDeps['ipc']
  const catalog: ExtensionManifest[] = [HOUSE]
  const host = new MainExtensionHost([{ manifest: HOUSE, activate: () => {} }], {
    catalog, product: PRODUCT, home: h.home, userDir: h.home, dist: h.home, ipc, log: msg => { h.logs.push(msg) },
    broadcast: () => {}, window: () => undefined, readFile: h.readFile, writeFile: h.writeFile,
    readSettings: () => readExtensionsSettings(h.readFile().extensions), writeSettings: s => { h.writeFile({ ...h.readFile(), extensions: writeExtensionsSettings(s) }) },
  })
  const installed = await readInstalledExtensions(h.home, [HOUSE.id])
  catalog.push(...installed.extensions.map(x => x.manifest))
  const { entries, loaded } = externalEntries<TetherMain, InstalledExtension>(installed.extensions, 'main', id => host.isOn(id), importInstalled)
  if (loaded) await loaded
  const result = host.activate(installed.extensions, entries, installed.removed, installed.apart)
  const send = (ch: string, ...a: unknown[]): void => { listeners.get(ch)!({}, ...a) }
  return { host, installed, result, send }
}

describe('a folder of the person own extensions becomes a linked entry', () => {
  test('the keyboard: moved once, read where it is, active by the loader of the ones from outside, and it tells the desk colour', { skip: existsSync(KEYBOARD) ? false : 'a pasta do teclado do Guga não está nesta máquina' }, async () => {
    const copy = join(newDir(), ID)
    cpSync(KEYBOARD, copy, { recursive: true })
    const h = homeWith({ userExtensions: { dirs: [copy], enabled: [ID] }, extensionState: { [`user:${ID}`]: { seen: 3 } } })

    assert.deepEqual(await h.move(), [ID])
    const reg = JSON.parse(readFileSync(h.registryPath, 'utf8')) as InstalledRegistry
    const entry = reg.extensions.find(e => e.id === ID) as InstalledEntry
    assert.equal(entry.link, copy)
    assert.equal(entry.source, copy)
    assert.equal(entry.digest, LINK_DIGEST)
    assert.deepEqual(entry.hosts, ['main'])
    assert.equal(existsSync(join(h.home, EXTENSIONS_DIR, ID)), false, 'nothing is made under <home>/extensions/<id>')
    const file = h.readFile()
    assert.ok(readExtensionsSettings(file.extensions).enabled.includes(ID))
    assert.deepEqual((file.userExtensions as { enabled: string[] }).enabled, [])
    assert.deepEqual((file.userExtensions as { dirs: string[] }).dirs, [copy])
    assert.deepEqual((file.extensionState as Record<string, unknown>)[ID], { seen: 3 })

    const registryText = readFileSync(h.registryPath, 'utf8')
    const settingsText = readFileSync(h.path, 'utf8')
    assert.deepEqual(await h.move(), [])
    assert.equal(readFileSync(h.registryPath, 'utf8'), registryText, 'running again leaves installed.json as it was')
    assert.equal(readFileSync(h.path, 'utf8'), settingsText, 'running again leaves settings.json as it was')

    const programData = process.env.ProgramData
    const realFetch = globalThis.fetch
    const tokenDir = join(newDir(), 'FanCenter')
    mkdirSync(tokenDir, { recursive: true })
    writeFileSync(join(tokenDir, 'session.token'), 'token-de-teste')
    const calls: { url: string; body: unknown; auth: string }[] = []
    process.env.ProgramData = join(tokenDir, '..')
    globalThis.fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization ?? '' })
      return { status: 200, ok: true }
    }) as unknown as typeof fetch
    try {
      const { host, installed, result, send } = await start(h)
      const ext = installed.extensions.find(x => x.manifest.id === ID)!
      assert.equal(ext.blocked, undefined)
      assert.equal(ext.entry, 'main.ts')
      assert.ok(Object.hasOwn(ext.files, 'main.ts') && Object.hasOwn(ext.files, 'manifest.json'))
      assert.ok(result.active.includes(ID), `active: ${result.active.join(', ')}; failed: ${JSON.stringify(result.failed)}`)

      send('desk:active', { id: 'd1', name: 'Mesa', color: 'teal', special: false, hex: '#12ab34' })
      await sleep(300) // the sender's debounce is 150 ms
      const signal = calls.filter(c => c.url.endsWith('/modules/keyboard/actions/signal'))
      assert.equal(signal.length, 1)
      assert.equal((signal[0]!.body as { color: string }).color, '#12ab34')
      assert.equal(signal[0]!.auth, 'Bearer token-de-teste')
      host.store.dispose()
      await sleep(20) // its dispose posts the clearing through the same fake
    } finally {
      globalThis.fetch = realFetch
      if (programData === undefined) delete process.env.ProgramData
      else process.env.ProgramData = programData
    }
  })

  /** A home whose registry has one entry linked to `folder`. */
  function linkedHome(id: string, folder: string) {
    const h = homeWith({ extensions: { disabled: [], enabled: [id] } })
    const entry: InstalledEntry = { id, displayName: 'Ligada', hosts: ['main'], paneTypes: [], version: '1', digest: LINK_DIGEST, source: folder, installedAt: '2026-12-15T00:00:00.000Z', files: {}, link: folder }
    writeFileSync(h.registryPath, JSON.stringify({ v: 1, extensions: [entry] }))
    return h
  }

  test('a linked folder that asks for the window is blocked, with the cause', async () => {
    const folder = newDir()
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ id: 'only-window', version: '1', displayName: 'Janela', hosts: ['renderer'] }))
    writeFileSync(join(folder, 'main.js'), 'export const activate = () => {}\n')
    const { installed } = await start(linkedHome('only-window', folder))
    assert.match(installed.extensions[0]!.blocked ?? '', /só roda no main/)
  })

  test('a linked folder that is gone is blocked, and the start goes on', async () => {
    const folder = join(base, 'never-there')
    const { installed, result } = await start(linkedHome('gone-away', folder))
    assert.match(installed.extensions[0]!.blocked ?? '', /não existe mais/)
    assert.ok(result.failed.some(f => f.id === 'gone-away'))
    assert.ok(result.active.includes(HOUSE.id))
  })
})

describe('the move of the person own folders happens once', () => {
  /** A folder of the person's own extensions with id `id`, as user-ext asks it (no hosts, no engines). */
  function userFolder(id: string): string {
    const folder = join(newDir(), id)
    mkdirSync(folder)
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ id, version: '1', displayName: id }))
    writeFileSync(join(folder, 'main.js'), 'export const activate = () => {}\n')
    return folder
  }
  const marked = (h: ReturnType<typeof homeWith>): unknown => (JSON.parse(readFileSync(h.registryPath, 'utf8')) as Record<string, unknown>).userFoldersMoved
  const enabledOf = (h: ReturnType<typeof homeWith>): string[] => readExtensionsSettings(h.readFile().extensions).enabled

  test('after the first move, an id put in userExtensions.enabled turns nothing on, and the log says why', async () => {
    const first = userFolder('first-one')
    const h = homeWith({ userExtensions: { dirs: [first], enabled: ['first-one'] } })
    assert.deepEqual(await h.move(), ['first-one'])
    assert.equal(marked(h), true)

    const later = userFolder('later-one')
    h.writeFile({ ...h.readFile(), userExtensions: { dirs: [first, later], enabled: ['later-one'] } })
    const registry = readFileSync(h.registryPath, 'utf8')
    assert.deepEqual(await h.move(), [])
    assert.equal(readFileSync(h.registryPath, 'utf8'), registry, 'installed.json stays as it was')
    assert.deepEqual(enabledOf(h), ['first-one'])
    assert.ok(h.logs.includes('extensão de usuário later-one: para ligar, confirme em Extensões'), h.logs.join('\n'))
    const installed = await readInstalledExtensions(h.home, [HOUSE.id])
    assert.deepEqual(installed.extensions.map(x => x.manifest.id), ['first-one'])
  })

  test('a home with nothing to move is marked too, and an id put later turns nothing on', async () => {
    const h = homeWith({})
    assert.deepEqual(await h.move(), [])
    assert.deepEqual(JSON.parse(readFileSync(h.registryPath, 'utf8')), { v: 1, extensions: [], userFoldersMoved: true })

    const later = userFolder('later-two')
    h.writeFile({ ...h.readFile(), userExtensions: { dirs: [later], enabled: ['later-two'] } })
    assert.deepEqual(await h.move(), [])
    assert.deepEqual(enabledOf(h), [])
    assert.ok(h.logs.includes('extensão de usuário later-two: para ligar, confirme em Extensões'), h.logs.join('\n'))
    assert.deepEqual((await readInstalledExtensions(h.home, [HOUSE.id])).extensions, [])
  })

  test('a registry without the mark reads as before; the mark goes back on every write; anything but true is lossy', () => {
    const entry: InstalledEntry = { id: 'kept', displayName: 'Kept', hosts: ['main'], paneTypes: [], version: '1', digest: LINK_DIGEST, source: 'C:/x', installedAt: '2026-12-15T00:00:00.000Z', files: {}, link: 'C:/x' }
    const old = readRegistry(JSON.stringify({ v: 1, extensions: [entry] }))
    assert.deepEqual(old, { entries: [entry], removed: [], failed: [], unread: [], lossy: false })
    assert.equal(registryText(old), JSON.stringify({ v: 1, extensions: [entry] }, null, 2))
    const now = readRegistry(registryText({ ...old, userFoldersMoved: true }))
    assert.equal(now.userFoldersMoved, true)
    assert.equal(now.lossy, false)
    assert.equal(readRegistry(JSON.stringify({ v: 1, extensions: [], userFoldersMoved: 'yes' })).lossy, true)
  })
})
