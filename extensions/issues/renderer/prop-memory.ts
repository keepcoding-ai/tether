// Which issues the person left with the properties bar OPEN. Folded is the default, so only the open ones are kept: a list of keys in
// this window's storage, the latest first, at most MOST_OPEN (the oldest choice goes first). Two memories per issue: over its channel
// the table covers the speeches, so opening it there is another choice than opening it over the issue. The description's open state
// lives here too, with its own two keys (`descKey`). Read once, when first asked.

/** What the memory needs of a storage (a `Storage` fits). */
export interface PropStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }

export const PROPS_KEY = 'tether.issues.props.open'
/** The most open bars remembered. */
export const MOST_OPEN = 200

/** The key of a bar: the issue's, or the issue's over its channel. */
export const propKey = (issue: string, overChannel: boolean): string => (overChannel ? `${issue}@` : issue)
/** The key of the description, kept in the same memory: open in the issue's view, or over its channel (on top of the speeches). */
export const descKey = (issue: string, overChannel: boolean): string => `desc:${propKey(issue, overChannel)}`

export interface PropMemory {
  isOpen(key: string): boolean
  set(key: string, open: boolean): void
}

const windowStorage = (): PropStorage | undefined => { try { return globalThis.localStorage } catch { return undefined } }

/** `storage` is read per use; none, or one that throws, means the choice lives in memory only. Never throws. */
export function createPropMemory(storage: () => PropStorage | undefined = windowStorage): PropMemory {
  let kept: string[] | undefined
  const read = (): string[] => {
    if (kept) return kept
    kept = []
    try {
      const raw: unknown = JSON.parse(storage()?.getItem(PROPS_KEY) ?? '[]')
      if (Array.isArray(raw)) kept = raw.filter((k): k is string => typeof k === 'string').slice(0, MOST_OPEN)
    } catch { /* unreadable: every bar is folded */ }
    return kept
  }
  return {
    isOpen: (key) => read().includes(key),
    set: (key, open) => {
      const now = read()
      if (!open && !now.includes(key)) return
      kept = [...(open ? [key] : []), ...now.filter((k) => k !== key)].slice(0, MOST_OPEN)
      try { storage()?.setItem(PROPS_KEY, JSON.stringify(kept)) } catch { /* memory only */ }
    },
  }
}
