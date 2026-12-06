// Where the person's emblem of a pane lives. An agent (a pane with a slot) keeps it in its slot, in tetherd, so it wears it
// with or without a tab; the layout's hint repeats it for the first paint, before the daemon answers. A pane with no slot
// (a note, a browser tab) keeps it in its own `emblem` param. Pure: main.ts reads the slots and the panels.
import { hintParam } from './loading.ts'

/** What the rule needs of a slot's state. */
export interface SlotIdentity { emblem?: string | undefined; hue?: number | undefined }

/** The `emblem` param a pane keeps (a pane with no slot, or a slot pane from before the emblem moved to the slot). */
export function emblemParam(params: unknown): string | undefined {
  const v = (params as { emblem?: unknown } | undefined)?.emblem
  return typeof v === 'string' && v ? v : undefined
}

/**
 * The emblem id a pane wears: its slot's when the daemon knows the slot; else the hint's (a slot pane before the daemon
 * answers), falling back to its old param; else, for a pane with no slot, its param.
 */
export function emblemIdOf(slot: SlotIdentity | undefined, params: unknown): string | undefined {
  if (slot) return slot.emblem || undefined
  const hint = hintParam(params as Record<string, unknown> | undefined)
  return hint?.emblem || emblemParam(params)
}

/** The hue a pane's agent chose, as `hueOf` reads it: the slot's, else the hint's before the daemon answers. */
export function chosenHueOf(slot: SlotIdentity | undefined, params: unknown): number | undefined {
  if (slot) return slot.hue
  return hintParam(params as Record<string, unknown> | undefined)?.hue
}

export interface EmblemMigration {
  /** Emblems to write into their slot (`set-slot-identity`); the param goes once the daemon took it. */
  moves: { slotId: string; emblem: string }[]
  /** Panes whose param is no longer a source (their slot already wears an emblem): the param goes now. */
  strip: string[]
}

/**
 * The once-only move of the emblems slot panes kept in their `emblem` param to their slots, when the layout loads. A pane
 * whose slot the daemon does not list keeps its param untouched (nothing is lost; it moves at a later start). A slot that
 * already wears an emblem keeps it: the param is dropped.
 */
export function planEmblemMigration(panes: Iterable<{ id: string; params: unknown }>, slotOf: (id: string) => SlotIdentity | undefined): EmblemMigration {
  const out: EmblemMigration = { moves: [], strip: [] }
  for (const p of panes) {
    const emblem = emblemParam(p.params)
    if (!emblem) continue
    const slot = slotOf(p.id)
    if (!slot) continue
    if (slot.emblem) out.strip.push(p.id)
    else out.moves.push({ slotId: p.id, emblem })
  }
  return out
}
