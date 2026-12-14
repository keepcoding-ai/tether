// What reaches the remote app (phone, tablet), read from the manifests: every pane type (`contributes.paneTypes[].remote`)
// and every feature that is not a pane type (`contributes.remote`). Pure and type-only: no DOM, no Node, so the renderer,
// main and tetherd import it alike. The order never depends on the order of the manifests given.
import type { ExtensionManifest, RemoteUse } from '../../extensions/types.ts'

export interface RemoteCatalogEntry {
  /** The id of the extension that declares it. */
  extension: string
  kind: 'paneType' | 'feature'
  id: string
  use: RemoteUse
  /** The name the remote app shows: a feature's `title`, a pane type's `remoteTitle` (always set for 'item' and 'chat'). */
  title?: string
  /** A Phosphor icon name: a feature's `icon`, a pane type's `remoteIcon`. */
  icon?: string
}

const KIND_ORDER: Readonly<Record<RemoteCatalogEntry['kind'], number>> = { paneType: 0, feature: 1 }

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Every declaration, ordered by extension id, then pane types before features, then id. */
export function remoteCatalog(manifests: readonly ExtensionManifest[]): RemoteCatalogEntry[] {
  const out: RemoteCatalogEntry[] = []
  for (const m of manifests) {
    for (const t of m.contributes?.paneTypes ?? []) {
      out.push({
        extension: m.id, kind: 'paneType', id: t.id, use: t.remote,
        ...(t.remoteTitle ? { title: t.remoteTitle } : {}), ...(t.remoteIcon ? { icon: t.remoteIcon } : {}),
      })
    }
    for (const f of m.contributes?.remote ?? []) {
      out.push({ extension: m.id, kind: 'feature', id: f.id, use: f.use, title: f.title, ...(f.icon ? { icon: f.icon } : {}) })
    }
  }
  return out.sort((a, b) => byKey(a.extension, b.extension) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || byKey(a.id, b.id))
}
