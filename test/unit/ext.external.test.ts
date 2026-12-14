// The extensions from outside in the three hosts: the manifest made whole from its data (app/shared/external-ext.ts), the entries
// that import only what is on, the window's scheme (app/main/external-ext-scheme.ts), and main's and tetherd's hosts with the
// installed ones after their own index.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { externalEntries, externalUrl, manifestData, manifestOf } from '../../app/shared/external-ext.ts'
import { resolveExtensions } from '../../app/shared/ext-state.ts'
import { readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { createExternalExtHandler } from '../../app/main/external-ext-scheme.ts'
import { MainExtensionHost, type MainHostDeps } from '../../app/main/ext-host.ts'
import type { TetherMain } from '../../app/main/ext-api.ts'
import { AgentRegistry } from '../../src/agents/registry.ts'
import { importInstalled, readInstalledExtensions, type InstalledExtension } from '../../src/core/installed-extensions.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { ExtensionEntry, ExtensionManifest } from '../../extensions/types.ts'
import { EXTERNAL_PROBE, installExternal } from '../install-external-ext.ts'

const DATA = {
  id: 'probe', version: '1.0.0', displayName: 'Sonda', hosts: ['renderer'],
  contributes: { paneTypes: [{ id: 'probe-pane', idPrefix: 'probe:', component: 'probe', tabComponent: 'probe-tab', remote: 'pc-only', owns: 'x' }] },
}
const withType = (change: Record<string, unknown>) => ({ ...DATA, contributes: { paneTypes: [{ ...DATA.contributes.paneTypes[0], ...change }] } })

describe('the manifest of a manifest.json', () => {
  test('a pane type gets its options from its names; a saved title and params stay', () => {
    const type = manifestOf(DATA).contributes!.paneTypes![0]!
    assert.deepEqual(type.optionsOf({ id: 'probe:1' }), { id: 'probe:1', component: 'probe', tabComponent: 'probe-tab', title: 'Sonda', params: {} })
    assert.deepEqual(type.optionsOf({ id: 'probe:1', title: 'T', params: { a: 1 } }), { id: 'probe:1', component: 'probe', tabComponent: 'probe-tab', title: 'T', params: { a: 1 } })
    assert.equal(type.owns, undefined, 'what is not data is dropped')
  })

  test('it crosses a process as data and is made whole again', () => {
    const there = manifestOf(structuredClone(manifestData(manifestOf(DATA))))
    assert.equal(there.contributes!.paneTypes![0]!.optionsOf({ id: 'probe:2' }).component, 'probe')
  })

  test('a shape the processes would trip on before any activation is refused, naming the field', () => {
    const cases: [unknown, RegExp][] = [
      [null, /formato/], [[], /formato/], [{ ...DATA, version: 1 }, /version/], [{ ...DATA, hosts: [] }, /hosts/], [{ ...DATA, hosts: ['janela'] }, /hosts/],
      [{ ...DATA, requires: 'note' }, /requires/], [{ ...DATA, contributes: [] }, /contributes/], [{ ...DATA, contributes: { pads: {} } }, /contributes\.pads/],
      [{ ...DATA, contributes: { remote: [null] } }, /contributes\.remote/], [{ ...DATA, contributes: { settings: { a: 1 } } }, /contributes\.settings/],
      [{ ...DATA, contributes: { chooser: {} } }, /contributes\.chooser/], [withType({ idPrefix: '' }), /paneTypes: idPrefix/], [withType({ remote: undefined }), /paneTypes: remote/],
    ]
    for (const [data, reason] of cases) assert.throws(() => manifestOf(data), reason, JSON.stringify(data))
  })
})

describe('the entries of the installed extensions', () => {
  const ext = (id: string, hosts: string[] = ['main']) => ({ manifest: manifestOf({ id, version: '1', displayName: id, hosts }) })

  test('nothing on: nothing imported, and nothing to wait for', () => {
    const r = externalEntries<string, ReturnType<typeof ext>>([ext('a'), ext('b', ['renderer'])], 'main', () => false, () => assert.fail('imported'))
    assert.deepEqual(r.entries.map(e => e.manifest.id), ['a'])
    assert.ok(!('loaded' in r))
    assert.throws(() => r.entries[0]!.activate('api'), /main\.js não foi carregado/)
  })

  test('only the ones that are on are imported; a file that fails, or has no activate, fails that one', async () => {
    const asked: string[] = []
    const mods: Record<string, () => Promise<unknown>> = {
      ok: async () => ({ activate: (api: string) => { asked.push(`on ${api}`) }, deactivate: () => { asked.push('off') } }),
      bad: async () => { throw new Error('sintaxe') },
      empty: async () => ({}),
    }
    const r = externalEntries<string, ReturnType<typeof ext>>([ext('ok'), ext('bad'), ext('empty'), ext('off')], 'main', id => id !== 'off', (x, file) => { asked.push(`${x.manifest.id}/${file}`); return mods[x.manifest.id]!() })
    await r.loaded
    assert.deepEqual(asked, ['ok/main.js', 'bad/main.js', 'empty/main.js'])
    r.entries[0]!.activate('api')
    r.entries[0]!.deactivate!()
    assert.deepEqual(asked.slice(3), ['on api', 'off'])
    assert.throws(() => r.entries[1]!.activate('api'), /main\.js não carregou: sintaxe/)
    assert.throws(() => r.entries[2]!.activate('api'), /main\.js não exporta activate/)
  })
})

describe('installed on disk', () => {
  const base = mkdtempSync(join(tmpdir(), 'tether-external-'))
  after(() => rmSync(base, { recursive: true, force: true }))
  let probe: InstalledExtension
  before(async () => {
    installExternal(base, EXTERNAL_PROBE)
    const r = await readInstalledExtensions(base, [])
    assert.deepEqual(r.failed, [])
    probe = r.extensions[0]!
  })

  test('the scheme serves a listed file of an extension that is on, by its type', async () => {
    const serve = createExternalExtHandler({ extensions: [probe], isOn: id => id === 'external-probe' })
    const url = (file: string): string => externalUrl('external-probe', probe.digest, file)
    const js = await serve(new Request(url('renderer.js')))
    assert.equal(js.status, 200)
    assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8')
    assert.equal(js.headers.get('access-control-allow-origin'), '*')
    assert.equal(await js.text(), readFileSync(join(EXTERNAL_PROBE, 'renderer.js'), 'utf8'))
    assert.equal((await serve(new Request(new URL('./lib/line.js?x#y', url('renderer.js'))))).status, 200, 'a relative import')
    assert.equal((await serve(new Request(url('style.css')))).headers.get('content-type'), 'text/css; charset=utf-8')
    const head = await serve(new Request(url('style.css'), { method: 'HEAD' }))
    assert.deepEqual([head.status, await head.text()], [200, ''])
    assert.equal((await serve(new Request(url('style.css'), { method: 'POST' }))).status, 405)
  })

  test('the scheme answers 404 to everything else', async () => {
    const outside = join(base, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'x.js'), 'secret')
    writeFileSync(join(probe.dir, 'unlisted.js'), '')
    symlinkSync(outside, join(probe.dir, 'out'), 'junction')
    const listed = { ...probe, files: { ...probe.files, 'out/x.js': 'a'.repeat(64), lib: 'a'.repeat(64), 'gone.js': 'a'.repeat(64) } }
    const serve = createExternalExtHandler({ extensions: [listed], isOn: () => true })
    const at = (rest: string): string => `tether-ext://external-probe/${rest}`
    const d = probe.digest
    // Asked as raw text too: the address reaches the handler already normalized by Chromium, which it must not count on.
    for (const url of [
      at(`${d}/unlisted.js`), at(`${d}/out/x.js`), at(`${d}/lib`), at(`${d}/gone.js`), at(`${d}/`), at(d), at(`${'0'.repeat(16)}/renderer.js`), at(`${d}/%E0%A4%A`),
      at(`${d}/../${d}/renderer.js`), at(`${d}/%2e%2e/installed.json`), at(`${d}/..%2f..%2f..%2finstalled.json`), at(`${d}/toString`), `tether-ext://other/${d}/renderer.js`, `tether-file://external-probe/${d}/renderer.js`,
    ]) {
      const r = await serve({ url, method: 'GET' } as Request)
      assert.deepEqual([r.status, await r.text()], [404, ''], url)
    }
    const off = createExternalExtHandler({ extensions: [probe], isOn: () => false })
    assert.equal((await off(new Request(externalUrl('external-probe', d, 'renderer.js')))).status, 404, 'off')
  })

  test('main: the installed one activates after the index, and the window gets its data', async () => {
    const run = async (extensions: unknown) => {
      const own: ExtensionEntry<TetherMain> = { manifest: { id: 'own', version: '1', displayName: 'Own', hosts: ['main'] }, activate: () => {} }
      const sync = new Map<string, (e: { returnValue?: unknown }) => void>()
      const handlers = new Map<string, (...a: unknown[]) => unknown>()
      const catalog: ExtensionManifest[] = [own.manifest]
      const host = new MainExtensionHost([own], {
        catalog, product: { builtin: [], default: ['own'], companions: {} }, home: base, userDir: base, dist: base,
        ipc: { on: (ch: string, fn: never) => { sync.set(ch, fn) }, handle: (ch: string, fn: never) => { handlers.set(ch, fn) }, removeHandler: () => {}, removeListener: () => {} } as unknown as MainHostDeps['ipc'],
        broadcast: () => {}, window: () => undefined, readSettings: () => readExtensionsSettings(extensions), writeSettings: () => {}, readFile: () => ({}), writeFile: () => {}, log: () => {},
      })
      catalog.push(probe.manifest)
      const { entries, loaded } = externalEntries<TetherMain, InstalledExtension>([probe], 'main', id => host.isOn(id), importInstalled)
      await loaded
      const result = host.activate([probe], entries)
      const e: { returnValue?: unknown } = {}
      sync.get('extensions:external-sync')!(e)
      return { result, waited: loaded !== undefined, toWindow: structuredClone(e.returnValue), hello: handlers.get('ext:external-probe:hello')?.({}) }
    }
    const on = await run({ enabled: ['external-probe'] })
    assert.deepEqual(on.result, { active: ['own', 'external-probe'], disabled: [], failed: [] })
    assert.equal(on.hello, 'olá do app')
    assert.deepEqual(on.toWindow, [{ manifest: JSON.parse(readFileSync(join(EXTERNAL_PROBE, 'manifest.json'), 'utf8')), digest: probe.digest, style: true }])
    const off = await run({})
    assert.deepEqual(off.result, { active: ['own'], disabled: ['external-probe'], failed: [] })
    assert.equal(off.waited, false)
    assert.equal(off.hello, undefined)
  })

  test('tetherd: the list and the catalog together; one that does not load is a failure with its reason', async () => {
    const broken: InstalledExtension = { ...probe, dir: join(base, 'nowhere'), manifest: { ...probe.manifest, id: 'broken-probe' } }
    const list = [broken, probe]
    const own: ExtensionEntry<TetherDaemon> = { manifest: { id: 'own', version: '1', displayName: 'Own', hosts: ['daemon'] }, activate: () => {} }
    const catalog = [own.manifest, ...list.map(x => x.manifest)]
    const product = { builtin: ['own'], default: [], companions: {} }
    const enabled = ['external-probe', 'broken-probe']
    const states = resolveExtensions(catalog, { enabled, disabled: [] }, product)
    const { entries, loaded } = externalEntries<TetherDaemon, InstalledExtension>(list, 'daemon', id => states.get(id)?.state === 'on', importInstalled)
    await loaded
    const host = new DaemonExtensionHost({ home: base, log: () => {}, agents: new AgentRegistry(), extensions: [own, ...entries], catalog, product, enabled })
    host.activate()
    assert.deepEqual(host.activated, ['own', 'external-probe'])
    assert.deepEqual(host.failed.map(f => f.id), ['broken-probe'])
    assert.match(host.failed[0]!.error, /daemon\.js não carregou/)
    host.dispose()
  })
})

test('the app page takes scripts, styles, images and fonts of the scheme, and no more than that', () => {
  const html = readFileSync(join(import.meta.dirname, '..', '..', 'app', 'renderer', 'index.html'), 'utf8')
  const csp = new Map(/Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!.split(';').map(d => { const [name, ...values] = d.trim().split(/\s+/); return [name!, values] }))
  assert.deepEqual([...csp].filter(([, v]) => v.includes('tether-ext:')).map(([k]) => k).sort(), ['font-src', 'img-src', 'script-src', 'style-src'])
  assert.deepEqual(csp.get('default-src'), ["'self'"])
  assert.deepEqual(csp.get('script-src'), ["'self'", 'tether-ext:'])
})
