// The extensions from outside the product (installed-extensions.ts), as the three hosts take them: the address the window imports
// them by, the entries a host adds to its own index, with only the code of the ones that are on imported, one at a time and
// within a ceiling, and which of the failures are an extension's own. Pure: each host brings its `load`.
import type { ExtensionEntry, ExtensionManifest, Host } from '../../extensions/types.ts'
import { failedRequirement } from './ext-activation.ts'
import type { IDisposable } from './vscode-lifecycle.ts'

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
  /** Why none of its code runs (Blockable). */
  blocked?: string
  /** The identity of the panes other builds of it declared and this one does not (a manifest with nothing else): a saved one keeps its place. */
  former?: unknown
  /** It was taken out: the manifest has the identity of its panes alone, for a saved one to keep its place. It is not in the catalog. */
  removed?: true
  /** It was left out for using what is the product's (an id, a pane's name): as `removed`, with its row in "Extensões" saying the cause. */
  apart?: true
}

/** An extension that stays in the catalog, with the manifest of its registry, and runs nothing: `blocked` says why. */
export interface Blockable { manifest: ExtensionManifest; blocked?: string }

/** TETHER_NO_EXTERNAL=1: this process runs no code from outside. The choices in settings.json stay. */
export const NO_EXTERNAL = 'o tether foi aberto sem as extensões de fora'
export const opensWithoutExternal = (env: Readonly<Record<string, string | undefined>>): boolean => env.TETHER_NO_EXTERNAL === '1'

/** How long one host file may take to load. */
export const IMPORT_TIMEOUT_MS = 5_000

/** What a start is about to run: one file ('import'), or the `activate` of every one that loaded. */
export type LoadPhase = 'import' | 'activate'

export interface LoadSteps {
  /** Waited for before the code of `ids` runs. One that fails is the caller's to tell: the start goes on. */
  step?(phase: LoadPhase, ids: readonly string[]): Promise<void>
  /** Called right before the `activate` of `id`. */
  activating?(id: string): void
  timeoutMs?: number
}

/** What a host file exports, as far as it is known before looking. */
interface HostModule<Api> { activate?: ExtensionEntry<Api>['activate']; deactivate?: () => void }

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** `p`, or a rejection after `ms`; what it answers later is dropped. */
function within<T>(p: Promise<T>, ms: number, late: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(late)), ms)
    p.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** What `activate` gave back, when it is what a host can keep. A promise is refused: hosts activate in order, in one go. */
function registrations(made: unknown, file: string): IDisposable[] | undefined {
  if (made === undefined || made === null) return undefined
  if (typeof (made as PromiseLike<unknown>).then === 'function') {
    (made as PromiseLike<unknown>).then(undefined, () => { /* the refusal below already tells */ })
    throw new Error(`${file}: activate não pode ser assíncrona`)
  }
  if (!Array.isArray(made) || !made.every(d => !d || typeof (d as IDisposable).dispose === 'function')) throw new Error(`${file}: activate precisa devolver uma lista do que registrou, ou nada`)
  return made as IDisposable[]
}

/**
 * One host's entries of the installed extensions, to go after its own index. `load` imports the host's file only of the ones
 * that are on; the others are listed (the host tells them off) and never run. A file that does not load in time, or exports no
 * `activate`, makes an entry whose activation fails with the reason: it is told where every failed activation is. So does a
 * blocked one. `loaded` never rejects and is absent when there is nothing to import, so a start without one waits for nothing.
 */
export function externalEntries<Api, X extends Blockable>(list: readonly X[], host: Host, isOn: (id: string) => boolean, load: (ext: X, file: string) => Promise<unknown>, steps: LoadSteps = {}): { entries: ExtensionEntry<Api>[]; loaded?: Promise<void> } {
  const file = HOST_FILE[host]
  const seconds = (steps.timeoutMs ?? IMPORT_TIMEOUT_MS) / 1000
  const step = async (phase: LoadPhase, ids: readonly string[]): Promise<void> => { try { await steps.step?.(phase, ids) } catch { /* the caller's to tell */ } }
  const loads: { id: string; run(): Promise<boolean> }[] = []
  const entries = list.filter(x => x.manifest.hosts.includes(host)).map((x): ExtensionEntry<Api> => {
    const id = x.manifest.id
    let mod: HostModule<Api> | undefined
    let problem = x.blocked ?? `${file} não foi carregado`
    if (x.blocked === undefined && isOn(id)) {
      loads.push({ id, run: async () => {
        try {
          const m = await within(load(x, file), seconds * 1000, `passou de ${seconds} s`) as HostModule<Api>
          if (typeof m.activate === 'function') mod = m
          else problem = `${file} não exporta activate`
        } catch (e) { problem = `${file} não carregou: ${messageOf(e)}` }
        return mod !== undefined
      } })
    }
    return {
      manifest: x.manifest,
      activate: api => {
        if (!mod) throw new Error(problem)
        steps.activating?.(id)
        return registrations(mod.activate!(api), file)
      },
      deactivate: () => { mod?.deactivate?.() },
    }
  })
  if (!loads.length) return { entries }
  const loaded = (async () => {
    const ready: string[] = []
    for (const { id, run } of loads) {
      await step('import', [id])
      if (await run()) ready.push(id)
    }
    if (ready.length) await step('activate', ready)
  })()
  return { entries, loaded }
}

/** The failures of an activation that are an extension's own doing: not of a blocked one, nor of one whose requirement failed. */
export function ownFaults<F extends { id: string; error: string }>(list: readonly Blockable[], isOn: (id: string) => boolean, failed: readonly F[]): F[] {
  return failed.filter(f => {
    const x = list.find(e => e.manifest.id === f.id)
    return x !== undefined && x.blocked === undefined && isOn(f.id) && failedRequirement(x.manifest.requires, failed) === undefined
  })
}

/** Why an extension named by the mark of a start that never ended goes off. With more than one, nothing tells which it was. */
export function stuckReason(together: number): string {
  return together > 1 ? 'o tether travou ao ativar esta extensão junto com outras; ligue uma por vez para achar a culpada' : 'o tether travou ao carregar esta extensão'
}
