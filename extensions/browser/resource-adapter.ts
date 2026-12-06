// The pad "Browser" on the agent-resources mold (app/renderer/resource-pad.ts): the adapter over the tabs' lifecycle (R1:
// closed-history.ts behind main's channels) and the records the pad pushes into the mold. An open tab is an `active` record
// (its id `open:<tabId>`, so it never meets a closed entry's id), a closed entry a `closed` one (its own id), a reserved entry a
// `deleted` one (the Lixeira's). No DOM: the unit tests run these as they are.
import type { PadCounts, ResourceAdapter, ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import type { ResourceCounts } from '../../app/shared/resource-life.ts'
import { type ClosedTab, closedByText, entryClock, isReserved } from './closed-rules.ts'
import { type LastAction, lastActionText, type PadTab, padWhere, shortAddress } from './pad-rules.ts'
import { isPersonOwned } from './tab-rules.ts'
import { askBadge } from './pad-requests.ts'

/** The pad's words for the lifecycle: "3 abertas · 12 fechadas · 4 na lixeira". */
export const BROWSER_WORDS = {
  active: ['aberta', 'abertas'],
  closed: ['fechada', 'fechadas'],
  reserved: ['na lixeira', 'na lixeira'],
} as const satisfies { active: readonly [string, string]; closed: readonly [string, string]; reserved: readonly [string, string] }

/** The prefix of an open tab's record id. */
export const OPEN_PREFIX = 'open:'
export const openRecordId = (tabId: string): string => `${OPEN_PREFIX}${tabId}`
/** The tab id of an open tab's record, or undefined for a closed entry's. */
export const tabIdOfRecord = (id: string): string | undefined => (id.startsWith(OPEN_PREFIX) ? id.slice(OPEN_PREFIX.length) : undefined)

/** The channels the adapter needs (main's, through the renderer's `ipc.proxy()`; a fake over a real ClosedHistory in the units). */
export interface BrowserResourceService {
  resourceCounts(): Promise<ResourceCounts>
  reservedList(): Promise<ClosedTab[]>
  restoreReserved(id: string): Promise<boolean>
  emptyReserved(ids?: string[]): Promise<number>
  releaseClosed(slotId: string, ids: string[]): Promise<number>
}

/** A closed or reserved entry as the mold shows it: its title (or address), the address and who closed it. */
export function closedRecord(c: ClosedTab): ResourceRecord {
  const address = shortAddress(c.url)
  return {
    id: c.id, owner: c.ownerSlotId, state: isReserved(c) ? 'deleted' : 'closed',
    title: c.title || address || 'Guia', sub: address, closedNote: closedByText(c.by), at: entryClock(c),
  }
}

/**
 * An open tab as the mold shows it. `seenAt`: when the pad first knew the tab (its place among the open ones; a tab has no
 * time of its own). The badge is the one state word: a help request ("pede ajuda"), an agent's tab with the person ("com
 * você", an ended agent's too), the brake ("pausada"), or the agent's fresh action ("digitando em github.com"); nothing while
 * the agent is idle, on the person's own tabs, or else when the owner ended (the group's name says it). `where`: the desk the
 * tab lives on when it is not the Browser's ("github.com · Em Mesa 2").
 */
export function openRecord(t: PadTab, i: {
  seenAt: number; ownerName: string; ended: boolean; action?: LastAction; now: number; where?: string
  /** The lease's words ("até 15:40 · prorrogada 1×", "sem prazo"); the person's own tabs have none. */
  lease?: string
  /** The page's favicon; the tab she has in front (`current`); a page dialog waiting for her on the tab. */
  icon?: string; current?: boolean; dialog?: boolean
}): ResourceRecord {
  const address = shortAddress(t.url)
  let badge = ''
  const asked = askBadge({ ...(t.ask ? { ask: t.ask } : {}), ...(i.dialog ? { dialog: { message: '' } } : {}) })
  if (asked) badge = asked
  else if (t.asking) badge = 'pede ajuda'
  else if (isPersonOwned(t.ownerSlotId)) badge = ''
  else if (t.control === 'user') badge = 'com você'
  else if (!i.ended) {
    const s = lastActionText({ control: t.control, asking: false, expired: t.expired, ended: false, name: i.ownerName, url: t.url, ...(i.action ? { action: i.action } : {}), now: i.now })
    if (s !== 'sem ação agora') badge = s
  }
  const sub = [address, i.lease, i.where ? padWhere(i.where) : ''].filter(Boolean).join(' · ')
  return {
    id: openRecordId(t.tabId), owner: t.ownerSlotId, state: 'active', title: t.title || address || 'Guia',
    sub, at: i.seenAt,
    ...(badge ? { badge } : {}), ...(i.icon ? { icon: i.icon } : {}), ...(i.current ? { current: true } : {}),
  }
}

/**
 * The mold's adapter over the tabs' lifecycle. `openCount`: the open tabs the pad knows (its panes, loaded or not), which the
 * header counts as active in place of main's live tabs (a pane back from layout.json has no live tab until shown).
 */
export function browserAdapter(svc: BrowserResourceService, openCount?: () => number): ResourceAdapter {
  return {
    async counts(): Promise<PadCounts> {
      const c = await svc.resourceCounts()
      return openCount ? { ...c, active: openCount() } : c
    },
    async reserved() {
      return (await svc.reservedList()).filter(isReserved).map(closedRecord).sort((a, b) => b.at - a.at)
    },
    restore: id => svc.restoreReserved(id),
    emptyReserved: ids => svc.emptyReserved(ids ? [...ids] : undefined),
    release: (owner, ids) => svc.releaseClosed(owner, ids.filter(id => tabIdOfRecord(id) === undefined)),
  }
}

/**
 * Keeps a mold in step with a list of records of one kind (open, or closed) without redrawing what did not change: each record
 * goes through `upsert` (the mold leaves a record that shows the same alone), and an id that left the list is removed. One
 * pass over the new list and one over the ids it held.
 */
export class RecordSync {
  private ids = new Set<string>()
  private readonly target: { upsert(r: ResourceRecord): void; remove(id: string): void }

  constructor(target: { upsert(r: ResourceRecord): void; remove(id: string): void }) { this.target = target }

  sync(list: readonly ResourceRecord[]): void {
    const next = new Set<string>()
    for (const r of list) {
      next.add(r.id)
      this.target.upsert(r)
    }
    for (const id of this.ids) if (!next.has(id)) this.target.remove(id)
    this.ids = next
  }
}
