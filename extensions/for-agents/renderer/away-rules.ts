// What the screen says of an owner that is on her other machine, and what its click writes (tether for agents). Pure. A pane is found by
// its id, which travels; a desk by its name, and one of a repeated name is not guessed. It is said only of what nobody commands here.
import type { AwayDesk, AwayPane } from '../travel-rules.ts'
import { DESK_CAPABILITIES, refusesAgentDesk, type CapabilityId, type Inventory, type OwnerId } from '../rules.ts'
import { paneCapabilities, type InvWrite } from './inventory-rules.ts'
import { effOf, type MenuFacts, type Target } from './menus.ts'
import { AWAY_TEXT } from './texts.ts'

export interface AwayHere {
  text: string
  /** The desk or the pane, by its name here. */
  targetName: string
  /** More than one desk has this name, here or there. */
  repeated: boolean
  /** The agent the click gives to; absent when there is no such pane here, or nothing to click. */
  to?: OwnerId
  said: AwayDesk | AwayPane
}

export function awayOf(f: MenuFacts, t: Target): AwayHere | undefined {
  if (!f.away) return undefined
  const here = (id: OwnerId): boolean => f.agentHere?.(id) === true
  if (t.kind === 'desk') {
    const desk = f.desks.find(d => d.id === t.id)
    const owner = f.deskOwner.get(t.id)
    const said = desk && (!owner || owner.ended) ? f.away.desks.find(d => d.name === desk.name) : undefined
    if (!desk || !said) return undefined
    const repeated = said.repeated === true || f.desks.filter(d => d.name === desk.name).length > 1
    const may = !repeated && here(said.owner.id) && !refusesAgentDesk(f.desks, id => f.deskOwner.get(id), t.id, said.owner.id)
    return { text: AWAY_TEXT.commands(said.owner.name, said.where), targetName: desk.name, repeated, said, ...(may ? { to: said.owner.id } : {}) }
  }
  const pane = f.panes.find(p => p.id === t.id)
  const said = pane && pane.type === 'terminal' && effOf(f, t.id).commander === undefined ? f.away.panes.find(p => p.id === t.id) : undefined
  if (!pane || !said) return undefined
  const text = said.owner.id === t.id ? AWAY_TEXT.itself(said.where) : AWAY_TEXT.commands(said.owner.name, said.where)
  return { text, targetName: pane.title, repeated: false, said, ...(here(said.owner.id) ? { to: said.owner.id } : {}) }
}

export interface AwayGift {
  /** The inventories as they must be BEFORE the owner is: only what differs from now. */
  writes: InvWrite[]
  /** All the owner will not do, in words: what was forbidden there and what already was here. */
  forbidden: string[]
  /** The panes of the desk that there are another agent's. */
  others: string[]
}

type InventoryOf = (kind: 'desk' | 'pane', id: string) => Inventory | undefined

/** `was` with these lines off. */
function forbid(was: Inventory | undefined, off: readonly CapabilityId[]): Inventory | undefined {
  const next: Inventory = { ...(was ?? {}) }
  for (const c of off) next[c] = false
  return Object.keys(next).length > 0 ? next : undefined
}

/** What the click does besides naming the owner. A line absent means allowed, so what was forbidden there has to be here first. */
export function giftOf(f: MenuFacts, t: Target, a: AwayHere, inventory: InventoryOf): AwayGift {
  const now = inventory(t.kind, t.id)
  const mine = forbid(now, a.said.off)
  const writes: InvWrite[] = []
  const put = (kind: 'desk' | 'pane', id: string, was: Inventory | undefined, value: Inventory | undefined): void => {
    if (JSON.stringify(was) !== JSON.stringify(value)) writes.push({ kind, id, value })
  }
  put(t.kind, t.id, now, mine)
  const offs = (inv: Inventory | undefined): CapabilityId[] => Object.keys(inv ?? {}).filter(c => inv![c] === false)
  const labels = [...DESK_CAPABILITIES, ...paneCapabilities([mine, ...('panes' in a.said ? a.said.panes.map(p => forbid(undefined, p.off)) : [])])]
  const label = (c: CapabilityId): string => labels.find(l => l.id === c)?.label ?? c
  const forbidden = offs(mine).map(label)
  const others: string[] = []
  if (t.kind === 'desk' && 'panes' in a.said) {
    const { panes: more, owner } = a.said
    for (const p of f.panes) {
      // A pane with an owner here is not commanded through the desk.
      if (p.deskId !== t.id || p.type !== 'terminal' || p.id === owner.id || f.paneOwner.has(p.id)) continue
      const there = f.away?.panes.find(x => x.id === p.id)
      if (there && there.owner.id !== owner.id) others.push(AWAY_TEXT.othersThere(p.title, there.owner.id === p.id ? p.title : there.owner.name))
      const was = inventory('pane', p.id)
      // "On" set on this pane here would let through what the desk forbids there.
      const kept = Object.fromEntries(Object.entries(was ?? {}).filter(([c, on]) => !(on && a.said.off.includes(c))))
      const value = forbid(kept, more.find(x => x.id === p.id)?.off ?? [])
      put('pane', p.id, was, value)
      for (const c of offs(value)) if (mine?.[c] !== false) forbidden.push(AWAY_TEXT.onPane(label(c), p.title))
    }
  }
  return { writes, forbidden, others }
}

