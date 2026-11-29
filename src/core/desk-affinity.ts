// Which desk a new pane is born in: the one rule every path asks (a person's act, an agent's act, a pane that comes back).
// Pure: no state, no effect. The caller hands the origin of the act and the picture of the desks; the answer is the desk and why.

/** A desk as the rule sees it. A sleeping desk is accepted (the pane is born asleep). */
export interface DeskInfo { id: string; kind: 'queue' | 'system'; asleep?: boolean }

/** Who acts and what they bring. Every desk id that is not among the desks counts as absent. */
export type Origin =
  /** The person: `pointed` is a desk she chose on purpose, `here` the desk she is on. */
  | { by: 'person'; pointed?: string; here?: string }
  /**
   * An agent. `commands`: the desks it commands, ready from the caller (the ones given to it and those of the efforts it owns).
   * `ownPane`: the desk holding its own pane; `lastUsed`: the last desk it opened something in; `onScreen`: the desk on the screen.
   */
  | { by: 'agent'; pointed?: string; commands: string[]; ownPane?: string; lastUsed?: string; onScreen?: string }
  /** A pane that comes back (reopening a closed one): `from` is the desk it left, `here` the desk the person is on. */
  | { by: 'return'; from?: string; here?: string }

export type PlacementWhy = 'pointed' | 'here' | 'commands' | 'own-pane' | 'on-screen' | 'returned' | 'system-fallback'

/** The answer: `undefined` only when there is no ordinary desk at all. */
export type Placement = { deskId: string; why: PlacementWhy } | undefined

type Has = (id: string | undefined) => id is string

/**
 * The desk for a new pane. The protection is not a lock: a pointed desk is taken as pointed, even a system one; any other
 * result that lands on a system desk goes to `lastQueue` (the last ordinary desk in use) or else the first ordinary desk.
 */
export function placeFor(origin: Origin, desks: readonly DeskInfo[], lastQueue?: string): Placement {
  const byId = new Map(desks.map(d => [d.id, d]))
  const has: Has = (id): id is string => id !== undefined && byId.has(id)

  if (origin.by !== 'return' && has(origin.pointed)) return { deskId: origin.pointed, why: 'pointed' }

  const found = natural(origin, has)
  if (!found || byId.get(found.deskId)!.kind === 'system') return fallback(desks, lastQueue)
  return found
}

/** The rule's steps, with no protection; `undefined` when none of them lands on an existing desk. */
function natural(origin: Origin, has: Has): { deskId: string; why: PlacementWhy } | undefined {
  switch (origin.by) {
    case 'person':
      return has(origin.here) ? { deskId: origin.here, why: 'here' } : undefined
    case 'return':
      if (has(origin.from)) return { deskId: origin.from, why: 'returned' }
      return has(origin.here) ? { deskId: origin.here, why: 'here' } : undefined
    case 'agent': {
      const commands = origin.commands.filter(has)
      const own = has(origin.ownPane) ? origin.ownPane : undefined
      if (commands.length === 1) return { deskId: commands[0]!, why: 'commands' }
      if (commands.length > 1) {
        const pick = own && commands.includes(own) ? own : origin.lastUsed && commands.includes(origin.lastUsed) ? origin.lastUsed : commands[0]!
        return { deskId: pick, why: 'commands' }
      }
      if (own) return { deskId: own, why: 'own-pane' }
      return has(origin.onScreen) ? { deskId: origin.onScreen, why: 'on-screen' } : undefined
    }
  }
}

/** The last ordinary desk in use, else the first ordinary desk, else none. */
function fallback(desks: readonly DeskInfo[], lastQueue: string | undefined): Placement {
  const queue = desks.filter(d => d.kind === 'queue')
  const pick = queue.find(d => d.id === lastQueue) ?? queue[0]
  return pick ? { deskId: pick.id, why: 'system-fallback' } : undefined
}
