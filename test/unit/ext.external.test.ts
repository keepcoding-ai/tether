// The extensions from outside in the three hosts: the manifest made whole from its data (app/shared/ext-manifest.ts; its validation
// is in ext.manifest.test.ts), the entries that import only what is on (app/shared/external-ext.ts), one at a time, the window's scheme (app/main/external-ext-scheme.ts), and main's and tetherd's hosts with the
// installed ones after their own index.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manifestData, manifestOf, registeredManifest, wholeManifest } from '../../app/shared/ext-manifest.ts'
import { externalEntries, externalUrl, opensWithoutExternal, ownFaults, stuckReason, type Blockable, type LoadSteps, type WindowExtension } from '../../app/shared/external-ext.ts'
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
  id: 'probe', version: '1.0.0', displayName: 'Sonda', hosts: ['renderer'], engines: { tether: '^1.0' }, access: ['nada'],
  contributes: { paneTypes: [{ id: 'probe-pane', idPrefix: 'probe:', component: 'probe', tabComponent: 'probe-tab', remote: 'pc-only', owns: 'x' }] },
}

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

  test('the window gets the name as it is shown: one with nothing to see is the id, in the title of its panes too', () => {
    const named = (displayName: string): unknown[] => {
      const there = wholeManifest(manifestData(manifestOf({ ...DATA, displayName })))
      return [there.displayName, there.contributes!.paneTypes![0]!.optionsOf({ id: 'probe:1' }).title]
    }
    assert.deepEqual(named('\u3164'), ['probe', 'probe'])
    assert.deepEqual(named('❤\uFE0F Sonda'), ['❤\uFE0F Sonda', '❤\uFE0F Sonda'])
    assert.equal(manifestOf({ ...DATA, displayName: '\u3164' }).displayName, '\u3164', 'what is installed and compared is the author\'s')
  })

  test('the window takes as it is what main already checked, the manifest of a registry included', () => {
    const entry = { id: 'probe', version: '1.0.0', displayName: 'Sonda', hosts: ['renderer'] as const, paneTypes: [{ id: 'probe-pane', idPrefix: 'probe:', component: 'probe', tabComponent: 'probe-tab' }] }
    const there = wholeManifest(structuredClone(manifestData(registeredManifest(entry))))
    assert.deepEqual([there.id, there.displayName, there.hosts, Object.keys(there.contributes!)], ['probe', 'Sonda', ['renderer'], ['paneTypes']])
    assert.equal(there.contributes!.paneTypes![0]!.optionsOf({ id: 'probe:2' }).component, 'probe')
  })
})

describe('the entries of the installed extensions', () => {
  const ext = (id: string, hosts: string[] = ['main'], more: Partial<Blockable> & { requires?: string[] } = {}): Blockable => {
    const { requires, ...rest } = more
    return { manifest: manifestOf({ id, version: '1', displayName: id, hosts, engines: { tether: '^1.0' }, access: ['nada'], ...(requires ? { requires } : {}) }), ...rest }
  }
  const good = async (): Promise<unknown> => ({ activate: () => {} })
  const never = (): Promise<unknown> => new Promise(() => {})

  test('nothing on: nothing imported, and nothing to wait for', () => {
    const r = externalEntries<string, Blockable>([ext('a'), ext('b', ['renderer'])], 'main', () => false, () => assert.fail('imported'))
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
    const r = externalEntries<string, Blockable>([ext('ok'), ext('bad'), ext('empty'), ext('off')], 'main', id => id !== 'off', (x, file) => { asked.push(`${x.manifest.id}/${file}`); return mods[x.manifest.id]!() })
    await r.loaded
    assert.deepEqual(asked, ['ok/main.js', 'bad/main.js', 'empty/main.js'])
    r.entries[0]!.activate('api')
    r.entries[0]!.deactivate!()
    assert.deepEqual(asked.slice(3), ['on api', 'off'])
    assert.throws(() => r.entries[1]!.activate('api'), /main\.js não carregou: sintaxe/)
    assert.throws(() => r.entries[2]!.activate('api'), /main\.js não exporta activate/)
  })

  test('one import at a time; one that does not answer in time is left behind, and the next goes on', async () => {
    const order: string[] = []
    const load = (x: Blockable): Promise<unknown> => {
      order.push(`+${x.manifest.id}`)
      return x.manifest.id === 'slow' ? never() : good().finally(() => { order.push(`-${x.manifest.id}`) })
    }
    const r = externalEntries<string, Blockable>([ext('a'), ext('slow'), ext('b')], 'main', () => true, load, { timeoutMs: 30 })
    await r.loaded
    assert.deepEqual(order, ['+a', '-a', '+slow', '+b', '-b'])
    assert.throws(() => r.entries[1]!.activate('api'), /main\.js não carregou: passou de 0\.03 s/)
    r.entries[2]!.activate('api')
  })

  test('a step is waited for before each import and before the activation, which names the ones that loaded; a step that fails stops nothing', async () => {
    const order: string[] = []
    const steps: LoadSteps = {
      step: async (phase, ids) => { await null; order.push(`${phase} ${ids.join(',')}`); throw new Error('disco cheio') },
      activating: id => { order.push(`activating ${id}`) },
    }
    const load = async (x: Blockable): Promise<unknown> => { order.push(`load ${x.manifest.id}`); if (x.manifest.id === 'bad') throw new Error('x'); return good() }
    const r = externalEntries<string, Blockable>([ext('a'), ext('bad'), ext('b')], 'main', () => true, load, steps)
    await r.loaded
    r.entries[0]!.activate('api')
    assert.throws(() => r.entries[1]!.activate('api'))
    assert.deepEqual(order, ['import a', 'load a', 'import bad', 'load bad', 'import b', 'load b', 'activate a,b', 'activating a'])
  })

  test('a blocked one is never imported; its activation fails with the reason', () => {
    const r = externalEntries<string, Blockable>([ext('a', ['main'], { blocked: 'mudou' })], 'main', () => true, () => assert.fail('imported'))
    assert.ok(!('loaded' in r))
    assert.throws(() => r.entries[0]!.activate('api'), /^Error: mudou$/)
  })

  test('what activate gives back is a list of what it registered, or nothing', async () => {
    const answers: Record<string, unknown> = { nada: undefined, lista: [{ dispose: () => {} }, undefined], promessa: Promise.reject(new Error('tarde')), texto: 'oi' }
    const ids = Object.keys(answers)
    const r = externalEntries<string, Blockable>(ids.map(id => ext(id)), 'main', () => true, async x => ({ activate: () => answers[x.manifest.id] }))
    await r.loaded
    r.entries[0]!.activate('api')
    assert.equal((r.entries[1]!.activate('api') as unknown[]).length, 2)
    assert.throws(() => r.entries[2]!.activate('api'), /não pode ser assíncrona/)
    assert.throws(() => r.entries[3]!.activate('api'), /precisa devolver uma lista/)
  })

  test('a failure is an extension\'s own when it is on, not blocked, and nothing it requires failed', () => {
    const list = [ext('a'), ext('needs-a', ['main'], { requires: ['a'] }), ext('kept', ['main'], { blocked: 'mudou' }), ext('off')]
    const failed = ['a', 'needs-a', 'kept', 'off', 'ours'].map(id => ({ id, error: 'x' }))
    assert.deepEqual(ownFaults(list, id => id !== 'off', failed).map(f => f.id), ['a'])
  })

  test('the texts: alone it is named, with others nothing tells which; the variable is exactly 1', () => {
    assert.equal(stuckReason(1), 'o tether travou ao carregar esta extensão')
    assert.match(stuckReason(2), /ligue uma por vez/)
    assert.deepEqual([{ TETHER_NO_EXTERNAL: '1' }, { TETHER_NO_EXTERNAL: '0' }, {}].map(opensWithoutExternal), [true, false, false])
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
    const changed = createExternalExtHandler({ extensions: [{ ...probe, files: { ...probe.files, 'renderer.js': 'a'.repeat(64) } }], isOn: () => true })
    assert.equal((await changed(new Request(externalUrl('external-probe', d, 'renderer.js')))).status, 404, 'changed after the start')
    const off = createExternalExtHandler({ extensions: [probe], isOn: () => false })
    assert.equal((await off(new Request(externalUrl('external-probe', d, 'renderer.js')))).status, 404, 'off')
  })

  test('main: the installed one activates after the index, and the window gets its data', async () => {
    const run = async (extensions: unknown, installed: InstalledExtension = probe, removed?: ExtensionManifest[], apart?: ExtensionManifest[]) => {
      const own: ExtensionEntry<TetherMain> = { manifest: { id: 'own', version: '1', displayName: 'Own', hosts: ['main'] }, activate: () => {} }
      const sync = new Map<string, (e: { returnValue?: unknown }) => void>()
      const handlers = new Map<string, (...a: unknown[]) => unknown>()
      const catalog: ExtensionManifest[] = [own.manifest]
      const host = new MainExtensionHost([own], {
        catalog, product: { builtin: [], default: ['own'], companions: {} }, home: base, userDir: base, dist: base,
        ipc: { on: (ch: string, fn: never) => { sync.set(ch, fn) }, handle: (ch: string, fn: never) => { handlers.set(ch, fn) }, removeHandler: () => {}, removeListener: () => {} } as unknown as MainHostDeps['ipc'],
        broadcast: () => {}, window: () => undefined, readSettings: () => readExtensionsSettings(extensions), writeSettings: () => {}, readFile: () => ({}), writeFile: () => {}, log: () => {},
      })
      catalog.push(installed.manifest)
      const { entries, loaded } = externalEntries<TetherMain, InstalledExtension>([installed], 'main', id => host.isOn(id), importInstalled)
      await loaded
      const result = host.activate([installed], entries, removed, apart)
      const e: { returnValue?: unknown } = {}
      sync.get('extensions:external-sync')!(e)
      return { result, settings: host.configuration.getConfigurationNodes().map(n => n.title), waited: loaded !== undefined, toWindow: structuredClone(e.returnValue), hello: handlers.get('ext:external-probe:hello')?.({}) }
    }
    const on = await run({ enabled: ['external-probe'] })
    assert.deepEqual(on.result, { active: ['own', 'external-probe'], disabled: [], failed: [] })
    assert.equal(on.hello, 'olá do app')
    assert.deepEqual(on.toWindow, [{ manifest: JSON.parse(readFileSync(join(EXTERNAL_PROBE, 'manifest.json'), 'utf8')), digest: probe.digest, style: true }])
    const former = registeredManifest({ ...probe.manifest, paneTypes: [{ id: 'external-probe', idPrefix: 'external-probe:', component: 'external-probe', tabComponent: 'external-probe' }] })
    const sent = (await run({ enabled: ['external-probe'] }, { ...probe, former })).toWindow as WindowExtension[]
    assert.deepEqual(wholeManifest(sent[0]!.former).contributes!.paneTypes!.map(t => t.idPrefix), ['external-probe:'], 'the panes of its other builds go to the window')
    const gone = { ...former, id: 'gone' }, left = { ...former, id: 'left' }
    const all = (await run({ enabled: ['external-probe'] }, probe, [gone], [left])).toWindow as WindowExtension[]
    assert.deepEqual(all.map(x => [wholeManifest(x.manifest).id, x.removed, x.apart]), [['external-probe', undefined, undefined], ['gone', true, undefined], ['left', undefined, true]], 'the one taken out and the one left out are told apart')
    const blank: ExtensionManifest = { ...probe.manifest, displayName: '\u3164', contributes: { ...probe.manifest.contributes, settings: { loud: { type: 'boolean', title: 'Alto', default: false } } } }
    assert.deepEqual((await run({ enabled: ['external-probe'] }, { ...probe, manifest: blank })).settings, ['external-probe'], 'its settings are under a name that can be read')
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

  test('tetherd: an extension from outside registers no agent, doctor check nor trace log; ours do. What one registered is taken back by discard', () => {
    const entry = (id: string, activate: (api: TetherDaemon) => void | { dispose(): void }[]): ExtensionEntry<TetherDaemon> => ({ manifest: { id, version: '1', displayName: id, hosts: ['daemon'] }, activate })
    const check = { id: 'x', run: () => ({ ok: true }) } as never
    let gone = 0
    const list = [
      entry('own', api => { api.doctor.register(check) }),
      entry('a', api => { api.agents.register({} as never) }), entry('b', api => { api.doctor.register(check) }), entry('c', api => { api.traces.register({} as never) }),
      entry('d', () => [{ dispose: () => { gone++ } }]),
    ]
    const lines: string[] = []
    const host = new DaemonExtensionHost({ home: base, log: m => { lines.push(m) }, agents: new AgentRegistry(), extensions: list, catalog: list.map(e => e.manifest), product: { builtin: ['own'], default: [], companions: {} }, enabled: ['a', 'b', 'c', 'd'], external: new Set(['a', 'b', 'c', 'd']) })
    host.activate()
    assert.deepEqual(host.activated, ['own', 'd'])
    for (const f of host.failed) assert.match(f.error, /uma extensão de fora ainda não pode registrar/, f.id)
    assert.deepEqual(host.failed.map(f => f.id), ['a', 'b', 'c'])
    const fault = { id: 'd', error: 'deu erros', digest: 'x', at: 'y' }
    host.discard(fault)
    host.discard(fault)
    assert.equal(gone, 1)
    assert.deepEqual([host.activated, host.failed.at(-1), host.failed.length], [['own'], fault, 4])
    host.dispose()
    assert.equal(gone, 1)
  })
})

test('the app page takes scripts, styles, images and fonts of the scheme, and no more than that', () => {
  const html = readFileSync(join(import.meta.dirname, '..', '..', 'app', 'renderer', 'index.html'), 'utf8')
  const csp = new Map(/Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!.split(';').map(d => { const [name, ...values] = d.trim().split(/\s+/); return [name!, values] }))
  assert.deepEqual([...csp].filter(([, v]) => v.includes('tether-ext:')).map(([k]) => k).sort(), ['font-src', 'img-src', 'script-src', 'style-src'])
  assert.deepEqual(csp.get('default-src'), ["'self'"])
  assert.deepEqual(csp.get('script-src'), ["'self'", 'tether-ext:'])
})

describe('main: what an extension from outside gets beyond the product\'s', () => {
  const base = mkdtempSync(join(tmpdir(), 'tether-external-api-'))
  after(() => rmSync(base, { recursive: true, force: true }))

  test('its folder, a log line under its id and the active desk, whose subscription goes when it is discarded', async () => {
    installExternal(base, EXTERNAL_PROBE)
    const probe = (await readInstalledExtensions(base, [])).extensions[0]!
    const sync = new Map<string, (e: unknown, ...a: unknown[]) => void>()
    const logged: string[] = []
    const own: ExtensionEntry<TetherMain> = { manifest: { id: 'own', version: '1', displayName: 'Own', hosts: ['main'] }, activate: api => { assert.equal(api.folder, undefined, 'none for the product\'s own') } }
    const catalog: ExtensionManifest[] = [own.manifest, probe.manifest]
    const host = new MainExtensionHost([own], {
      catalog, product: { builtin: [], default: ['own'], companions: {} }, home: base, userDir: base, dist: base,
      ipc: { on: (ch: string, fn: never) => { sync.set(ch, fn) }, handle: () => {}, removeHandler: () => {}, removeListener: () => {} } as unknown as MainHostDeps['ipc'],
      broadcast: () => {}, window: () => undefined, readSettings: () => readExtensionsSettings({ enabled: ['external-probe'] }), writeSettings: () => {}, readFile: () => ({}), writeFile: () => {}, log: msg => { logged.push(msg) },
    })
    let api: TetherMain | undefined
    const seen: (string | undefined)[] = []
    const entry: ExtensionEntry<TetherMain> = {
      manifest: probe.manifest,
      activate: a => { api = a; a.desks.onDidChangeActive(d => { seen.push(d?.hex) }) },
    }
    assert.deepEqual(host.activate([probe], [entry]).active, ['own', 'external-probe'])
    assert.equal(api!.folder, probe.dir)
    api!.log('oi')
    assert.ok(logged.includes('[external-probe] oi'), logged.join('\n'))
    assert.equal(api!.desks.active(), undefined, 'nothing until the window tells main')
    const desk = { id: 'd1', name: 'Mesa', color: 'blue', special: false, hex: '#1a2b3c' }
    sync.get('desk:active')!({}, desk)
    assert.deepEqual(api!.desks.active(), desk)
    assert.deepEqual(seen, ['#1a2b3c'])
    host.discard('external-probe', 'teste')
    sync.get('desk:active')!({}, { ...desk, hex: '#000000' })
    assert.deepEqual(seen, ['#1a2b3c'], 'the subscription went with the extension')
  })
})
