// The pad "Browser" on the agent-resources mold (app/renderer/resource-pad.ts): the adapter over the tabs' lifecycle (R1:
// closed-history.ts behind main's channels) and the records the pad pushes into the mold. An open tab is an `active` record
// (its id `open:<tabId>`, so it never meets a closed entry's id), a closed entry a `closed` one (its own id: the tab's id, which
// closing keeps), a reserved entry a `deleted` one (the reserve's). The management (manage: what is in use, what is abandoned, the
// row's actions) is declared here too, over the record's `sig`. No DOM: the unit tests run these as they are.
import type { PadCounts, ResourceAdapter, ResourceRecord, RowAction, UseRules } from '../../app/renderer/resource-pad-rules.ts'
import { CLOSE_ACTION } from '../../app/renderer/resource-pad-rules.ts'
import type { ResourceCounts } from '../../app/shared/resource-life.ts'
import type { LeaseShow } from '../../app/shared/resource-lease.ts'
import { type ClosedTab, closedByText, entryClock, isReserved } from './closed-rules.ts'
import { ACTION_FRESH_MS, hostOf, type LastAction, lastActionText, type PadTab, padWhere, shortAddress } from './pad-rules.ts'
import { isPersonOwned } from './tab-rules.ts'
import { askBadge } from './pad-requests.ts'

/** The pad's words for the lifecycle: "3 abertas · 12 fechadas · 4 na reserva". */
export const BROWSER_WORDS = {
  active: ['aberta', 'abertas'],
  closed: ['fechada', 'fechadas'],
  reserved: ['na reserva', 'na reserva'],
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

/** What a record says of its use to the management: the pad writes it in `sig`, the two predicates read it. */
export const USE_SIG = 'use'
export const ABANDONED_SIG = 'abandoned'

/** The deadline of an agent tab's lease as the row shows it (the sliding window moved by the last use seen), if it has one. */
export function leaseDeadline(s: LeaseShow, usedAt?: number): number | undefined {
  const last = Math.max(s.lastUseAt, usedAt ?? 0)
  const idleEnd = s.idleMs !== undefined ? last + s.idleMs : undefined
  return idleEnd === undefined ? s.until : s.until === undefined ? idleEnd : Math.min(idleEnd, s.until)
}

/**
 * An open tab as the mold shows it. `seenAt`: when the pad first knew the tab; the row's time is the later of that and the agent's
 * last action (the time the value column shows). Detail, in one line: the domain, what the agent is doing ("digitando em
 * github.com", "pausada", "com você": nothing while it is idle, on the person's own tabs, or when the owner ended, whose group says
 * it), the lease ("até 15:40 · prorrogada 1×", "sem prazo"; the person's own tabs have none) and, off the Browser desk, where it
 * lives. Value: the request badge ("login", "pede ajuda", a page's dialog) or, without one, the time (the mold's default).
 * The management reads `sig`: `use` while an agent acts on the tab now (it holds it, unpaused, alive, with a fresh action), `abandoned` when its owner
 * ended or its lease ran out and the person does not hold it; the person's own tabs are neither.
 */
export function openRecord(t: PadTab, i: {
  seenAt: number; ownerName: string; ended: boolean; action?: LastAction; now: number; where?: string
  /** The lease's words ("até 15:40 · prorrogada 1×", "sem prazo"); the person's own tabs have none. */
  lease?: string
  /** The lease ran out (main closes the tab at its next sweep). */
  leaseExpired?: boolean
  /** Main has the tab (a pane back from layout.json has none until it is shown): an agent cannot be using one that is not loaded. */
  loaded?: boolean
  /** The page's favicon; the tab she has in front (`current`); a page dialog waiting for her on the tab. */
  icon?: string; current?: boolean; dialog?: boolean
}): ResourceRecord {
  const own = isPersonOwned(t.ownerSlotId)
  const address = shortAddress(t.url)
  const asked = askBadge({ ...(t.ask ? { ask: t.ask } : {}), ...(i.dialog ? { dialog: { message: '' } } : {}) })
  const badge = asked || (t.asking ? 'pede ajuda' : '')
  let doing = ''
  if (!badge && !own) {
    if (t.control === 'user') doing = 'com você'
    else if (!i.ended) {
      const s = lastActionText({ control: t.control, asking: false, expired: t.expired, ended: false, name: i.ownerName, url: t.url, ...(i.action ? { action: i.action } : {}), now: i.now })
      if (s !== 'sem ação agora') doing = s
    }
  }
  const fresh = !!i.action && i.now - i.action.at <= ACTION_FRESH_MS
  const using = !own && !i.ended && t.control === 'agent' && i.loaded !== false && fresh
  const abandoned = !own && t.control !== 'user' && (i.ended || i.leaseExpired === true)
  const sig = using ? USE_SIG : abandoned ? ABANDONED_SIG : ''
  const sub = [hostOf(t.url) || address, doing, i.lease, i.where ? padWhere(i.where) : ''].filter(Boolean).join(' · ')
  return {
    id: openRecordId(t.tabId), owner: t.ownerSlotId, state: 'active', title: t.title || address || 'Guia',
    sub, at: Math.max(i.seenAt, i.action?.at ?? 0),
    ...(badge ? { badge } : {}), ...(sig ? { sig } : {}), ...(i.icon ? { icon: i.icon } : {}), ...(i.current ? { current: true } : {}),
  }
}

/** The two predicates of the management over an open record (the mold's UseRules). */
export const BROWSER_USE: UseRules = { inUse: r => r.sig === USE_SIG, abandoned: r => r.sig === ABANDONED_SIG }

/** 👁 Espiar: the tab shown where it lives, changing nothing. The red "Fechar" is the mold's; "Reabrir" is its ↺ in the Fechados. */
export const PEEK_ID = 'browser.peek'
export const PEEK_ACTION: RowAction = { id: PEEK_ID, slot: 'own', icon: 'eye', tip: 'Espiar' }
/** An open tab's bar, in the mold's order (red, own); what does not fit goes to the ⋯, which is the tab's own menu. */
export const BROWSER_ROW_ACTIONS: readonly RowAction[] = [CLOSE_ACTION, PEEK_ACTION]

/** What the adapter needs of the renderer to close and reopen tabs (panes and main's channels; fakes in the units). */
export interface BrowserTabOps {
  /** Closes these open tabs (their panes and main's live ones) and answers once main has them in the closed history; how many. */
  closeTabs(tabIds: readonly string[]): Promise<number>
  /** Opens a closed tab again, held by the person; the new tab's id, undefined when the entry was not there. */
  reopen(closedId: string): Promise<string | undefined>
}

/** How many reopened ids the adapter remembers (the undo of a "Reabrir" closes the tab that came back, not the old entry). */
const REOPENED_MAX = 50

/**
 * The mold's adapter over the tabs' lifecycle. `openCount`: the open tabs the pad knows (its panes, loaded or not), which the
 * header counts as active in place of main's live tabs (a pane back from layout.json has no live tab until shown). `ops`: with
 * it the mold offers Fechar, Limpar and Desfazer (a closed entry keeps its tab's id, so Desfazer reopens `open:<tabId>`).
 */
export function browserAdapter(svc: BrowserResourceService, openCount?: () => number, ops?: BrowserTabOps): ResourceAdapter {
  const reopenedAs = new Map<string, string>()
  const adapter: ResourceAdapter = {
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
  if (!ops) return adapter
  adapter.close = async (_owner, ids) => {
    // An id of a record, or of a closed entry the pad just reopened (the undo of a "Reabrir").
    const tabIds = ids.map(id => tabIdOfRecord(id) ?? reopenedAs.get(id)).filter((x): x is string => !!x)
    return tabIds.length ? ops.closeTabs(tabIds) : 0
  }
  adapter.reopen = async (_owner, ids) => {
    let n = 0
    for (const id of ids) {
      const closedId = tabIdOfRecord(id) ?? id
      const back = await ops.reopen(closedId)
      if (!back) continue
      n++
      reopenedAs.set(closedId, back)
      if (reopenedAs.size > REOPENED_MAX) reopenedAs.delete(reopenedAs.keys().next().value!)
    }
    return n
  }
  return adapter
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
