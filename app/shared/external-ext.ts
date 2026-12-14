// The extensions from outside the product (installed-extensions.ts), as the three hosts take them: the manifest made whole
// from its data, the address the window imports them by, and the entries a host adds to its own index, with only the code of
// the ones that are on imported. Pure: each host brings its `load`.
import type { ExtensionEntry, ExtensionManifest, Host, PaneTypeContribution, RemoteUse } from '../../extensions/types.ts'
import { HOSTS } from '../../extensions/types.ts'
import { isPlainObject } from './installed-extensions.ts'

/** The file of each host, in the extension's folder: ESM that exports `activate(api)` and, if it wants, `deactivate()`. */
export const HOST_FILE: Readonly<Record<Host, string>> = { renderer: 'renderer.js', main: 'main.js', daemon: 'daemon.js' }
export const STYLE_FILE = 'style.css'

/** The scheme the window reads the installed extensions by (served by app/main/external-ext-scheme.ts). */
export const EXTERNAL_EXT_SCHEME = 'tether-ext'

/** `tether-ext://<id>/<digest>/<file>`: a relative `import` of the file resolves inside the same folder. */
export function externalUrl(id: string, digest: string, file: string): string {
  return `${EXTERNAL_EXT_SCHEME}://${id}/${digest}/${file.split('/').map(encodeURIComponent).join('/')}`
}

/** An installed extension as main hands it to the window: plain data (the manifest without its functions, see manifestData). */
export interface WindowExtension {
  manifest: unknown
  digest: string
  /** It has a style.css. */
  style: boolean
}

const REMOTE_USES: readonly RemoteUse[] = ['direct', 'chat', 'item', 'pc-only']
/** The `contributes` that are lists of objects. */
const LISTS = ['paneTypes', 'commands', 'keybindings', 'migrations', 'pads', 'status', 'systemDesks', 'panePills', 'procRecipes', 'remote'] as const

const objects = (v: unknown): boolean => v === undefined || (Array.isArray(v) && v.every(isPlainObject))
const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

/** The shape every process reads before any `activate` (outside what isolates a failure), so a wrong one must not get that far. */
function shapeProblem(m: Record<string, unknown>): string | undefined {
  for (const k of ['id', 'version', 'displayName'] as const) if (!isText(m[k])) return k
  if (m.description !== undefined && typeof m.description !== 'string') return 'description'
  if (!Array.isArray(m.hosts) || m.hosts.length === 0 || !m.hosts.every(h => HOSTS.includes(h as Host))) return 'hosts'
  if (m.requires !== undefined && !(Array.isArray(m.requires) && m.requires.every(isText))) return 'requires'
  if (m.contributes === undefined) return undefined
  const c = m.contributes
  if (!isPlainObject(c)) return 'contributes'
  for (const k of LISTS) if (!objects(c[k])) return `contributes.${k}`
  if (c.settings !== undefined && !(isPlainObject(c.settings) && Object.values(c.settings).every(isPlainObject))) return 'contributes.settings'
  if (c.menus !== undefined && !(isPlainObject(c.menus) && objects(c.menus.app))) return 'contributes.menus'
  if (c.chooser !== undefined && !(isPlainObject(c.chooser) && Array.isArray(c.chooser.groups) && objects(c.chooser.groups) && Array.isArray(c.chooser.items) && objects(c.chooser.items))) return 'contributes.chooser'
  for (const t of (c.paneTypes ?? []) as Record<string, unknown>[]) {
    for (const k of ['id', 'idPrefix', 'component', 'tabComponent'] as const) if (!isText(t[k])) return `contributes.paneTypes: ${k}`
    if (!REMOTE_USES.includes(t.remote as RemoteUse)) return 'contributes.paneTypes: remote'
  }
  return undefined
}

/** A pane type from its data: its options are its names plus what layout.json saved. A type that is not data only (`owns`, `fileOfParams`) has no say from outside. */
function paneTypeOf(data: PaneTypeContribution, displayName: string): PaneTypeContribution {
  const { owns: _owns, optionsOf: _optionsOf, fileOfParams: _fileOfParams, ...type } = data
  const { component, tabComponent } = type
  return { ...type, optionsOf: p => ({ id: p.id, component, tabComponent, title: p.title ?? displayName, params: p.params ?? {} }) }
}

/** The manifest of a manifest.json: the same `ExtensionManifest`, with the functions deduced from its data. Throws naming the field that is wrong. */
export function manifestOf(data: unknown): ExtensionManifest {
  const problem = isPlainObject(data) ? shapeProblem(data) : 'formato'
  if (problem) throw new Error(`manifest.json inválido: ${problem}`)
  const m = data as unknown as ExtensionManifest
  const paneTypes = m.contributes?.paneTypes
  return paneTypes ? { ...m, contributes: { ...m.contributes, paneTypes: paneTypes.map(t => paneTypeOf(t, m.displayName)) } } : m
}

/** The manifest without its functions: what crosses to another process, which makes it whole again with `manifestOf`. */
export function manifestData(m: ExtensionManifest): unknown { return JSON.parse(JSON.stringify(m)) }

/** What a host file exports, as far as it is known before looking. */
interface HostModule<Api> { activate?: ExtensionEntry<Api>['activate']; deactivate?: () => void }

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * One host's entries of the installed extensions, to go after its own index. `load` imports the host's file only of the ones
 * that are on; the others are listed (the host tells them off) and never run. A file that does not load, or exports no
 * `activate`, makes an entry whose activation fails with the reason: it is told where every failed activation is.
 * `loaded` never rejects and is absent when there is nothing to import, so a start without one waits for nothing.
 */
export function externalEntries<Api, X extends { manifest: ExtensionManifest }>(list: readonly X[], host: Host, isOn: (id: string) => boolean, load: (ext: X, file: string) => Promise<unknown>): { entries: ExtensionEntry<Api>[]; loaded?: Promise<void> } {
  const file = HOST_FILE[host]
  const loading: Promise<void>[] = []
  const entries = list.filter(x => x.manifest.hosts.includes(host)).map((x): ExtensionEntry<Api> => {
    let mod: HostModule<Api> | undefined
    let problem = `${file} não foi carregado`
    if (isOn(x.manifest.id)) {
      loading.push(load(x, file).then(m => {
        mod = m as HostModule<Api>
        if (typeof mod.activate !== 'function') problem = `${file} não exporta activate`
      }, (e: unknown) => { problem = `${file} não carregou: ${messageOf(e)}` }))
    }
    return {
      manifest: x.manifest,
      activate: api => {
        if (typeof mod?.activate !== 'function') throw new Error(problem)
        return mod.activate(api)
      },
      deactivate: () => { mod?.deactivate?.() },
    }
  })
  return loading.length ? { entries, loaded: Promise.all(loading).then(() => {}) } : { entries }
}
