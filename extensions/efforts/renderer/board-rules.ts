// The Kanban's and the List's rules by tier, pure. No DOM. The tier comes from the pane's width (`tierOf` of the Regency's ruler).
import type { Tier } from '../../regency/renderer/layout-rules.ts'
import { isStatus, STATUSES, type Status } from '../rules.ts'
import type { Column } from './workbench-rules.ts'

/** The Kanban draws one column at a time, with a tab per state, only on the narrowest tier. */
export const kanbanUsesTabs = (tier: Tier): boolean => tier === 'mobile'

/** The state tab that is open: the remembered one when it is valid, else the first column with someone, else the first. */
export function activeTab(columns: readonly Pick<Column, 'status' | 'filtered' | 'total'>[], remembered: unknown): Status {
  if (isStatus(remembered)) return remembered
  return (columns.find(c => c.filtered > 0) ?? columns.find(c => c.total > 0) ?? columns[0])?.status ?? STATUSES[0]
}

export type ListColumn = 'title' | 'status' | 'owner' | 'decision' | 'now' | 'labels' | 'desk' | 'updated'

/** The columns each tier lists, in order. Mobile has no table: each row is a card with title, state, owner and decision. */
export const LIST_COLUMNS: Record<Tier, readonly ListColumn[]> = {
  mobile: ['title', 'status', 'owner', 'decision'],
  tablet: ['title', 'status', 'owner', 'decision'],
  desktop: ['title', 'status', 'owner', 'decision', 'labels', 'desk', 'updated'],
  wide: ['title', 'status', 'owner', 'decision', 'now', 'labels', 'desk', 'updated'],
}
