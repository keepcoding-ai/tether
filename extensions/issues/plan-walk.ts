// The plan's walk: the one function (`derivePlan`) that answers depth, branch, states and counts for the whole plan. The daemon's
// rules and the renderer's screen both read it. It must not load zod: from the schema, types only.
import type { MilestoneCounts, PlanCounts, PlanItem, PlanState } from './schema.ts'

// The words of the states are words.ts's; this name stays for the daemon's rules that read it.
export { STATE_WORD as PLAN_STATE_NAME } from './words.ts'

// ---- the walk --------------------------------------------------------------------------------

export interface PlanNode {
  item: PlanItem
  /** 1 at the first level. */
  depth: number
  /** Direct children; a node without any is a leaf. */
  kids: number
  /** The index after the last item of its branch. */
  end: number
  /** The sibling right before it. */
  prev?: string
  /** What it shows: `parked` for everything inside a parked branch. */
  state: PlanState
  /** The same, as if nothing above it were parked: what comes back when the branch does. */
  inner: PlanState
}

export interface PlanView {
  /** One per item, in the plan's order. */
  nodes: PlanNode[]
  /** The index of each id. */
  at: Map<string, number>
  /** Leaves by the state they show. */
  counts: PlanCounts
  /** The first leaf being done. */
  now?: PlanItem
}

/** What a group's children not parked say together. */
interface Tally { live: number; done: number; doing: boolean; blocked: boolean }

function groupState(t: Tally): PlanState {
  if (t.live === 0) return 'parked'
  if (t.done === t.live) return 'done'
  if (t.doing) return 'doing'
  if (t.blocked) return 'blocked'
  return t.done > 0 ? 'doing' : 'planned'
}

/** Depth, branch, prev sibling, states and counts of every item: down the list for what comes from above, back up for what comes from below. */
export function derivePlan(plan: readonly PlanItem[]): PlanView {
  const nodes: PlanNode[] = []
  const at = new Map<string, number>()
  const parents: number[] = []
  const tallies: Tally[] = []
  const lastKid: (string | undefined)[] = []
  let lastTop: string | undefined
  for (const [i, item] of plan.entries()) {
    const p = item.parent === undefined ? -1 : at.get(item.parent) ?? -1
    const parent = nodes[p]
    const prev = parent ? lastKid[p] : lastTop
    if (parent) { parent.kids++; lastKid[p] = item.id } else lastTop = item.id
    nodes.push({ item, depth: parent ? parent.depth + 1 : 1, kids: 0, end: i + 1, ...(prev === undefined ? {} : { prev }), state: item.state, inner: item.state })
    parents.push(p)
    tallies.push({ live: 0, done: 0, doing: false, blocked: false })
    at.set(item.id, i)
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (node.kids > 0 && node.item.state !== 'parked') node.inner = groupState(tallies[i]!)
    const parent = nodes[parents[i]!]
    if (!parent) continue
    parent.end = Math.max(parent.end, node.end)
    if (node.inner === 'parked') continue
    const t = tallies[parents[i]!]!
    t.live++
    if (node.inner === 'done') t.done++
    else if (node.inner === 'doing') t.doing = true
    else if (node.inner === 'blocked') t.blocked = true
  }
  const counts: PlanCounts = { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }
  let now: PlanItem | undefined
  for (const [i, node] of nodes.entries()) {
    node.state = nodes[parents[i]!]?.state === 'parked' ? 'parked' : node.inner
    if (node.kids > 0) continue
    counts[node.state]++
    if (node.state === 'doing') now ??= node.item
  }
  return { nodes, at, counts, ...(now ? { now } : {}) }
}

/** The first level not parked, by state; undefined when no first-level item has steps inside (the plan has no milestones). */
export function milestoneCounts(view: PlanView): MilestoneCounts | undefined {
  if (!view.nodes.some((n) => n.depth === 1 && n.kids > 0)) return undefined
  const top = view.nodes.filter((n) => n.depth === 1 && n.state !== 'parked')
  const of = (s: PlanState): number => top.filter((n) => n.state === s).length
  return { done: of('done'), doing: of('doing'), blocked: of('blocked'), all: top.length }
}
