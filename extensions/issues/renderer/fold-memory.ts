// How the person left each issue folded, in this window's storage: one key per issue, with the folds of the sections and their items
// (true = folded) and those of the plan (true = open, as plan-rows.ts keeps them). Only what she chose is in them; the rest follows the
// defaults. A tab opened again on the issue starts from here.
import { foldsOf, type SavedFolds } from './pane-rules.ts'
import type { PropStorage } from './prop-memory.ts'

/** What she folded (true) or opened (false) of the rows, by their fold key; undefined: the default stands. */
export interface ItemFolds { of(key: string): boolean | undefined; set(changes: Readonly<Record<string, boolean>>): void }

/** Folds nobody keeps: they last as long as whoever made them. */
export function localFolds(): ItemFolds {
  const kept = new Map<string, boolean>()
  return { of: (key) => kept.get(key), set: (changes) => { for (const [k, v] of Object.entries(changes)) kept.set(k, v) } }
}

export interface IssueFolds { folds: SavedFolds; plan: SavedFolds }

export interface FoldMemory {
  /** Undefined when nothing was ever kept of the issue. */
  read(issue: string): IssueFolds | undefined
  write(issue: string, folds: IssueFolds): void
}

export const foldMemoryKey = (issue: string): string => `tether.issues.folds:${issue}`

const windowStorage = (): PropStorage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

/** `storage` is read per use; none, or one that throws, means the choices live in memory only. Never throws. */
export function createFoldMemory(storage: () => PropStorage | undefined = windowStorage): FoldMemory {
  /** The issues whose choices the storage did not take. */
  const unkept = new Map<string, IssueFolds>()
  return {
    read(issue) {
      const here = unkept.get(issue)
      if (here) return here
      try {
        const raw: unknown = JSON.parse(storage()?.getItem(foldMemoryKey(issue)) ?? 'null')
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
        const { folds, plan } = raw as { folds?: unknown; plan?: unknown }
        return { folds: foldsOf(folds), plan: foldsOf(plan) }
      } catch { return undefined }
    },
    write(issue, { folds, plan }) {
      try {
        const s = storage()
        if (s) { s.setItem(foldMemoryKey(issue), JSON.stringify({ folds, plan })); unkept.delete(issue); return }
      } catch { /* full or refused: memory only */ }
      unkept.set(issue, { folds, plan })
    },
  }
}
