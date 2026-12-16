// The catalog of this process: the product's manifests (extensions/index.manifests.ts) and the ones added when it started (the
// installed extensions; the probes of a test build). Every reader of the manifests asks here, so they all see the same list.
// A process that adds none (the CLI) has the product's alone.
import { manifests } from '../../extensions/index.manifests.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import type { PaneIdentity } from './installed-extensions.ts'

const added: ExtensionManifest[] = []

/** Adds manifests to this process' catalog, before its extensions activate. */
export function addToCatalog(list: readonly ExtensionManifest[]): void { added.push(...list) }

/** Every extension this process knows, on or off. */
export function extensionCatalog(): readonly ExtensionManifest[] { return added.length ? [...manifests, ...added] : manifests }

/** The identity of every pane of the product's extensions alone (not the added ones): the names an extension from outside may not take. */
export function productPaneIdentities(): PaneIdentity[] {
  return manifests.flatMap(m => (m.contributes?.paneTypes ?? []).map(({ id, idPrefix, component, tabComponent }) => ({ id, idPrefix, component, tabComponent })))
}
