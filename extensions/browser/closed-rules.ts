// The history of closed tabs ("Fechadas" in the pad Guias): every agent's tab that closes (by its agent, by the person, by the
// clean-up of an ended agent's tabs, or because its agent ended) is kept with its owner, title, address, when and by whom, so
// the person (and the agent, WebClosedTabs) can open the address again. Closing is safe because of it. An agent may also
// DELETE a tab (WebDeleteTab, the lifecycle of app/shared/resource-life.ts): the entry stays in the person's reserve
// (`deletedAt`), out of the agent's sight, until she restores it, empties the reserve or it expires.
//   - an address that carried a credential (tab-rules.ts `storableUrl`, the same rule as layout.json) never enters: the entry
//     is not kept at all, since its only use is to open the address again;
//   - expiry is the shared retention (`resources.retentionDays`), counted from when the entry entered its state (closed,
//     deleted or restored): applied at start and on a coarse timer (ClosedHistory.purge), never by a timer per item; at most
//     CLOSED_HISTORY_MAX entries are kept, the oldest go first (a safety ceiling, whatever the retention);
//   - on disk: `<home>/browser/closed-tabs.json` ({ v: 1, items: [...] }, newest first), written in one move with owner-only
//     mode inside the owner-only folder. Addresses never go to the log.
// The pure rules (no node import: the renderer bundle uses them too); `ClosedHistory` (closed-history.ts) is the file around them.
import { isExpired } from '../../app/shared/resource-life.ts'
import { PERSON_NAME } from './rules.ts'
import { cleanTitle, isId, isPersonOwned, storableUrl } from './tab-rules.ts'

/** The ceiling of kept entries, whatever the expiry. */
export const CLOSED_HISTORY_MAX = 500

/** Who closed the tab: its agent (WebCloseTab), the person, the clean-up of an ended agent's tabs, or the agent's end. */
export type ClosedBy = 'agent' | 'user' | 'cleanup' | 'ended'
const BY: readonly ClosedBy[] = ['agent', 'user', 'cleanup', 'ended']

export interface ClosedTab {
  /** The entry's own id (the closed tab's id: a tab closes once). */
  id: string
  ownerSlotId: string
  /** The owner's name when the tab closed (the agent may be gone when the person reads the list). */
  ownerName: string
  title: string
  url: string
  closedAt: number
  by: ClosedBy
  /** Deleted by its agent (WebDeleteTab): in the person's reserve since then. */
  deletedAt?: number
  /** Taken back from the reserve by the person: closed again since then. */
  restoredAt?: number
}

/** When the entry entered the state it is in: deleted, restored from the reserve, or closed. Expiry counts from here. */
export const entryClock = (it: Pick<ClosedTab, 'closedAt' | 'deletedAt' | 'restoredAt'>): number => it.deletedAt ?? it.restoredAt ?? it.closedAt

/** Whether the entry is in the person's reserve (deleted by its agent). */
export const isReserved = (it: Pick<ClosedTab, 'deletedAt'>): boolean => it.deletedAt !== undefined

/**
 * The entry for a tab that closed, or undefined when it is not kept: an address that is not a web address (the blank page, a
 * tab that never loaded) or that carried a credential, or ids that are not ids.
 */
export function closedEntryOf(f: { tabId: unknown; ownerSlotId: unknown; ownerName?: unknown; title?: unknown; url: unknown; closedAt: number; by: ClosedBy }): ClosedTab | undefined {
  if (!isId(f.tabId) || !isId(f.ownerSlotId) || !storableUrl(f.url) || !Number.isFinite(f.closedAt)) return undefined
  // The person's own tab has no agent name to keep: it is hers, "Você".
  const ownerName = isPersonOwned(f.ownerSlotId) ? PERSON_NAME : cleanTitle(f.ownerName).slice(0, 120)
  return { id: f.tabId, ownerSlotId: f.ownerSlotId, ownerName, title: cleanTitle(f.title), url: f.url, closedAt: f.closedAt, by: f.by }
}

/** The list as kept: newest first, the expired gone (retentionMs undefined: none expires), no entry twice, at most `max`. */
export function pruneClosed(items: readonly ClosedTab[], now: number, retentionMs: number | undefined, max = CLOSED_HISTORY_MAX): ClosedTab[] {
  const seen = new Set<string>()
  const out: ClosedTab[] = []
  for (const it of [...items].sort((a, b) => b.closedAt - a.closedAt)) {
    if (retentionMs !== undefined && isExpired(entryClock(it), now, retentionMs)) continue
    if (seen.has(it.id)) continue
    seen.add(it.id)
    out.push(it)
    if (out.length >= max) break
  }
  return out
}

/** The file's content read back (anything may be there): only well-formed entries, credentials dropped again. */
export function parseClosed(raw: unknown): ClosedTab[] {
  const items = raw && typeof raw === 'object' && (raw as { v?: unknown }).v === 1 ? (raw as { items?: unknown }).items : undefined
  if (!Array.isArray(items)) return []
  const out: ClosedTab[] = []
  for (const v of items.slice(0, CLOSED_HISTORY_MAX * 2)) {
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    const by = BY.includes(o.by as ClosedBy) ? o.by as ClosedBy : 'user'
    const e = closedEntryOf({ tabId: o.id, ownerSlotId: o.ownerSlotId, ownerName: o.ownerName, title: o.title, url: o.url, closedAt: typeof o.closedAt === 'number' ? o.closedAt : NaN, by })
    if (!e) continue
    if (typeof o.deletedAt === 'number' && Number.isFinite(o.deletedAt)) e.deletedAt = o.deletedAt
    if (typeof o.restoredAt === 'number' && Number.isFinite(o.restoredAt)) e.restoredAt = o.restoredAt
    out.push(e)
  }
  return out
}

export interface ClosedGroup { slotId: string; name: string; items: ClosedTab[] }

/** The list by owner, owners in the order of their newest entry, each owner's entries newest first. */
export function closedGroups(items: readonly ClosedTab[]): ClosedGroup[] {
  const groups = new Map<string, ClosedGroup>()
  for (const it of [...items].sort((a, b) => b.closedAt - a.closedAt)) {
    const g = groups.get(it.ownerSlotId)
    if (g) g.items.push(it)
    else groups.set(it.ownerSlotId, { slotId: it.ownerSlotId, name: it.ownerName, items: [it] })
  }
  return [...groups.values()]
}

/**
 * The tabs of an agent that ended that close with it: every one but those with the person (she took it, a help request is open,
 * or one ran out and she still holds it). Those stay with her.
 */
export function tabsToCloseOnEnd<T extends { tabId: string; ownerSlotId: string }>(
  tabs: readonly T[], slotId: string, controlOf: (tabId: string) => { holder: 'agent' | 'user'; asking: boolean } | undefined,
): T[] {
  return tabs.filter(t => {
    if (t.ownerSlotId !== slotId) return false
    const c = controlOf(t.tabId)
    return !c || (c.holder !== 'user' && !c.asking)
  })
}

// ---- the texts ----

export const PAD_CLOSED = 'Fechadas'
export const PAD_REOPEN = 'Reabrir'
export const PAD_CLEAR_CLOSED = 'Limpar histórico'
const BY_TEXT: Record<ClosedBy, string> = { agent: 'fechada pelo agente', user: 'fechada por você', cleanup: 'fechada na limpeza', ended: 'agente encerrado' }
export const closedByText = (by: ClosedBy): string => BY_TEXT[by]
