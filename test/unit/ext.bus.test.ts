// F9 0b: the extensions' IPC bus (app/shared/ext-ipc.ts) between a renderer TetherUi and a main TetherMain, over an
// in-memory pair that behaves like ipcRenderer/ipcMain (invoke → handle, send → on, main broadcast → renderer on);
// Electron main's host (app/main/ext-host.ts): activation by level and choice, the screen's switch, the settings
// registry (app/shared/vscode-configuration-registry.ts) and the core channels.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { extChannel, mainIpc, uiIpc, type ExtTransport, type MainIpcTransport } from '../../app/shared/ext-ipc.ts'
import { ConfigurationRegistry, normalizeSetting, readExtensionsSettings, withSetting, writeExtensionsSettings, type ExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { parseSettings } from '../../app/shared/settings-file.ts'
import { activateExtensions } from '../../app/shared/ext-activation.ts'
import { PRODUCT_EXTENSIONS, type ProductExtensions } from '../../app/shared/ext-product.ts'
import { resolveExtensions } from '../../app/shared/ext-state.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { MainExtensionHost, type MainExtensionsList, type MainHostDeps } from '../../app/main/ext-host.ts'
import type { TetherMain } from '../../app/main/ext-api.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionEntry, ExtensionManifest } from '../../extensions/types.ts'

type Listener = (event: { returnValue?: unknown }, ...args: unknown[]) => unknown

/** ipcMain + ipcRenderer in one process: what Electron does across the bridge, minus serialization (checked with structuredClone). */
function fakeIpc() {
  const handlers = new Map<string, Listener>()
  const mainListeners = new Map<string, Set<Listener>>()
  const rendererListeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const main: MainIpcTransport & MainHostDeps['ipc'] = {
    handle: (ch, fn) => { if (handlers.has(ch)) throw new Error(`second handler for ${ch}`); handlers.set(ch, fn as Listener) },
    removeHandler: ch => { handlers.delete(ch) },
    on: (ch, fn) => { let s = mainListeners.get(ch); if (!s) mainListeners.set(ch, s = new Set()); s.add(fn as Listener) },
    removeListener: (ch, fn) => { mainListeners.get(ch)?.delete(fn as Listener) },
  }
  const broadcast = (ch: string, ...args: unknown[]): void => { for (const l of rendererListeners.get(ch) ?? []) l(...structuredClone(args)) }
  const renderer = {
    invoke: async (ch: string, ...args: unknown[]) => {
      const h = handlers.get(ch)
      if (!h) throw new Error(`No handler registered for '${ch}'`)
      return structuredClone(await h({}, ...structuredClone(args)))
    },
    send: (ch: string, ...args: unknown[]) => { for (const l of mainListeners.get(ch) ?? []) l({}, ...structuredClone(args)) },
    sendSync: (ch: string, ...args: unknown[]) => { const e: { returnValue?: unknown } = {}; for (const l of mainListeners.get(ch) ?? []) l(e, ...args); return structuredClone(e.returnValue) },
    on: (ch: string, l: (...args: unknown[]) => void) => { let s = rendererListeners.get(ch); if (!s) rendererListeners.set(ch, s = new Set()); s.add(l); return () => { s.delete(l) } },
  }
  // What preload.ts exposes as window.tether.ext.
  const ext: ExtTransport = {
    invoke: (id, ch, ...args) => renderer.invoke(extChannel(id, ch), ...args),
    send: (id, ch, ...args) => renderer.send(extChannel(id, ch), ...args),
    on: (id, ch, l) => renderer.on(extChannel(id, ch), l),
  }
  return { main, broadcast, renderer, ext, handlers }
}

interface EchoChannels {
  invoke: { add: (a: number, b: number) => number; read: (path: string) => { ok: boolean; text: string } }
  send: { flush: (path: string, text: string) => void }
  events: { changed: (path: string) => void }
}

describe('the extensions IPC bus', () => {
  test('channels are namespaced ext:<id>:<channel>, and a name that could escape is refused', () => {
    assert.equal(extChannel('note', 'read'), 'ext:note:read')
    assert.equal(extChannel('quick-open', 'search.v2'), 'ext:quick-open:search.v2')
    for (const [id, ch] of [['Note', 'x'], ['a:b', 'x'], ['', 'x'], ['note', ''], ['note', 'a:b'], ['note', '../x']]) assert.throws(() => extChannel(id!, ch!), `${id} ${ch}`)
  })

  test('invoke, send and events round-trip between a renderer and a main side, typed by the channel map', async () => {
    const { main, broadcast, ext } = fakeIpc()
    const m = mainIpc<EchoChannels>('echo', main, broadcast)
    const ui = uiIpc<EchoChannels>('echo', ext)
    const flushed: string[] = []
    const changed: string[] = []
    m.handle('add', (a, b) => a + b)
    m.handle('read', async path => ({ ok: true, text: `conteúdo de ${path}` }))
    const flushSub = m.on('flush', (path, text) => { flushed.push(`${path}=${text}`) })
    const sub = ui.on('changed', path => { changed.push(path) })
    assert.equal(await ui.invoke('add', 2, 3), 5)
    assert.deepEqual(await ui.proxy().read('a.md'), { ok: true, text: 'conteúdo de a.md' })
    ui.send('flush', 'a.md', 'x')
    m.send('changed', 'a.md')
    sub.dispose()
    m.send('changed', 'b.md')
    flushSub.dispose()
    ui.send('flush', 'b.md', 'y')
    assert.deepEqual(flushed, ['a.md=x'])
    assert.deepEqual(changed, ['a.md'])
  })

  test('two extensions with the same channel name do not collide; disposing a handler unregisters it', async () => {
    const { main, broadcast, ext, handlers } = fakeIpc()
    const a = mainIpc<EchoChannels>('a', main, broadcast).handle('add', () => 1)
    mainIpc<EchoChannels>('b', main, broadcast).handle('add', () => 2)
    assert.equal(await uiIpc<EchoChannels>('a', ext).invoke('add', 0, 0), 1)
    assert.equal(await uiIpc<EchoChannels>('b', ext).invoke('add', 0, 0), 2)
    a.dispose()
    assert.ok(!handlers.has('ext:a:add'))
    await assert.rejects(uiIpc<EchoChannels>('a', ext).invoke('add', 0, 0))
  })
})

describe('the settings registry', () => {
  test('normalizes by schema: wrong type, out of enum, out of bounds read as the default', () => {
    assert.equal(normalizeSetting({ type: 'boolean', default: true, title: '' }, 'no'), true)
    assert.equal(normalizeSetting({ type: 'boolean', default: true, title: '' }, false), false)
    assert.equal(normalizeSetting({ type: 'string', default: 'a', title: '', enum: ['a', 'b'] }, 'c'), 'a')
    assert.equal(normalizeSetting({ type: 'string', default: 'a', title: '', enum: ['a', 'b'] }, 'b'), 'b')
    assert.equal(normalizeSetting({ type: 'number', default: 5, title: '', min: 1, max: 9 }, 10), 5)
    assert.equal(normalizeSetting({ type: 'number', default: 5, title: '', min: 1, max: 9 }, NaN), 5)
    assert.equal(normalizeSetting({ type: 'number', default: 5, title: '', min: 1, max: 9 }, 7), 7)
  })

  test('reads settings.json `extensions` tolerantly and writes it back with `disabled` first', () => {
    assert.deepEqual(readExtensionsSettings(undefined), { enabled: [], disabled: [], values: {} })
    assert.deepEqual(readExtensionsSettings([1]), { enabled: [], disabled: [], values: {} })
    const s = readExtensionsSettings({ disabled: ['note', 7, 'Bad', 'note'], note: { wordWrap: false }, 'Bad.id': { x: 1 }, junk: 3 })
    assert.deepEqual(s, { enabled: [], disabled: ['note'], values: { note: { wordWrap: false } } })
    assert.deepEqual(Object.keys(writeExtensionsSettings(withSetting(s, 'quick-open', 'max', 9))), ['disabled', 'note', 'quick-open'])
  })

  test('`enabled` reads as tolerantly as `disabled`, in both forms, survives a write, and is never an extension', () => {
    for (const text of [
      '{ "extensions.enabled": ["efforts", 7, "Bad", "efforts"], "extensions.disabled": ["note"], "extensions.note.wordWrap": false }',
      '{ "extensions": { "enabled": ["efforts", 7, "Bad", "efforts"], "disabled": ["note"], "note": { "wordWrap": false } } }',
    ]) {
      const s = readExtensionsSettings(parseSettings(text).value.extensions)
      assert.deepEqual(s, { enabled: ['efforts'], disabled: ['note'], values: { note: { wordWrap: false } } })
      assert.deepEqual(readExtensionsSettings(writeExtensionsSettings(s)), s)
      assert.deepEqual(withSetting(s, 'quick-open', 'max', 9).enabled, ['efforts'])
      for (const list of ['enabled', 'disabled']) assert.equal(withSetting(s, list, 'x', true), s)
    }
    assert.deepEqual(readExtensionsSettings({ enabled: { x: true }, disabled: { x: true } }), { enabled: [], disabled: [], values: {} })
    assert.deepEqual(readExtensionsSettings({ enabled: ['note'], disabled: ['note'] }), { enabled: ['note'], disabled: ['note'], values: {} })
  })

  test('properties by full key; undeclared keys read undefined; duplicate registration throws', () => {
    const r = new ConfigurationRegistry()
    const d = r.registerConfiguration({ id: 'note', properties: { wordWrap: { type: 'boolean', default: true, title: 'Quebra de linha' } } })
    assert.deepEqual(Object.keys(r.getConfigurationProperties()), ['extensions.note.wordWrap'])
    const settings: ExtensionsSettings = { enabled: [], disabled: [], values: { note: { wordWrap: 'x' } } }
    assert.equal(r.read(settings, 'note', 'wordWrap'), true)
    assert.equal(r.read(settings, 'note', 'other'), undefined)
    assert.throws(() => r.registerConfiguration({ id: 'note', properties: {} }))
    d.dispose()
    assert.equal(r.read(settings, 'note', 'wordWrap'), undefined)
  })
})

const manifest = (id: string, extra: Partial<ExtensionManifest> = {}): ExtensionManifest => ({ id, version: '0.1.0', displayName: id.toUpperCase(), hosts: ['main'], ...extra })

describe('Electron main extension host', () => {
  /** By default the catalog is `list`, all of it at the `default` level. */
  function setup(list: ExtensionEntry<TetherMain>[], initial: unknown = {}, catalog: readonly ExtensionManifest[] = list.map(e => e.manifest), product: ProductExtensions = { builtin: [], default: catalog.map(m => m.id), companions: {} }, daemonFailed: MainHostDeps['daemonFailed'] = () => undefined, nextCatalog = catalog) {
    const ipc = fakeIpc()
    let stored = readExtensionsSettings(initial)
    let file: Record<string, unknown> = {}
    const logs: string[] = []
    let writes = 0
    const host = new MainExtensionHost(list, {
      catalog, nextCatalog, product, home: 'H', userDir: 'H', dist: 'D', ipc: ipc.main, broadcast: ipc.broadcast, window: () => undefined,
      readSettings: () => stored, writeSettings: s => { stored = s; writes++ }, log: m => logs.push(m), daemonFailed,
      readFile: () => ({ ...file, extensions: writeExtensionsSettings(stored) }),
      writeFile: f => { file = f; stored = readExtensionsSettings(f.extensions) },
    })
    return { ipc, host, logs, stored: () => stored, writes: () => writes }
  }

  test('activates the index minus the disabled ones; a requirement on a disabled one turns it off too; the rest stays up', () => {
    const activated: string[] = []
    const entry = (id: string, extra: Partial<ExtensionManifest> = {}): ExtensionEntry<TetherMain> => ({ manifest: manifest(id, extra), activate: api => { activated.push(`${api.id}@${api.home}`) } })
    const { host } = setup([entry('a'), entry('b'), entry('c', { requires: ['b'] }), { manifest: manifest('d'), activate: () => { throw new Error('boom') } }], { disabled: ['b'] })
    const r = host.activate()
    assert.deepEqual(activated, ['a@H'])
    assert.deepEqual(r.active, ['a'])
    assert.deepEqual(r.disabled, ['b', 'c'])
    assert.deepEqual(r.failed, [{ id: 'd', error: 'boom' }])
  })

  test('TetherMain: the bus from activate, settings by schema, changes broadcast to the renderer and to main listeners', async () => {
    let api: TetherMain | undefined
    const { ipc, host, stored } = setup([{ manifest: manifest('note', { contributes: { settings: { wordWrap: { type: 'boolean', default: true, title: 'Quebra' } } } }), activate: a => { api = a; return [a.ipc<EchoChannels>().handle('add', (x, y) => x * y)] } }])
    host.activate()
    assert.equal(await uiIpc<EchoChannels>('note', ipc.ext).invoke('add', 4, 5), 20)
    assert.equal(api!.settings.get('wordWrap'), true)
    const seenMain: unknown[] = []
    const seenRenderer: unknown[] = []
    api!.settings.onChange('wordWrap', v => seenMain.push(v))
    ipc.renderer.on('tether:ext-setting', c => seenRenderer.push(c))
    ipc.renderer.send('extsettings:set', 'note', 'wordWrap', false)
    assert.equal(api!.settings.get('wordWrap'), false)
    assert.deepEqual(stored(), { enabled: [], disabled: [], values: { note: { wordWrap: false } } })
    ipc.renderer.send('extsettings:set', 'note', 'wordWrap', 'garbage') // normalized: the default
    ipc.renderer.send('extsettings:set', 'Note', 'wordWrap', true) // refused: not an id
    ipc.renderer.send('extsettings:set', 'note', 'obj', { a: 1 }) // refused: not a setting value
    assert.deepEqual(seenMain, [false, true])
    assert.deepEqual(seenRenderer, [{ id: 'note', key: 'wordWrap', value: false }, { id: 'note', key: 'wordWrap', value: true }])
    assert.deepEqual(ipc.renderer.sendSync('extsettings:get-sync'), { enabled: [], disabled: [], values: { note: { wordWrap: true } } })
  })

  test('extensions:list serves the main manifests, the choices, the failures and whether it runs from the source', async () => {
    const { ipc, host } = setup([{ manifest: manifest('a'), activate: () => { throw new Error('x') } }, { manifest: manifest('b'), activate: () => { } }], { disabled: ['b'] })
    host.activate()
    assert.deepEqual(await ipc.renderer.invoke('extensions:list'), { manifests: [manifest('a'), manifest('b')], choices: { enabled: [], disabled: ['b'] }, activeChoices: { enabled: [], disabled: ['b'] }, failed: [{ id: 'a', error: 'x' }], fromSource: true })
  })

  test('extensions:list keeps the choices main activated with, and says what failed in tetherd only when it is known', async () => {
    let daemonFailed: MainExtensionsList['daemonFailed']
    const { ipc, host } = setup([{ manifest: manifest('a'), activate: () => { } }], {}, undefined, undefined, () => daemonFailed)
    const list = async () => await ipc.renderer.invoke('extensions:list') as MainExtensionsList
    assert.ok(!('activeChoices' in await list()), 'nothing activated yet')
    host.activate()
    await ipc.renderer.invoke('extensions:set-enabled', 'a', false)
    const answer = await list()
    assert.deepEqual([answer.choices, answer.activeChoices], [{ enabled: [], disabled: ['a'] }, { enabled: [], disabled: [] }])
    assert.ok(!('daemonFailed' in answer), 'no tetherd, or an older one')
    daemonFailed = [{ id: 'pause', error: 'boom' }]
    assert.deepEqual((await list()).daemonFailed, daemonFailed)
  })

  test('only an extension that is on registers its settings', () => {
    const settings = (id: string): ExtensionEntry<TetherMain> => ({ manifest: manifest(id, { contributes: { settings: { k: { type: 'boolean', default: true, title: 'K' } } } }), activate: () => { } })
    const list = [settings('core'), settings('def'), settings('exp')]
    const registered = (initial: unknown) => {
      const { host } = setup(list, initial, undefined, { builtin: ['core'], default: ['def'], companions: {} })
      host.activate()
      return list.map(e => e.manifest.id).filter(id => host.configuration.schemaOf(id, 'k'))
    }
    assert.deepEqual(registered({}), ['core', 'def'])
    assert.deepEqual(registered({ enabled: ['exp'], disabled: ['core', 'def'] }), ['core', 'exp'])
  })

  test('the switch turns one from outside off, never on', async () => {
    const catalog = [manifest('ours')]
    const t = setup([], { disabled: ['ours', 'far'] }, catalog, { builtin: [], default: [], companions: {} })
    catalog.push(manifest('far'))
    const set = async (id: string, on: boolean) => { await t.ipc.renderer.invoke('extensions:set-enabled', id, on); const { enabled, disabled } = t.stored(); return { enabled, disabled } }
    assert.deepEqual(await set('far', true), { enabled: [], disabled: ['ours', 'far'] })
    assert.equal(t.writes(), 0)
    assert.deepEqual(await set('ours', true), { enabled: ['ours'], disabled: ['far'] })
    t.host.setEnabled('far', true) // as main does with the answer to the question
    assert.deepEqual(await set('far', false), { enabled: ['ours'], disabled: ['far'] })
  })

  test('the switch writes nothing and says it asks when one from outside would run again; with none, one use turns it on', async () => {
    const catalog = [manifest('ours'), manifest('under'), manifest('mine', { requires: ['ours'] })]
    const start = (enabled: string[]) => {
      const t = setup([], { enabled, disabled: ['ours', 'under'] }, [...catalog], { builtin: [], default: [], companions: {} }, undefined, [...catalog, manifest('far', { requires: ['ours'] })])
      return { t, set: (id: string, on: boolean) => t.ipc.renderer.invoke('extensions:set-enabled', id, on) }
    }
    const waits = start(['far'])
    assert.deepEqual(await waits.set('ours', true), { enabled: ['far'], disabled: ['ours', 'under'], asks: true })
    assert.equal(waits.t.writes(), 0)
    assert.deepEqual(await waits.set('under', true), { enabled: ['far', 'under'], disabled: ['ours'] }, 'it wakes nobody')
    assert.deepEqual(await waits.set('under', false), { enabled: ['far'], disabled: ['ours', 'under'] })
    const none = start(['mine'])
    assert.deepEqual(await none.set('ours', true), { enabled: ['mine', 'ours'], disabled: ['under'] }, 'one of the product that runs again is not asked about')
    assert.equal(none.t.writes(), 1)
  })

  test('the switch: the whole catalog and the product\'s list decide what it writes, and only a change is written', async () => {
    const set = async (initial: unknown, id: unknown, on: unknown) => {
      const t = setup([], initial, manifests, PRODUCT_EXTENSIONS)
      const answer = await t.ipc.renderer.invoke('extensions:set-enabled', id, on)
      const { enabled, disabled, values } = t.stored()
      assert.deepEqual(answer, { enabled, disabled }, 'it answers the choices in force')
      assert.deepEqual(values, readExtensionsSettings(initial).values, 'the values are untouched')
      return { enabled, disabled, writes: t.writes() }
    }
    for (const id of ['browser', 'frame-pads', 'processes', 'claude']) {
      assert.deepEqual(await set({ browser: { x: 1 } }, id, false), { enabled: [], disabled: [id], writes: 1 }, id)
      assert.deepEqual(await set({ disabled: [id] }, id, true), { enabled: [id], disabled: [], writes: 1 }, id)
    }
    assert.deepEqual(await set({ disabled: ['channels', 'sync'] }, 'efforts', true), { enabled: ['efforts', 'channels'], disabled: ['sync'], writes: 1 })
    assert.deepEqual(await set({ enabled: ['efforts', 'channels'] }, 'efforts', true), { enabled: ['efforts', 'channels'], disabled: [], writes: 0 })
    assert.deepEqual(await set({ disabled: ['browser'] }, 'browser', false), { enabled: [], disabled: ['browser'], writes: 0 })
    for (const id of ['note', 'conductor-claude', 'nope', 7]) for (const on of [true, false]) {
      assert.deepEqual(await set({ disabled: ['note', 'conductor-claude'] }, id, on), { enabled: [], disabled: ['note', 'conductor-claude'], writes: 0 }, `${id} ${on}`)
    }
    assert.deepEqual(await set({}, 'browser', 'yes'), { enabled: [], disabled: [], writes: 0 })
  })

  test('the shared activation leaves disabled ones out without failing them', () => {
    const states = resolveExtensions([manifest('a')], { enabled: [], disabled: ['a'] }, { builtin: [], default: ['a'], companions: {} })
    const r = activateExtensions([{ manifest: manifest('a'), activate: () => { } }], () => ({}), new DisposableStore(), states)
    assert.deepEqual(r, { active: [], disabled: ['a'], failed: [] })
  })
})
