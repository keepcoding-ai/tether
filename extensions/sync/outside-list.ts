// This machine's list of the extensions installed from outside in the synced folder, and what the other machines' lists say
// (outside-rules.ts). It reads the registry of the installed ones and writes one file, the machine's own, only with the one setting
// on. What comes is only told to who asks: nothing here installs, turns on, fetches or runs anything.
// Looked at when tetherd starts, when the settings change and when the "Extensões" screen asks (it asks after each act of its own,
// the only way an extension comes, changes or goes). No clock; the same list is not written again (api.synced `write`).
import { join } from 'node:path'
import { NOWHERE_ELSE, type Elsewhere } from '../../app/shared/extension-install.ts'
import { PRODUCT_EXTENSIONS } from '../../app/shared/ext-product.ts'
import { resolveExtensions } from '../../app/shared/ext-state.ts'
import { EXTENSIONS_DIR, INSTALLED_FILE, readRegistry, type InstalledEntry } from '../../app/shared/installed-extensions.ts'
import { readExtensionsSettings } from '../../app/shared/vscode-configuration-registry.ts'
import type { DaemonIo, DaemonSynced } from '../../src/daemon/ext-api.ts'
import { entriesOf, isOthersFile, joinLists, LIST_MAX_BYTES, LISTS_MAX, listText, OUTSIDE_DIR, outsideFile, readList, type Own } from './outside-rules.ts'
import { travelsOn } from './travels.ts'

export interface OutsideListDeps {
  home: string
  io: Pick<DaemonIo, 'tryReadText'>
  synced: Pick<DaemonSynced, 'list' | 'readText' | 'exists' | 'write' | 'machine'>
  /** The value `extensions` of settings.json as it is now. */
  extensions(): unknown
  own: Own
  log(msg: string): void
}

export interface OutsideLists {
  /** Writes this machine's list if it changed. Never rejects. */
  look(): Promise<void>
  /** What the others have, as last received. */
  elsewhere(): Promise<Elsewhere>
}

export function openOutsideLists(d: OutsideListDeps): OutsideLists {
  let last: Promise<void> = Promise.resolve()

  /** Undefined: the registry cannot be read, which does not say she has none. */
  async function installed(): Promise<readonly InstalledEntry[] | undefined> {
    const text = await d.io.tryReadText(join(d.home, EXTENSIONS_DIR, INSTALLED_FILE))
    if (text === undefined) return []
    const { entries, failed } = readRegistry(text)
    return failed.some((f) => f.id === INSTALLED_FILE) ? undefined : entries
  }

  async function write(): Promise<void> {
    if (!travelsOn(d.extensions())) return
    const entries = await installed()
    if (!entries) return
    const path = outsideFile(await d.synced.machine())
    // One that never had any says nothing.
    if (entries.length === 0 && !(await d.synced.exists(path))) return
    const now = d.extensions()
    if (!travelsOn(now)) return // turned off meanwhile
    const choices = readExtensionsSettings(now)
    const isOn = (id: string): boolean => resolveExtensions([{ id }], choices, PRODUCT_EXTENSIONS).get(id)?.wanted === true
    await d.synced.write(path, listText(entriesOf(entries, isOn, d.own)))
  }

  return {
    look: () => (last = last.then(write).catch((e: unknown) => { d.log(`lista das extensões de fora: ${e instanceof Error ? e.message : String(e)}`) })),
    elsewhere: async () => {
      if (!travelsOn(d.extensions())) return NOWHERE_ELSE
      const machine = await d.synced.machine()
      const files = (await d.synced.list(OUTSIDE_DIR)).filter((f) => isOthersFile(f.path, machine) && f.size <= LIST_MAX_BYTES).slice(0, LISTS_MAX)
      // One that went or cannot be read says nothing, and keeps no other from being read.
      const texts = await Promise.all(files.map((f) => d.synced.readText(f.path).catch(() => '')))
      return joinLists(texts.map((t) => readList(t, d.own)))
    },
  }
}
