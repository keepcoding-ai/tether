// An extension installed from outside lives through an update of the tether: its files stay as they are, and under a tether
// whose extension API it was not made for it waits, blocked, with its choice, its settings and its panes kept, until one that
// fits is back. Over a real home: main's side in this process (app/main/main.ts startExtensions, in its order), the window's as
// app/renderer/main.ts does it, and tetherd in a process of its own. Every test says which API its tether has.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import type { TetherMain } from '../../app/main/ext-api.ts'
import { MainExtensionHost, type MainExtensionsList, type MainHostDeps } from '../../app/main/ext-host.ts'
import { ExtensionInstall } from '../../app/main/extension-install.ts'
import { ExternalBoot, type ExternalBootDeps } from '../../app/main/external-boot.ts'
import { CORE_PANE_LAYOUTS } from '../../app/renderer/core-pane-layouts.ts'
import { extensionRows, stateText, type ExtensionRow } from '../../app/renderer/extensions-list.ts'
import { allPanelIds, planRestore, type Layout, type LayoutV2 } from '../../app/renderer/layout.ts'
import { PaneRegistry, standInTypes, type PaneLayout, type StandInWhy } from '../../app/renderer/pane-registry.ts'
import { activateExtensions } from '../../app/shared/ext-activation.ts'
import { EXTENSION_API, wholeManifest } from '../../app/shared/ext-manifest.ts'
import type { ProductExtensions } from '../../app/shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import type { InspectResult, OutsideList } from '../../app/shared/extension-install.ts'
import { externalEntries, ownFaults, type WindowExtension } from '../../app/shared/external-ext.ts'
import { FAULTS_FILE, type ReportedFailure } from '../../app/shared/external-faults.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, type InstalledRegistry } from '../../app/shared/installed-extensions.ts'
import { readExtensionsSettings, writeExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import { DisposableStore, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { manifest as keybindingsManifest } from '../../extensions/keybindings-screen/manifest.ts'
import { manifest as noteManifest } from '../../extensions/note/manifest.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import { importInstalled, readInstalledExtensions, type InstalledExtension } from '../../src/core/installed-extensions.ts'
import { defaultTetherHome } from '../../src/core/paths.ts'
import { Executor } from '../../src/exec/executor.ts'

const ROOT = resolve(import.meta.dirname, '..', '..')
const base = mkdtempSync(join(tmpdir(), 'tether-ext-update-'))
const exec = new Executor({ mode: 'inline' })
after(async () => { await exec.close(); rmSync(base, { recursive: true, force: true }) })
let dirs = 0
const newDir = (): string => { const d = join(base, `d${dirs++}`); mkdirSync(d); return d }
const newHome = (): string => { const h = newDir(); mkdirSync(join(h, EXTENSIONS_DIR)); return h }
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

/** Runs with the extension API of another tether: `as const` fixes the type alone, not the object every reader asks. */
async function under<T>([major, minor]: readonly [major: number, minor: number], run: () => Promise<T>): Promise<T> {
  const api = EXTENSION_API as { major: number; minor: number }
  const own = { ...api }
  Object.assign(api, { major, minor })
  try { return await run() } finally { Object.assign(api, own) }
}

// ---------- the extensions ----------

/** The product's only extension here: on by default, with a setting. */
const HOUSE: ExtensionManifest = { id: 'house', version: '1', displayName: 'Casa', hosts: ['main'], contributes: { settings: { wrap: { type: 'boolean', default: true, title: 'Quebra' } } } }
const PRODUCT: ProductExtensions = { builtin: [], default: ['house'], companions: {} }
const PANE = { id: 'gauge-pane', idPrefix: 'gauge:', component: 'gauge', tabComponent: 'gauge-tab', remote: 'pc-only' }

/** What the code of the extensions of a home did, in order. */
const ranPath = (home: string): string => join(home, 'ran.txt')
const ran = (home: string): string[] => (existsSync(ranPath(home)) ? readFileSync(ranPath(home), 'utf8').trim().split('\n') : [])

/** The folder of an extension made for the API `engine`, with the three hosts and a setting; `gauge` has a pane too. */
function source(home: string, version: string, engine = '^1.0', id = 'gauge'): string {
  const dir = newDir()
  const says = (what: string): string => `appendFileSync(${JSON.stringify(ranPath(home))}, ${what} + '\\n')`
  const own = id === 'gauge'
  const head = 'import { appendFileSync } from \'node:fs\'\n'
  const files: Record<string, string> = {
    'manifest.json': JSON.stringify({
      id, version, displayName: own ? 'Medidor' : 'Quieta', hosts: ['renderer', 'main', 'daemon'], engines: { tether: engine }, access: ['nada'],
      contributes: { settings: { size: { type: 'number', default: 1, title: 'Tamanho' } }, ...(own ? { paneTypes: [PANE] } : {}) },
    }),
    'main.js': `${head}export const activate = api => { ${says(`'main ${id} ${version} size ' + api.settings.get('size')`)} }\n`,
    'daemon.js': `${head}${says(`'tetherd imported ${id}'`)}\nexport const activate = () => { ${says(`'tetherd ${id} ${version}'`)} }\n`,
    'renderer.js': own
      ? `const { component, tabComponent } = ${JSON.stringify(PANE)}\nexport const activate = ui => [ui.panes.register({ ...${JSON.stringify(PANE)}, hasSlot: false, optionsOf: p => ({ id: p.id, component, tabComponent, title: p.title, params: p.params }) })]\n`
      : 'export const activate = () => {}\n',
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}

// ---------- a start of the whole tether ----------

const marksOf = (home: string): string[] => readdirSync(join(home, EXTENSIONS_DIR)).filter(f => /^boot-\w+\.json$/.test(f)).sort()

interface Tetherd { builds: Record<string, string>; activated: string[]; failed: ReportedFailure[]; marks: string[] }
const TETHERD = `
import { readdirSync } from 'node:fs'
const { api, home, choices, more } = JSON.parse(process.argv[1])
const from = file => import(new URL(file, ${JSON.stringify(`${pathToFileURL(ROOT).href}/`)}).href)
Object.assign((await from('app/shared/ext-manifest.ts')).EXTENSION_API, api)
const { Executor } = await from('src/exec/executor.ts')
const { startExternals } = await from('src/daemon/external-boot.ts')
const { DaemonExtensionHost } = await from('src/daemon/ext-host.ts')
const { AgentRegistry } = await from('src/agents/registry.ts')
const { addToCatalog, extensionCatalog } = await from('app/shared/ext-catalog.ts')
addToCatalog(more)
const exec = new Executor({ mode: 'inline' })
const r = await startExternals({ home, exec, log: () => {}, choices, fromSource: true, env: {}, answered: async () => false })
const marks = readdirSync(home + '/${EXTENSIONS_DIR}').filter(f => f.startsWith('boot-'))
const host = new DaemonExtensionHost({ home, log: () => {}, agents: new AgentRegistry(), ...r.choices, extensions: r.entries, external: r.ids, catalog: extensionCatalog(), fromSource: true })
host.activate()
r.activated(host)
await r.clear()
await exec.close()
console.log(JSON.stringify({ builds: r.builds, activated: host.activated, failed: host.failed, marks }))
`

/** tetherd's start over `home`, in a process of its own (the catalog is the process'), with the API of now. `more`: what this tether's catalog has besides. */
async function tetherd(home: string, choices: ExtensionChoices, more: readonly ExtensionManifest[]): Promise<Tetherd> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:TETHER|NODE)_/i.test(k)))
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', TETHERD, JSON.stringify({ api: EXTENSION_API, home, choices, more })], { env, windowsHide: true })
  return JSON.parse(stdout) as Tetherd
}

interface WindowApi { panes: { register(type: PaneLayout): IDisposable } }
const PRODUCT_PANES: readonly PaneLayout[] = [...CORE_PANE_LAYOUTS, ...[noteManifest, keybindingsManifest].flatMap(m => m.contributes?.paneTypes ?? []).map(t => ({ ...t, hasSlot: false }))]
const settingsPath = (home: string): string => join(home, 'settings.json')
const settingsText = (home: string): string => readFileSync(settingsPath(home), 'utf8')
/** What settings.json has on disk of the extensions. */
const saved = (home: string) => readExtensionsSettings((JSON.parse(settingsText(home)) as Record<string, unknown>).extensions)

/** The app and its window started over `home`, and tetherd too unless told not to (it takes most of the time), until nothing of the start is under way. `more`: the product's extensions besides `house`. */
async function open(home: string, withTetherd = true, more: readonly ExtensionManifest[] = []) {
  const ours = [HOUSE, ...more]
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const listeners = new Map<string, (e: { returnValue?: unknown }, ...a: unknown[]) => void>()
  const ipc = {
    handle: (ch: string, fn: unknown) => { handlers.set(ch, fn as never) }, removeHandler: (ch: string) => { handlers.delete(ch) },
    on: (ch: string, fn: unknown) => { listeners.set(ch, fn as never) }, removeListener: (ch: string) => { listeners.delete(ch) },
  } as unknown as MainHostDeps['ipc'] & ExternalBootDeps['ipc']
  const invoke = async <T>(ch: string, ...a: unknown[]): Promise<T> => structuredClone(await handlers.get(ch)!({}, ...a)) as T
  const send = (ch: string, ...a: unknown[]): unknown => { const e: { returnValue?: unknown } = {}; listeners.get(ch)!(e, ...a); return structuredClone(e.returnValue) }

  const readFile = (): Record<string, unknown> => (existsSync(settingsPath(home)) ? JSON.parse(settingsText(home)) as Record<string, unknown> : {})
  const writeFile = (file: Record<string, unknown>): void => { writeFileSync(settingsPath(home), JSON.stringify(file, null, 2)) }
  const catalog: ExtensionManifest[] = [...ours]
  const log = (): void => {}
  const trashed: string[] = []
  /** The host files of theirs that were asked for in main and in the window. */
  const loads: string[] = []
  const marks = new Set<string>()
  const marked = (): void => { for (const m of marksOf(home)) marks.add(m) }

  const boot: ExternalBoot = new ExternalBoot({
    home, exec, ipc, log, isOn: id => host.isOnNext(id), turnOff: id => { host.setEnabled(id, false) }, discard: (id, error) => { host.discard(id, error) },
    settled: async () => {}, reloadWindow: () => assert.fail('the window was loaded again'), aliveMs: 1,
  })
  const host: MainExtensionHost = new MainExtensionHost(ours.map(manifest => ({ manifest, activate: () => {} })), {
    catalog, get nextCatalog() { return install.nextCatalog(catalog) }, product: PRODUCT, home, userDir: home, dist: home, ipc, log, external: boot,
    broadcast: () => {}, window: () => undefined, readFile, writeFile,
    readSettings: () => readExtensionsSettings(readFile().extensions), writeSettings: s => { writeFile({ ...readFile(), extensions: writeExtensionsSettings(s) }) },
  })
  const choices = (): ExtensionChoices => { const { enabled, disabled } = readExtensionsSettings(readFile().extensions); return { enabled, disabled } }
  const install: ExtensionInstall = new ExtensionInstall({
    home, exec, ipc, log, taken: ours.map(m => m.id), guard: { hold: async () => ({ live: () => true, release: () => {} }) },
    trash: async path => { trashed.push(path) },
    choose: (id, on) => { const c = host.setEnabled(id, on); if (on) boot.turnedOn(c.enabled); return on === (c.enabled.includes(id) && !c.disabled.includes(id)) },
    choices: () => ({ catalog, choices: choices(), product: PRODUCT, faults: boot.report()?.faults.map(f => f.id) ?? [] }),
    replaced: (id, digest) => boot.replaced(id, digest),
  })

  // Electron main (startExtensions).
  const installed = await readInstalledExtensions(home, ours.map(m => m.id))
  const list = installed.extensions
  catalog.push(...list.map(x => x.manifest))
  install.begin(installed)
  if (list.length || installed.failed.length) await boot.begin(installed)
  if (list.length) boot.guardProcess(new EventEmitter())
  const main = externalEntries<TetherMain, InstalledExtension>(list, 'main', id => host.isOn(id), (x, file) => { loads.push(`main ${x.manifest.id}`); return importInstalled(x, file) }, {
    step: async (phase, ids) => { await boot.step(phase, ids); marked() },
  })
  if (main.loaded) await main.loaded
  const { failed: mainFailed } = host.activate(list, main.entries, installed.removed, installed.apart)
  if (list.length) boot.activated(mainFailed)

  // The window (prepareRendererExtensions, activateRendererExtensions and registerPlaceholders).
  const sources = send('extensions:external-sync') as WindowExtension[]
  const theirs = sources.filter(x => !x.removed && !x.apart)
    .map(source => ({ manifest: wholeManifest(source.manifest), source, ...(source.blocked !== undefined ? { blocked: source.blocked } : {}) }))
  const states = resolveExtensions([...ours, ...theirs.map(x => x.manifest)], choices(), PRODUCT)
  const runsHere = (id: string): boolean => states.get(id)?.state === 'on'
  const ui = externalEntries<WindowApi, typeof theirs[number]>(theirs, 'renderer', runsHere, (x, file) => {
    loads.push(`window ${x.manifest.id}`)
    return import(pathToFileURL(join(home, EXTENSIONS_DIR, x.manifest.id, x.source.digest, file)).href)
  }, { step: async (phase, ids) => { await invoke('extensions:external-step', phase, ids); marked() } })
  if (ui.loaded) await ui.loaded
  const types = new PaneRegistry<PaneLayout>()
  for (const t of PRODUCT_PANES) types.register(t)
  const inWindow = activateExtensions(ui.entries, (): WindowApi => ({ panes: { register: t => types.register(t) } }), new DisposableStore(), states)
  /** The pane types a stand-in answers for. */
  const standIns: string[] = []
  const standIn = (manifest: ExtensionManifest, why: StandInWhy): void => {
    for (const t of standInTypes(types, manifest.contributes?.paneTypes ?? [], why)) { types.register({ ...t, hasSlot: false }); standIns.push(t.id) }
  }
  for (const { manifest } of ui.entries) {
    const failed = inWindow.failed.some(f => f.id === manifest.id)
    if (failed || inWindow.disabled.includes(manifest.id)) standIn(manifest, failed ? 'failed' : 'off')
  }
  for (const x of sources) if (x.removed || x.apart) standIn(wholeManifest(x.manifest), x.apart ? 'apart' : 'removed')
  if (ui.loaded) send('extensions:external-ready', ownFaults(theirs, runsHere, inWindow.failed))

  // tetherd, and the app told by its hello.
  const daemon: Tetherd | undefined = withTetherd ? await tetherd(home, choices(), more) : undefined
  if (daemon) {
    for (const m of daemon.marks) marks.add(m)
    boot.daemonTold(daemon.failed)
    install.tetherdUses(daemon.builds)
  }
  await install.settled()
  for (let i = 0; i < 200 && marksOf(home).length; i++) await sleep(10)
  await exec.drain()

  return {
    installed, sources, states, types, standIns, daemon, loads, trashed, invoke, send,
    /** The marks that were on disk at some point of this start. */
    marks: [...marks].sort(),
    put: async (folder: string): Promise<void> => {
      const r = await invoke<InspectResult>('extensions:outside-inspect', { folder })
      if (r.kind !== 'card') throw new Error(JSON.stringify(r))
      assert.deepEqual(await invoke('extensions:outside-confirm', r.token), { ok: true })
    },
    /** Its row in "Extensões", from what main answers the screen; `key` tells two of one id apart. */
    row: async (id: string, key = id): Promise<ExtensionRow | undefined> => {
      const told = await invoke<MainExtensionsList>('extensions:list')
      const at = (c: ExtensionChoices) => resolveExtensions(catalog, c, PRODUCT)
      const failed = [...inWindow.failed, ...told.failed, ...daemon?.failed ?? []]
      return extensionRows(catalog, failed, at(told.choices), states, told.activeChoices && at(told.activeChoices), told.external, await invoke<OutsideList>('extensions:outside-list')).find(r => r.id === id && r.key === key)
    },
  }
}

/** A home where the tether 1.0 left `gauge` 1.0.0 (made for ^1.0, with 0.9.0 kept) on, with its size at 7, and `quiet` off. Neither ran yet. */
async function made(): Promise<string> {
  const home = newHome()
  await under([1, 0], async () => {
    const app = await open(home, false)
    await app.put(source(home, '0.9.0'))
    await app.put(source(home, '1.0.0'))
    await app.put(source(home, '1.0.0', '^1.0', 'quiet'))
    await app.invoke('extensions:set-enabled', 'quiet', false)
    app.send('extsettings:set', 'gauge', 'size', 7)
  })
  return home
}
/** What the code of `gauge` does in a start over such a home. */
const RUNS = ['main gauge 1.0.0 size 7', 'tetherd imported gauge', 'tetherd gauge 1.0.0']

/** Every file under extensions/: its path there and the hash of its content. Nothing is left out. */
function snapshot(home: string): Record<string, string> {
  const dir = join(home, EXTENSIONS_DIR)
  return Object.fromEntries(readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => statSync(join(dir, f)).isFile()).sort()
    .map(f => [f.replaceAll('\\', '/'), createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')]))
}

// ---------- the app's version ----------

describe('a new version of the app', () => {
  test('only the notice of a new version asks the version of the app, so nothing else can act on it over the home', () => {
    /** The files whose code names a package.json, and why it is not the app's. */
    const OTHERS: Readonly<Record<string, string>> = {
      'src/agents/omp.ts': 'writes the one beside the bridge of omp, in the folder of a slot',
      'src/agents/opencode.ts': 'writes the one beside the bridge of opencode, in the folder of a slot',
      'src/core/extension-install.ts': 'writes the one that makes the installed files ESM',
    }
    const files = ['src', 'app/main'].flatMap(dir => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).map(f => join(ROOT, dir, f)))
    assert.ok(files.length > 100, 'the code was found')
    const isComment = (line: string): boolean => ['//', '/*', '*'].some(c => line.trimStart().startsWith(c))
    const code = files.map(f => ({ file: relative(ROOT, f).replaceAll('\\', '/'), text: readFileSync(f, 'utf8').split('\n').filter(l => !isComment(l)).join('\n') }))
    const naming = (word: string): string[] => code.filter(c => c.text.includes(word)).map(c => c.file).sort()
    // The notice compares it with the signed channel's, and writes only its own two files: what the channel said
    // (src/update/state.ts) and the notices already seen (app/main/update-notice.ts).
    assert.deepEqual(naming('getVersion'), ['app/main/main.ts'], 'Electron\'s app.getVersion')
    const asks = code.find(c => c.file === 'app/main/main.ts')!.text
    const given = [...asks.matchAll(/new (\w+)\(\{(?:(?!\n\}\)).)*?\n  current: app\.getVersion\(\),/gs)].map(m => m[1])
    assert.deepEqual(given, ['UpdateChecker', 'UpdateNotifier'], 'who it is given to')
    assert.equal(asks.split('getVersion').length - 1, given.length, 'and nobody else: see what a new use does to the home')
    assert.deepEqual(naming('npm_package_'), [], 'what npm puts in the environment')
    assert.deepEqual(naming('package.json'), Object.keys(OTHERS).sort(), 'the files that name a package.json changed: if one reads the app\'s, see what it does to the home')
  })

  test('its first start changes no file of what is installed: the one on, the version before it and the one off', async () => {
    const home = await made()
    const before = snapshot(home), settings = settingsText(home)
    const { extensions } = JSON.parse(readFileSync(join(home, EXTENSIONS_DIR, INSTALLED_FILE), 'utf8')) as InstalledRegistry
    const gauge = extensions.find(e => e.id === 'gauge')!, quiet = extensions.find(e => e.id === 'quiet')!
    for (const dir of [`gauge/${gauge.digest}`, `gauge/${gauge.previous!.digest}`, `quiet/${quiet.digest}`]) assert.ok(before[`${dir}/main.js`], dir)
    await under([1, 0], async () => {
      const app = await open(home)
      assert.deepEqual(ran(home), RUNS, 'it ran, and the one that is off did not')
      assert.deepEqual(app.daemon!.builds, { gauge: gauge.digest, quiet: quiet.digest }, 'the cleaning had what it waits for')
      // The marks come and go by design: each was there while code of theirs ran, and none is left for the comparison below.
      assert.deepEqual(app.marks, ['boot-daemon.json', 'boot-main.json', 'boot-window.json'])
      assert.deepEqual(marksOf(home), [])
      assert.deepEqual(app.trashed, [])
    })
    assert.deepEqual(snapshot(home), before)
    assert.equal(settingsText(home), settings)
  })

  /**
   * What our customInit does over these variables: its own lines, under NSIS's rules for the few instructions it uses; any
   * other one fails. The text and the exit code it stops with, or null when it lets the installer go on. `asked`: what the
   * question about a tether of the source code answers.
   */
  function runCustomInit(nsh: string, env: NodeJS.ProcessEnv, vars: Readonly<Record<string, string>>, asked = '0'): { text: string; code: number } | null {
    const macros = new Map([...nsh.matchAll(/^!macro (\w+)(?: (\w+))?\r?\n(.*?)^!macroend/gms)].map(m => [m[1]!, { param: m[2], body: m[3]! }]))
    const state = new Map(Object.entries(vars).map(([k, v]) => [k.toLowerCase(), v])) // NSIS names ignore case
    const value = (token: string): string => token.replace(/^"(.*)"$/s, '$1').replace(/\$\\([rn"])|\$(\w+)/g, (_, esc: string | undefined, name: string) => {
      if (esc) return esc === 'r' ? '\r' : esc === 'n' ? '\n' : '"'
      const v = state.get(name.toLowerCase())
      assert.ok(v !== undefined, `$${name} has a value`)
      return v
    })
    const strCpy = (s: string, max: string, from: string): string => { const rest = s.slice(Number(from)); return max === '' ? rest : rest.slice(0, Number(max)) }
    let code = 0, text = ''
    const stack: string[] = []
    const run = (name: string, arg = ''): boolean => { // true: it quit
      const macro = macros.get(name)
      assert.ok(macro, `macro ${name}`)
      const ifs: boolean[] = []
      for (const line of macro.body.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))) {
        const [op, ...args] = (macro.param ? line.replaceAll(`\${${macro.param}}`, arg) : line).replace(/ # .*$/, '').match(/`[^`]*`|"(?:\$\\"|[^"])*"|\S+/g)!
        if (op === '${EndIf}') { ifs.pop(); continue }
        if (op === '${If}') {
          assert.ok(args.length === 3 && ['==', '!='].includes(args[1]!), line)
          ifs.push(ifs.every(Boolean) && (value(args[0]!).toLowerCase() === value(args[2]!).toLowerCase()) === (args[1] === '=='))
          continue
        }
        const on = ifs.every(Boolean), set = (v: string): void => { if (on) state.set(args[0]!.slice(1).toLowerCase(), v) }
        switch (op) {
          case 'ReadEnvStr': set(env[args[1]!] ?? ''); break
          case 'StrCpy': if (on) set(strCpy(value(args[1]!), value(args[2] ?? ''), value(args[3] ?? '0'))); break
          case 'StrLen': if (on) set(String(value(args[1]!).length)); break
          case 'MessageBox':
            assert.deepEqual([args[0], ...args.slice(2)], ['MB_OK|MB_ICONSTOP', '/SD', 'IDOK'])
            if (on) text = value(args[1]!)
            break
          case 'nsExec::Exec': assert.equal(args.length, 1, line); if (on) stack.push(asked); break
          case 'Pop': assert.ok(stack.length, line); set(stack.pop()!); break
          case 'SetErrorLevel': if (on) code = Number(args[0]); break
          case 'Quit': if (on) return true; break
          case '!insertmacro': if (on && run(args[0]!, args[1])) return true; break
          default: assert.fail(`an instruction the installer should not have: ${line}`)
        }
      }
      assert.deepEqual(ifs, [], `${name} closes every If`)
      return false
    }
    return run('customInit') ? { text, code } : null
  }

  /** The command line by which the installer asks whether the tether of this home runs from its source, as Windows gets it. */
  function sourceQuestion(nsh: string): string {
    const line = /^\s*nsExec::Exec `([^`]*)`\r?$/m.exec(nsh)?.[1]
    assert.ok(line, 'the question')
    assert.ok(line.length < 1000, 'it fits a string of NSIS')
    return line.replaceAll('$SYSDIR', win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')).replaceAll('$$', '$')
  }

  test('the installer knows a tether that runs from its source in this home, and no other', { skip: process.platform !== 'win32', timeout: 120_000 }, async () => {
    const question = sourceQuestion(readFileSync(join(ROOT, 'scripts/installer.nsh'), 'utf8'))
    const at = /^"([^"]+)" (.*)$/s.exec(question)!
    const local = mkdtempSync(join(tmpdir(), 'tether-installer-'))
    const home = join(local, 'tether'), other = join(local, 'outra casa')
    for (const dir of [home, other]) mkdirSync(dir)
    /** The exit code; `home` by LOCALAPPDATA unless TETHER_HOME says another. */
    const ask = (over: NodeJS.ProcessEnv = {}): number | null => {
      const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: local, ...over }
      if (over.TETHER_HOME === undefined) delete env.TETHER_HOME
      return spawnSync(at[1]!, [at[2]!], { env, windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' }).status
    }
    const running: ChildProcess[] = []
    /** A process with the command line of a tetherd whose files are under `root`. */
    const tetherd = async (root: string): Promise<string> => {
      const main = join(local, root, 'src', 'daemon', 'main.ts')
      mkdirSync(dirname(main), { recursive: true })
      writeFileSync(main, "process.stdout.write('up'); setInterval(() => {}, 1000)\n")
      const child = spawn(process.execPath, [main], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      running.push(child)
      await once(child.stdout!, 'data')
      return String(child.pid)
    }
    const says = (pid: string, where = home): void => { writeFileSync(join(where, 'tetherd.pid'), pid) }
    try {
      assert.equal(ask(), 0, 'no tetherd was ever here')
      const source = await tetherd('meu codigo'), packed = await tetherd(join('Programs', 'tether', 'resources', 'app.asar.unpacked'))
      says(source)
      assert.equal(ask(), 3, 'of the source')
      says(`${source}\n`)
      assert.equal(ask({ TETHER_HOME: ' ' }), 3, 'an empty TETHER_HOME is none')
      assert.equal(ask({ TETHER_HOME: other }), 0, 'of another home')
      says(source, other); says(packed)
      assert.equal(ask(), 0, 'of a package: an update goes on')
      assert.equal(ask({ TETHER_HOME: other }), 3, 'the home of TETHER_HOME')
      says(String(process.pid))
      assert.equal(ask(), 0, 'the number is of another program now')
      says('nada')
      assert.equal(ask(), 0, 'no number')
      const first = running[0]!, gone = once(first, 'exit')
      first.kill(); await gone
      says(source)
      assert.equal(ask(), 0, 'it is closed')
    } finally {
      for (const child of running) child.kill()
      rmSync(local, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  })

  test('the installer has nothing of ours that deletes, its folder is apart from the home, and it stops before an update deletes one', () => {
    const yml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8').split(/\r?\n/)
    const start = yml.findIndex(l => /^nsis:\s*$/.test(l))
    assert.ok(start >= 0, 'electron-builder.yml has a block nsis')
    const rest = yml.slice(start + 1), end = rest.findIndex(l => /^[^\s#]/.test(l)) // the next top-level key
    const nsis = new Map((end < 0 ? rest : rest.slice(0, end)).flatMap(l => { const m = /^\s+(\w+):\s*(.*?)\s*(?:#.*)?$/.exec(l); return m ? [[m[1]!, m[2]!] as const] : [] }))
    assert.equal(nsis.get('perMachine'), 'false', 'the block was read, and the install is of one user')
    assert.ok([undefined, 'false'].includes(nsis.get('deleteAppDataOnUninstall')))
    assert.equal(nsis.get('allowToChangeInstallationDirectory'), 'false', 'nobody picks the home as the folder') // secret-guard:allow (the name of an option)
    assert.equal(nsis.get('include'), 'scripts/installer.nsh')
    assert.equal(nsis.get('script'), undefined)
    // electron-builder also takes these by their name alone, from its folder of resources (`build` unless said otherwise).
    assert.ok(!yml.some(l => /^\s+buildResources:/.test(l)), 'the folder of resources is the default one')
    for (const file of ['installer.nsh', 'installer.nsi']) assert.ok(!existsSync(join(ROOT, 'build', file)), file)

    const nsh = readFileSync(join(ROOT, 'scripts/installer.nsh'), 'utf8')
    assert.equal(nsh.replace(/^!macro .*?^!macroend/gms, '').replace(/^#.*$/gm, '').trim(), '', 'nothing outside its macros')
    const code = nsh.replace(/^\s*#.*$/gm, '')
    assert.equal(code.match(/\w+::\w+/g)?.join(), 'nsExec::Exec', 'one command of its own')
    assert.doesNotMatch(sourceQuestion(nsh), /\b(?:Stop|Remove|Set|New|Move|Copy|Rename|Clear|Add|Out|Start|Invoke)-|taskkill|[^-\w]>/i, 'which only looks')
    assert.doesNotMatch(code.replace(/^\s*nsExec::Exec .*$/m, ''), /^\s*(?:Delete|RMDir|Rename|File|CopyFiles|CreateDirectory|SetOutPath|WriteUninstaller|Write(?:Reg|INI)\w*|Delete(?:Reg|INI)\w*|FileOpen|FileWrite\w*|Exec\w*|\w+::\w+|!(?!macro\b|macroend\b|insertmacro\b)\w+)\b/im)

    // electron-builder's own order: ours runs with both folders read from the registry, and before the old uninstaller.
    const templates = join(ROOT, 'node_modules/app-builder-lib/templates/nsis')
    const sources = new Map(readdirSync(templates, { recursive: true, encoding: 'utf8' }).filter(f => /\.ns[hi]$/.test(f)).map(f => [f.replaceAll('\\', '/'), readFileSync(join(templates, f), 'utf8').replace(/^\s*[#;].*$/gm, '')]))
    const having = (re: RegExp): string[] => [...sources].filter(([, s]) => re.test(s)).map(([f]) => f).sort()
    const main = sources.get('installer.nsi')!
    const order = ['Function .onInit', '!insertmacro initMultiUser', '!insertmacro customInit', 'FunctionEnd', 'Section "install"', '!include "installSection.nsh"', 'SectionEnd']
    let at = -1
    for (const line of order) { const next = main.indexOf(line, at + 1); assert.ok(next > at, `installer.nsi: ${line}, after the one before it`); at = next }
    assert.equal(main.split('!insertmacro customInit').length, 2)
    assert.ok(!main.slice(main.indexOf(order[0]!), main.indexOf(order[2]!)).includes('FunctionEnd'), 'both are in .onInit')
    assert.deepEqual(having(/!insertmacro\s+uninstallOldVersion\b/i), ['installSection.nsh'])
    assert.deepEqual(having(/\bCall\s+uninstallOldVersion\b/i), ['include/installUtil.nsh'])
    assert.deepEqual(having(/!include\s+"?installSection\.nsh/i), ['installer.nsi'])
    const init = /^!macro initMultiUser$.*?^!macroend$/ms.exec(sources.get('assistedInstaller.nsh')!.replaceAll('\r\n', '\n'))?.[0] ?? ''
    for (const [name, root] of [['perMachine', 'HKLM'], ['perUser', 'HKCU']]) assert.ok(init.includes(`ReadRegStr $${name}InstallationFolder ${root} "\${INSTALL_REGISTRY_KEY}" InstallLocation`), name)
    assert.ok(sources.get('include/installUtil.nsh')!.includes('readReg $installationDir "$rootKey" "${INSTALL_REGISTRY_KEY}" InstallLocation'), 'what it deletes is what was read there')

    const template = sources.get('multiUser.nsh')!
    for (const line of ['StrCpy $0 "$LocalAppData\\Programs"', 'StrCpy $INSTDIR "$0\\${APP_FILENAME}"']) assert.ok(template.includes(line), line)
    assert.ok(yml.includes('productName: tether'), 'the name of the folder')
    const local = 'C:\\Users\\ana\\AppData\\Local'
    const folder = `${local}\\Programs\\tether`
    const holds = (a: string, b: string): boolean => { const r = win32.relative(a, b); return r !== '..' && !r.startsWith('..\\') && !win32.isAbsolute(r) }
    assert.deepEqual([holds(local, folder), holds(local, local), holds(folder, local)], [true, true, false])
    for (const env of [{ LOCALAPPDATA: local }, {}]) {
      const home = defaultTetherHome(env, { platform: 'win32', homedir: 'C:\\Users\\ana' })
      assert.equal(home, `${local}\\tether`)
      assert.deepEqual([holds(folder, home), holds(home, folder)], [false, false])

      const stops = (over: Readonly<Record<string, string>>) => runCustomInit(nsh, env, { PROFILE: 'C:\\Users\\ana', perUserInstallationFolder: '', perMachineInstallationFolder: '', INSTDIR: folder, ...over })
      assert.equal(stops({}), null, 'a first install')
      const vars = { PROFILE: 'C:\\Users\\ana', perUserInstallationFolder: '', perMachineInstallationFolder: '', INSTDIR: folder }
      const source = runCustomInit(nsh, env, vars, '3')
      assert.equal(source?.code, 3, 'a tether of the source code runs')
      assert.match(source!.text, /código-fonte[\s\S]*Nada foi alterado\.[\s\S]*Sair e encerrar tudo/)
      for (const answer of ['0', '1', 'error', 'timeout']) assert.equal(runCustomInit(nsh, env, vars, answer), null, `the question answered ${answer}`)
      for (const name of ['perUserInstallationFolder', 'perMachineInstallationFolder', 'INSTDIR']) {
        for (const bad of [home, `${home}\\`, home.toUpperCase(), local, `${local}\\`, 'C:\\Users\\ana', 'C:\\', 'C:']) {
          const stop = stops({ [name]: bad })
          assert.ok(stop, `${name} = ${bad}`)
          assert.equal(stop.code, 2)
          assert.ok(stop.text.includes(`:\r\n${bad}\r\n`) && stop.text.includes(`copie a pasta ${home} para`), stop.text)
        }
        for (const good of ['', folder, `${home}\\app`, `${home}-x`, `${local}\\teth`, 'C:\\Users\\an', 'C:\\Program Files\\tether', 'D:\\']) assert.equal(stops({ [name]: good }), null, `${name} = ${good}`)
      }
    }
  })
})

// ---------- the API's version ----------

/** A pane of `gauge` as layout.json has it. */
const PANEL = { id: 'gauge:7', contentComponent: 'gauge', tabComponent: 'gauge-tab', title: 'Medidor da sala', params: { zoom: 3, of: { file: 'C:\\a.csv' } } }
interface Frames { views: Record<string, { grid: { root: { data: { data: { views: string[] } }[] } }; panels: Record<string, typeof PANEL> }> }
const viewsOf = (layout: Pick<Layout, 'desks'>) => layout.desks.flatMap(d => Object.values((d.frames as unknown as Frames).views))
const panelOf = (layout: Pick<Layout, 'desks'>): unknown => viewsOf(layout).find(v => v.panels[PANEL.id])?.panels[PANEL.id]
/** The fixture of the app's layout, with that pane between its first two terminals. */
function layoutWithPane(): LayoutV2 {
  const layout = JSON.parse(readFileSync(new URL('./fixtures/layout-v2-panes.json', import.meta.url), 'utf8')) as LayoutV2
  const view = viewsOf(layout)[0]!
  view.grid.root.data[0]!.data.views.splice(1, 0, PANEL.id)
  view.panels[PANEL.id] = PANEL
  return layout
}
const SLOTS: readonly string[] = ['a1b2c3d4', 'e5f6a7b8']
/** layout.json after a window with these types opened it and wrote it back, with every pane of its desks made again from what was saved. */
function rewritten(types: PaneRegistry<PaneLayout>, file: unknown): Layout {
  const { layout, orphaned } = planRestore(file, new Set(SLOTS), id => types.isSlotless(id))
  assert.deepEqual(orphaned, [], 'no pane is left out')
  const out = structuredClone(layout!)
  for (const view of viewsOf(out)) {
    for (const [id, p] of Object.entries(view.panels)) {
      const o = types.optionsOf(p)
      view.panels[id] = { ...p, id: o.id, contentComponent: o.component, tabComponent: o.tabComponent!, title: o.title!, params: o.params as typeof PANEL.params }
    }
  }
  return JSON.parse(JSON.stringify(out)) as Layout
}

describe('a tether with another version of the extension API', () => {
  const STRAY = 'gauge/0123456789abcdef'
  /** One start of the tether 2.0 over such a home, for the tests that only look at it. The home has a build that is nobody's too. */
  const start20 = async () => {
    const home = await made()
    mkdirSync(join(home, EXTENSIONS_DIR, STRAY))
    writeFileSync(join(home, EXTENSIONS_DIR, STRAY, 'main.js'), 'x')
    const before = { files: snapshot(home), settings: settingsText(home) }
    return under([2, 0], async () => {
      const app = await open(home)
      return { home, before, app, gauge: (await app.row('gauge'))!, quiet: (await app.row('quiet'))! }
    })
  }
  let started: ReturnType<typeof start20> | undefined
  const waiting = (): ReturnType<typeof start20> => started ??= start20()

  test('it comes blocked: none of its code is imported, and nothing turns it off', async () => {
    const { home, before, app } = await waiting()
    const gauge = app.installed.extensions.find(x => x.manifest.id === 'gauge')!
    assert.match(gauge.blocked!, /versão 1\.0 .*tem a 2\.0/)
    assert.deepEqual(app.installed.failed, [])
    assert.equal(app.states.get('gauge')!.state, 'on', 'the choice, whatever runs')
    assert.deepEqual([app.loads, ran(home), app.marks, app.daemon!.activated], [[], [], [], []])
    const told = app.daemon!.failed.find(f => f.id === 'gauge')!
    assert.match(told.error, /tem a 2\.0/)
    assert.equal(told.digest, undefined, 'tetherd tells it, and not as a fault')
    assert.equal(settingsText(home), before.settings)
    assert.ok(saved(home).enabled.includes('gauge'))
    assert.ok(!existsSync(join(home, EXTENSIONS_DIR, FAULTS_FILE)))
  })

  test('its row says it did not load, and names both versions; the one that is off is just off', async () => {
    const { gauge, quiet } = await waiting()
    assert.deepEqual([gauge.state, gauge.wanted, gauge.pending, stateText(gauge)], ['unloaded', true, undefined, 'Não carregou'])
    assert.match(gauge.reason!, /feita para a versão 1\.0 das extensões, e este Tether tem a 2\.0/)
    assert.deepEqual([quiet.state, quiet.wanted], ['disabled', false])
  })

  test('the cleaning of a start takes what is nobody\'s, and no file of it', async () => {
    const { home, before, app } = await waiting()
    assert.deepEqual(app.trashed, [join(home, EXTENSIONS_DIR, STRAY)])
    assert.deepEqual(snapshot(home), before.files, 'the trash of this test only takes note')
  })

  test('a saved pane of it keeps its place, as it was, and is no terminal', async () => {
    const { types, standIns } = (await waiting()).app
    const file = layoutWithPane()
    assert.deepEqual(standIns, ['gauge-pane'])
    assert.deepEqual([types.bySaved(PANEL)?.id, types.byComponent(PANEL.contentComponent)?.id, types.isSlotless(PANEL.id)], ['gauge-pane', 'gauge-pane', true])
    const written = rewritten(types, file)
    assert.deepEqual(written.desks, file.desks, 'the desks as they were, with the pane in its place')
    assert.deepEqual(panelOf(written), PANEL)
    // What becomes of it with nobody to answer for it.
    const without = new PaneRegistry<PaneLayout>()
    for (const t of PRODUCT_PANES) without.register(t)
    assert.equal(without.bySaved(PANEL)?.id, 'terminal')
    assert.deepEqual(planRestore(file, new Set(SLOTS), id => without.isSlotless(id)).orphaned, [PANEL.id])
  })

  test('what is written meanwhile, a switch and settings of others, keeps its choice and its value', async () => {
    const home = await made()
    await under([2, 0], async () => {
      const app = await open(home, false)
      await app.invoke('extensions:set-enabled', 'house', false)
      app.send('extsettings:set', 'house', 'wrap', false)
      app.send('extsettings:set', 'quiet', 'size', 3)
    })
    const now = saved(home)
    assert.deepEqual(now.values, { gauge: { size: 7 }, house: { wrap: false }, quiet: { size: 3 } })
    assert.deepEqual([now.enabled.includes('gauge'), now.disabled.includes('gauge'), now.disabled.includes('house')], [true, false, true])
  })

  test('back to a tether it was made for, it runs again by itself, with its setting and its pane', async () => {
    const home = await made()
    const before = snapshot(home), settings = settingsText(home)
    const written = await under([2, 0], async () => rewritten((await open(home, false)).types, layoutWithPane()))
    assert.deepEqual(ran(home), [])
    await under([1, 0], async () => {
      const app = await open(home)
      assert.ok(app.installed.extensions.every(x => x.blocked === undefined))
      assert.equal(app.states.get('gauge')!.state, 'on')
      assert.deepEqual(app.loads, ['main gauge', 'window gauge'])
      assert.deepEqual(ran(home), RUNS)
      const row = (await app.row('gauge'))!
      assert.deepEqual([row.state, row.wanted, row.pending, row.reason], ['enabled', true, undefined, undefined])
      assert.deepEqual(app.standIns, [], 'the pane is its own again')
      assert.equal(app.types.bySaved(PANEL)?.id, 'gauge-pane')
      const again = rewritten(app.types, written)
      assert.deepEqual(allPanelIds(again), allPanelIds(written))
      assert.deepEqual(panelOf(again), PANEL)
    })
    assert.deepEqual(snapshot(home), before)
    assert.equal(settingsText(home), settings)
  })

  test('a newer minor runs it; one made for a newer minor waits under an older tether', async () => {
    const home = await made()
    await under([1, 3], () => open(home, false))
    assert.deepEqual(ran(home), RUNS.slice(0, 1), '^1.0 under 1.3')

    const other = newHome()
    await under([1, 1], async () => { await (await open(other, false)).put(source(other, '1.0.0', '^1.1')) })
    const older = await under([1, 0], () => open(other, false))
    assert.match(older.installed.extensions[0]!.blocked!, /versão 1\.1 .*tem a 1\.0/)
    assert.deepEqual([older.loads, ran(other)], [[], []])
    const back = await under([1, 1], () => open(other))
    assert.deepEqual([back.installed.extensions[0]!.blocked, back.daemon!.activated], [undefined, ['gauge']])
    assert.deepEqual(ran(other), ['main gauge 1.0.0 size 1', 'tetherd imported gauge', 'tetherd gauge 1.0.0'])
  })
})

// ---------- the product's names ----------

describe('a tether that brings an extension with the id of one from outside', () => {
  /** The product's, with no pane of its own. */
  const OURS: ExtensionManifest = { id: 'gauge', version: '1', displayName: 'Medidor do Tether', hosts: ['main'] }

  test('hers stays out and runs nothing, its saved pane keeps its place, and the row says the cause; without the clash it runs again', async () => {
    const home = await made()
    const before = snapshot(home), file = layoutWithPane()
    const written = await under([1, 0], async () => {
      const app = await open(home, true, [OURS])
      assert.deepEqual(app.installed.extensions.map(x => x.manifest.id), ['quiet'])
      assert.deepEqual([app.loads, ran(home), app.marks, app.daemon!.activated, Object.keys(app.daemon!.builds)], [[], [], [], [], ['quiet']])
      assert.deepEqual(app.sources.filter(x => x.apart).map(x => [wholeManifest(x.manifest).displayName, x.removed]), [['Medidor', undefined]])
      const { types } = app
      assert.ok(app.standIns.includes('gauge-pane'))
      assert.deepEqual([types.bySaved(PANEL)?.id, types.byComponent(PANEL.contentComponent)?.id, types.isSlotless(PANEL.id)], ['gauge-pane', 'gauge-pane', true], 'no terminal')
      const out = rewritten(types, file)
      assert.deepEqual(out.desks, file.desks, 'the desks as they were, with the pane in its place')
      assert.deepEqual(panelOf(out), PANEL)
      const row = (await app.row('gauge', 'apart-0'))!
      assert.deepEqual([row.displayName, row.state, row.reason, row.outside], ['Medidor', 'unloaded', 'Motivo: este id já é de uma extensão do Tether', { update: false, remove: true }])
      assert.equal((await app.row('gauge'))!.displayName, 'Medidor do Tether', 'the product\'s has its own')
      const { removed, apart } = await app.invoke<OutsideList>('extensions:outside-list')
      assert.deepEqual([removed, apart], [[], ['gauge']])
      return out
    })
    await under([1, 0], async () => {
      const app = await open(home)
      assert.equal(app.installed.apart, undefined)
      assert.deepEqual([app.loads, ran(home)], [['main gauge', 'window gauge'], RUNS])
      assert.deepEqual([app.standIns.includes('gauge-pane'), app.types.bySaved(PANEL)?.id], [false, 'gauge-pane'], 'the pane is its own again')
      assert.deepEqual(panelOf(rewritten(app.types, written)), PANEL)
    })
    assert.deepEqual(snapshot(home), before)
  })
})
