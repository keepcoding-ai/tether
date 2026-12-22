// Pane labels: the rules, no DOM. A pane wears any number of labels. The catalog (name, colour, icon) lives in layout.json
// (`labels`); a pane keeps only label ids: in its slot (SlotMeta.labels, in tetherd) or, with no slot, in its `labels`
// param. Deleting a label touches no pane: an id the catalog does not have is ignored wherever labels are read.
// Unrelated to the labels of the `efforts` extension.
import { HUE_NAMES, type HueName } from './palette.ts'

export interface Label {
  id: string
  name: string
  color: HueName
  /** A Phosphor icon name of the emblem icon library (app/renderer/emblem-icons.ts). */
  icon: string
}

export type LabelDraft = Omit<Label, 'id'>

export const LABEL_NAME_MAX = 32
const FALLBACK_ICON = 'tag'
/** How many labels one pane wears (tetherd refuses more for a slot). */
export const PANE_LABELS_MAX = 32

const isHue = (x: unknown): x is HueName => typeof x === 'string' && (HUE_NAMES as readonly string[]).includes(x)

/** The catalog from layout.json, read with tolerance: a malformed entry is dropped, an unknown icon becomes "tag". */
export function readLabels(raw: unknown, knownIcon: (name: string) => boolean): Label[] {
  if (!Array.isArray(raw)) return []
  const out: Label[] = []
  const ids = new Set<string>()
  for (const x of raw) {
    if (typeof x !== 'object' || x === null) continue
    const r = x as Record<string, unknown>
    if (typeof r.id !== 'string' || !r.id || ids.has(r.id) || typeof r.name !== 'string' || !r.name.trim() || !isHue(r.color) || typeof r.icon !== 'string') continue
    ids.add(r.id)
    out.push({ id: r.id, name: r.name.trim().slice(0, LABEL_NAME_MAX), color: r.color, icon: knownIcon(r.icon) ? r.icon : FALLBACK_ICON })
  }
  return out
}

/** A fresh id for a label. */
export function newLabelId(catalog: readonly Label[], now = Date.now()): string {
  let n = now
  while (catalog.some(l => l.id === `l-${n.toString(36)}`)) n++
  return `l-${n.toString(36)}`
}

/** The catalog with a new label at its end; undefined when the name is empty. */
export function createLabel(catalog: readonly Label[], draft: LabelDraft, now = Date.now()): { catalog: Label[]; label: Label } | undefined {
  const name = draft.name.trim().slice(0, LABEL_NAME_MAX)
  if (!name) return undefined
  const label: Label = { id: newLabelId(catalog, now), name, color: draft.color, icon: draft.icon }
  return { catalog: [...catalog, label], label }
}

/** Renames or restyles a label; an empty name keeps the old one, an unknown id changes nothing. */
export function editLabel(catalog: readonly Label[], id: string, change: Partial<LabelDraft>): Label[] {
  return catalog.map(l => {
    if (l.id !== id) return l
    const name = change.name?.trim().slice(0, LABEL_NAME_MAX) || l.name
    return { id, name, color: change.color ?? l.color, icon: change.icon ?? l.icon }
  })
}

export function deleteLabel(catalog: readonly Label[], id: string): Label[] {
  return catalog.filter(l => l.id !== id)
}

/** A pane's ids with `id` added at the end (once). */
export function addPaneLabel(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? [...ids] : [...ids, id]
}

export function removePaneLabel(ids: readonly string[], id: string): string[] {
  return ids.filter(x => x !== id)
}

/** The labels a pane shows, in catalog order; unknown ids are left out. */
export function shownLabels(catalog: readonly Label[], ids: readonly string[]): Label[] {
  return catalog.filter(l => ids.includes(l.id))
}

/** The `labels` param of a pane with no slot. */
export function labelParam(params: unknown): string[] {
  const v = (params as { labels?: unknown } | undefined)?.labels
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []
}

/** The label ids a pane wears: its slot's when the daemon knows the slot, else its param. */
export function labelIdsOf(slot: { labels?: readonly string[] | undefined } | undefined, params: unknown): string[] {
  return slot ? [...(slot.labels ?? [])] : labelParam(params)
}

/** A change of a pane's labels, by name (case-insensitive). `color` and `icon` style the labels this change creates. */
export interface Relabel {
  add: readonly string[]
  remove: readonly string[]
  color?: HueName
  icon?: string
}

export const findLabel = (catalog: readonly Label[], name: string): Label | undefined => {
  const wanted = name.trim().slice(0, LABEL_NAME_MAX).toLowerCase()
  return catalog.find(l => l.name.toLowerCase() === wanted)
}

/**
 * The catalog and a pane's ids after `change`: an added name the catalog lacks is created (by default the next colour of the
 * palette and the "tag" icon), a removed name nobody has changes nothing.
 */
export function relabel(catalog: readonly Label[], ids: readonly string[], change: Relabel, now = Date.now()): { catalog: Label[]; ids: string[]; created: boolean } {
  let list = [...catalog]
  let worn = [...ids]
  let created = false
  for (const name of change.remove) {
    const l = findLabel(list, name)
    if (l) worn = removePaneLabel(worn, l.id)
  }
  for (const name of change.add) {
    let l = findLabel(list, name)
    if (!l) {
      const made = createLabel(list, { name, color: change.color ?? HUE_NAMES[list.length % HUE_NAMES.length]!, icon: change.icon ?? FALLBACK_ICON }, now)
      if (!made) continue
      list = made.catalog
      l = made.label
      created = true
    }
    worn = addPaneLabel(worn, l.id)
  }
  return { catalog: list, ids: worn, created }
}
