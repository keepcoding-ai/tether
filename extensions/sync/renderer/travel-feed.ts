// What each extension says of its own kind of thing that travels between the person's machines, for the one screen of all of them
// (travels-view.ts). A kind gives its row in `activate`: what it knows now, how to ask its own daemon again, and the acts over what
// waits for her; the sync reads the rows and knows no kind by its daemon. With an extension off its row is not there; with the sync
// off nobody reads and nothing is asked. The same pattern as channels/renderer/embed.ts. Pure: no DOM, no import of the renderer host.

/** The rows, in the order the screen has them. */
export const TRAVEL_ROWS = ['issues', 'notes', 'boards', 'channels'] as const
export type TravelRowKind = (typeof TRAVEL_ROWS)[number]

export interface TravelAct {
  label: string
  /** Resolves when it was done (or she gave it up); rejects with the words for her. */
  run(): void | Promise<void>
}

/** One thing of the row that she can look at. */
export interface TravelWait {
  /** Stable while it is the same thing: the screen keeps the focus by it. */
  id: string
  kind: 'secret' | 'versions' | 'missing' | 'stopped' | 'stays'
  /** What it is called; absent, `text` says all. */
  name?: string
  /** Why it is here, as one or two sentences. Never the text of a secret. */
  text: string
  /** Opens the thing itself. */
  open?(): void
  acts?: TravelAct[]
  /** What she is told of, once each. Absent or empty: it does not depend on her (it is tried again, or she has answered). */
  tells?: readonly string[]
}

export interface TravelRowView {
  /** `soon`: this kind does not travel yet. `ask`: she did not say "levar". */
  state: 'soon' | 'off' | 'ask' | 'on'
  /** How it is, when the counts below do not say it. */
  line?: string
  /** What "Levar" will do, in one sentence (`ask`). */
  will?: string
  /** Why this kind stays here although she could say "levar": the row has no button then. */
  blocked?: string
  /** How many things of the kind this machine has. */
  total?: number
  going?: { done: number; total: number }
  /** It is being looked at now. */
  checking?: boolean
  waits: readonly TravelWait[]
  /** How many more there are than `waits` has. */
  more?: number
  /** Where the kind itself shows its travel, or its things. */
  open?: TravelAct
}

export interface TravelSource {
  kind: TravelRowKind
  /** How many, in her words: "1 nota", "12 notas". */
  count(n: number): string
  /** As known now, asking nobody; undefined: not known yet. `on`: the one setting, as it is saved. */
  view(on: boolean): TravelRowView | undefined
  /** Asks the extension's daemon how it is, telling it to read the settings again. Rejects with the words for her. */
  look(): Promise<void>
  onDidChange(listener: () => void): { dispose(): void }
}

export interface TravelFeed {
  /** The rows there are, in their order. */
  sources(): readonly TravelSource[]
  onDidChange(listener: () => void): { dispose(): void }
  /** Gives the row of a kind, in place of an earlier one of it; the handle takes it back (if it is still the one). */
  provide(source: TravelSource): { dispose(): void }
}

export function createTravelFeed(): TravelFeed {
  const byKind = new Map<TravelRowKind, TravelSource>()
  const listeners = new Set<() => void>()
  const tell = (): void => { for (const l of [...listeners]) l() }
  return {
    sources: () => TRAVEL_ROWS.flatMap((k) => byKind.get(k) ?? []),
    onDidChange(l) { listeners.add(l); return { dispose: () => { listeners.delete(l) } } },
    provide(source) {
      byKind.set(source.kind, source)
      tell()
      return { dispose: () => { if (byKind.get(source.kind) === source) { byKind.delete(source.kind); tell() } } }
    },
  }
}

/** The one of the window. */
export const travelFeed: TravelFeed = createTravelFeed()
