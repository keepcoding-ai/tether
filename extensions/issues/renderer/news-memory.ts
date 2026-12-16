// What the person has already seen of each issue: the summary's `updated` and, per item, the item's. Kept in this window's storage
// (one person per tether, per machine is enough): issue id -> { at, items }, the latest seen first, at most MOST_ISSUES issues.
// Read once, when first asked. Written only on an event (the pane in sight, a summary heard), never on a timer.

/** What the memory needs of a storage (a `Storage` fits). */
export interface NewsStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }

export const NEWS_KEY = 'tether.issues.seen'
/** The most issues remembered. */
export const MOST_ISSUES = 300

/** What was seen of one issue: the summary's `updated`, and the `updated` of the items opened. */
export interface Seen { at: string; items: Record<string, string> }

export interface NewsMemory {
  /** What was seen of the issue; undefined when it never was (its first sight writes the baseline). */
  of(issue: string): Seen | undefined
  /** The summary was seen: `at` becomes its `updated`. True when something changed. */
  see(issue: string, updated: string): boolean
  /** An item was seen (its section is open): its `updated` is kept. True when something changed. */
  seeItem(issue: string, item: string, updated: string, summaryUpdated: string): boolean
  /** Many items at once (one write): each id -> the `updated` to keep. True when something changed. */
  seeItems(issue: string, entries: Readonly<Record<string, string>>, summaryUpdated: string): boolean
  onDidChange(listener: (issue: string) => void): { dispose(): void }
}

const windowStorage = (): NewsStorage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

const isSeen = (v: unknown): v is Seen => {
  if (typeof v !== 'object' || v === null) return false
  const { at, items } = v as { at?: unknown; items?: unknown }
  return typeof at === 'string' && typeof items === 'object' && items !== null && Object.values(items).every((x) => typeof x === 'string')
}

/** `storage` is read per use; none, or one that throws, means the memory lives in this window only. Never throws. */
export function createNewsMemory(storage: () => NewsStorage | undefined = windowStorage): NewsMemory {
  // A Map keeps insertion order: the last key is the latest seen.
  let kept: Map<string, Seen> | undefined
  const listeners = new Set<(issue: string) => void>()
  const read = (): Map<string, Seen> => {
    if (kept) return kept
    kept = new Map()
    try {
      const raw: unknown = JSON.parse(storage()?.getItem(NEWS_KEY) ?? '{}')
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        for (const [id, v] of Object.entries(raw)) if (isSeen(v)) kept.set(id, { at: v.at, items: { ...v.items } })
        while (kept.size > MOST_ISSUES) kept.delete(kept.keys().next().value!)
      }
    } catch { /* unreadable: nothing was seen */ }
    return kept
  }
  const write = (issue: string, seen: Seen): void => {
    const now = read()
    now.delete(issue)
    now.set(issue, seen)
    while (now.size > MOST_ISSUES) now.delete(now.keys().next().value!)
    try { storage()?.setItem(NEWS_KEY, JSON.stringify(Object.fromEntries(now))) } catch { /* memory only */ }
    for (const l of [...listeners]) l(issue)
  }
  return {
    of: (issue) => read().get(issue),
    see: (issue, updated) => {
      const cur = read().get(issue)
      if (cur && cur.at >= updated) return false
      write(issue, { at: updated, items: cur?.items ?? {} })
      return true
    },
    seeItem: (issue, item, updated, summaryUpdated) => {
      const cur = read().get(issue)
      if (cur?.items[item] !== undefined && cur.items[item]! >= updated) return false
      write(issue, { at: cur?.at ?? summaryUpdated, items: { ...cur?.items, [item]: updated } })
      return true
    },
    seeItems: (issue, entries, summaryUpdated) => {
      const cur = read().get(issue)
      const next = { ...cur?.items }
      let changed = false
      for (const [id, updated] of Object.entries(entries)) if (next[id] === undefined || next[id]! < updated) { next[id] = updated; changed = true }
      if (!changed) return false
      write(issue, { at: cur?.at ?? summaryUpdated, items: next })
      return true
    },
    onDidChange: (listener) => { listeners.add(listener); return { dispose: () => { listeners.delete(listener) } } },
  }
}
