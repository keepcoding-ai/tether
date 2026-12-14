// A network path (UNC) is refused before any disk access: the first lstat on it already opens a connection to that server.
// The server name is a reserved one (.invalid), so even a regression touches nobody's network.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExtensionInstall } from '../../app/main/extension-install.ts'
import type { InspectResult } from '../../app/shared/extension-install.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE } from '../../app/shared/installed-extensions.ts'
import { ExtensionFolder, InstallError, STAGING_DIR, isNetworkPath } from '../../src/core/extension-install.ts'
import { readInstalledExtensions } from '../../src/core/installed-extensions.ts'
import { Executor } from '../../src/exec/executor.ts'

const base = mkdtempSync(join(tmpdir(), 'tether-ext-network-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let dirs = 0
const newDir = (): string => { const d = join(base, `d${dirs++}`); mkdirSync(d); return d }
const MESSAGE = 'Esta pasta está na rede, e uma extensão só se instala de uma pasta deste computador. Copie-a para cá e escolha a cópia.'
const NETWORK = ['\\\\tether-test.invalid\\x', '//tether-test.invalid/x', '/\\tether-test.invalid/x', '\\/tether-test.invalid\\x', '\\\\?\\UNC\\tether-test.invalid\\x', '\\\\?\\C:\\x', '\\\\.\\C:\\x', '\\\\tether-test.invalid']

function source(dir = newDir()): string {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'probe', version: '1.0.0', displayName: 'Sonda', hosts: ['main'], engines: { tether: '^1.0' }, access: ['lê as notas'] }))
  writeFileSync(join(dir, 'main.js'), 'export function activate() {}')
  return dir
}
const folderOf = (home: string) => new ExtensionFolder({ home, exec, taken: new Set(['note']), log: () => {}, trash: async () => {} })
const staging = (home: string): string[] => { const d = join(home, EXTENSIONS_DIR, STAGING_DIR); return existsSync(d) ? readdirSync(d) : [] }

describe('network paths', () => {
  test('isNetworkPath: two separators in any mix; drive letters and one slash stay', () => {
    for (const p of NETWORK) assert.equal(isNetworkPath(p), true, p)
    for (const p of ['C:\\x', 'C:/x', '/x/y', '\\x', 'x\\\\y', 'rel/x', '', 'C:\\\\x']) assert.equal(isNetworkPath(p), false, p)
  })

  test('stage and isFolder refuse with the message, and leave nothing in .staging', async () => {
    const home = newDir()
    const f = folderOf(home)
    for (const p of NETWORK) {
      await assert.rejects(f.stage(p), (e: unknown) => e instanceof InstallError && e.message === MESSAGE, p)
      await assert.rejects(f.stage(p, 'probe'), (e: unknown) => e instanceof InstallError && e.message === MESSAGE, p)
      await assert.rejects(f.isFolder(p), (e: unknown) => e instanceof InstallError && e.message === MESSAGE, p)
    }
    assert.deepEqual(staging(home), [])
  })

  test('a local folder still passes', async () => {
    const home = newDir()
    const f = folderOf(home)
    const dir = source()
    assert.equal(await f.isFolder(dir), true)
    const r = await f.stage(dir)
    assert.ok('staged' in r, JSON.stringify(r))
    assert.equal(staging(home).length, 1)
  })

  /** The app over `home`, counting the holds it takes. */
  async function app(home: string) {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
    const ipc = { handle: (ch: string, fn: unknown) => { handlers.set(ch, fn as never) }, on: () => {} }
    const installed = await readInstalledExtensions(home, ['note'])
    const state = { holds: 0 }
    const install = new ExtensionInstall({
      home, exec, ipc: ipc as never, log: () => {}, taken: ['note'],
      guard: { hold: async () => { state.holds++; return { live: () => true, release: () => {} } } },
      trash: async () => {},
      choose: () => true,
      choices: () => ({ catalog: [], choices: { enabled: [], disabled: [] }, product: { builtin: [], default: ['note'], companions: {} }, faults: [] }),
      replaced: () => {},
    } as never)
    install.begin(installed)
    const inspect = (arg: unknown): Promise<InspectResult> => Promise.resolve(handlers.get('extensions:outside-inspect')!({}, arg) as InspectResult)
    const ask = (name: string, arg?: unknown): Promise<unknown> => Promise.resolve(handlers.get(`extensions:outside-${name}`)!({}, arg))
    return { state, inspect, ask }
  }

  test('outside-inspect with a network folder answers an error and takes no hold', async () => {
    const home = newDir()
    const a = await app(home)
    // Not the share-less `\\\\srv`: the app's own `resolve` turns it into a local path before `stage`, so no network is touched.
    for (const folder of NETWORK.slice(0, -1)) assert.deepEqual(await a.inspect({ folder }), { kind: 'error', message: MESSAGE }, folder)
    assert.equal(a.state.holds, 0)
    assert.deepEqual(staging(home), [])
  })

  test('an update by id whose registered source is a network path answers an error and takes no hold', async () => {
    const home = newDir()
    const first = await app(home)
    const card = await first.inspect({ folder: source() })
    assert.ok(card.kind === 'card', JSON.stringify(card))
    assert.deepEqual(await first.ask('confirm', card.token), { ok: true })
    const file = join(home, EXTENSIONS_DIR, INSTALLED_FILE)
    const reg = JSON.parse(readFileSync(file, 'utf8'))
    reg.extensions[0].source = NETWORK[0]
    writeFileSync(file, JSON.stringify(reg))
    const a = await app(home)
    assert.deepEqual(await a.inspect({ id: 'probe' }), { kind: 'error', message: MESSAGE })
    assert.equal(a.state.holds, 0)
  })
})
