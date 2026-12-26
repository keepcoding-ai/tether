// The pure rule of the two own pads ("Issue da guia", "Issue da mesa"): which issue a view shows, what the person's pick keeps per view
// (it goes in layout.json). No DOM, no ui, no zod: the caller hands in the summaries and the facts.
import type { Summary } from '../schema.ts'
import { ownerHere } from '../away-rules.ts'
import { issueTitled, OWN_PAD } from '../words.ts'

/** The part of a summary the rule reads. */
export type PadIssue = Pick<Summary, 'id' | 'number' | 'stage' | 'owner' | 'away' | 'desk' | 'updated' | 'pause'>

/** What a view saved: nothing (follow the rule), a chosen issue id, or emptied (the person took it out; stays empty until a pick). */
export type OwnPick = { kind: 'chosen'; id: string } | { kind: 'emptied' } | undefined

/** Open = not closed and not hibernated (a hibernated issue is out of the pads; a suspended one stays). */
export const isOpenForPad = (s: PadIssue): boolean => s.stage !== 'closed' && s.pause?.kind !== 'hibernated'

/** Reads a saved value of unknown shape; anything that is not one of the two known forms is "nothing saved". */
export function parseOwnPick(raw: unknown): OwnPick {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as { kind?: unknown; id?: unknown }
  if (r.kind === 'emptied') return { kind: 'emptied' }
  if (r.kind === 'chosen' && typeof r.id === 'string' && r.id !== '') return { kind: 'chosen', id: r.id }
  return undefined
}

/** The most recently moved first: `updated` is an ISO instant (compared as a time); a tie goes to the higher issue number. */
function movedLast(list: readonly PadIssue[]): PadIssue | undefined {
  let best: PadIssue | undefined
  for (const s of list) {
    if (!best) { best = s; continue }
    const a = Date.parse(s.updated), b = Date.parse(best.updated)
    if (a > b || (a === b && s.number > best.number)) best = s
  }
  return best
}

/** "Issue da guia": among the agent's open issues, the one doing (several: the moved last), else the one impeded and not at rest, else the moved last. No agent: none. */
export function ruleForPanel(issues: readonly PadIssue[], agent: string | undefined): PadIssue | undefined {
  if (!agent) return undefined
  const mine = issues.filter((s) => ownerHere(s) === agent && isOpenForPad(s))
  const doing = mine.filter((s) => s.stage === 'doing')
  if (doing.length > 0) return movedLast(doing)
  const impeded = mine.filter((s) => s.stage === 'impeded' && s.pause === undefined)
  return movedLast(impeded.length > 0 ? impeded : mine)
}

/**
 * "Issue da mesa": in the desk's open issues, the one the desk's owner owns (several: the moved last); none of those and exactly one
 * open issue in the desk: that one; else none. `deskOwner` undefined = unknown, so only the one-issue fallback applies.
 */
export function ruleForDesk(issues: readonly PadIssue[], desk: string | undefined, deskOwner: string | undefined): PadIssue | undefined {
  if (!desk) return undefined
  const here = issues.filter((s) => s.desk === desk && isOpenForPad(s))
  const owned = deskOwner ? here.filter((s) => ownerHere(s) === deskOwner) : []
  if (owned.length > 0) return movedLast(owned)
  return here.length === 1 ? here[0] : undefined
}

/** What a view shows: the pick wins (a chosen issue that is gone or closed falls back to the rule; emptied stays empty). */
export function shownIssue(pick: OwnPick, issues: readonly PadIssue[], byRule: () => PadIssue | undefined): PadIssue | undefined {
  if (pick?.kind === 'emptied') return undefined
  if (pick?.kind === 'chosen') {
    const s = issues.find((i) => i.id === pick.id)
    if (s && isOpenForPad(s)) return s
  }
  return byRule()
}

/** The ⋯ rows of an own pad. The ids are stable: a person pins them (layout.json), so they never change. */
export const OWN_ROW = { pick: 'issues.own-pick', openTab: 'issues.own-open-tab', remove: 'issues.own-remove' } as const
export type OwnAct = keyof typeof OWN_ROW
export interface OwnRow { act: OwnAct; id: string; label: string; icon: string }

/** Which rows the ⋯ shows: the pick always; opening and taking out only when there is an issue to act on. */
export function ownMenu(hasIssue: boolean): OwnRow[] {
  const rows: OwnRow[] = [{ act: 'pick', id: OWN_ROW.pick, label: OWN_PAD.pick, icon: 'flag' }]
  if (hasIssue) rows.push({ act: 'openTab', id: OWN_ROW.openTab, label: OWN_PAD.openTab, icon: 'arrow-square-out' }, { act: 'remove', id: OWN_ROW.remove, label: OWN_PAD.remove, icon: 'x' })
  return rows
}

/** Stable ids of the issue's own ⋯ rows that put it in a pad (a person pins them). */
export const PUT_ROW = { menu: 'issues.put-in-pad', tab: 'issues.put-tab-pad', desk: 'issues.put-desk-pad' } as const

export interface PutRow { id: string; icon: string; label: string; run(): void; disabled?: boolean; children?: PutRow[] }

/**
 * "Pôr na prancheta ▸": a row per pad. A row with no panel (or desk) to put it in is shown disabled, not left out: the person sees
 * the pad exists and why it does not answer now.
 */
export function putRows(can: (kind: 'panel' | 'desk') => boolean, put: (kind: 'panel' | 'desk') => void): PutRow {
  const child = (kind: 'panel' | 'desk', id: string, label: string): PutRow => ({ id, icon: 'clipboard-text', label, run: () => { put(kind) }, ...(can(kind) ? {} : { disabled: true }) })
  return { id: PUT_ROW.menu, icon: 'clipboard-text', label: OWN_PAD.putIn, run: () => {}, children: [child('panel', PUT_ROW.tab, OWN_PAD.putTab), child('desk', PUT_ROW.desk, OWN_PAD.putDesk)] }
}

type PickIssue = PadIssue & Pick<Summary, 'title' | 'ownerName'>

/** The rows of "Qual issue fica aqui?": the issues not paused (suspended and hibernated stay out, and closed), the moved last first; title and the owner's mark (initial and hue). */
export function ownPickItems(issues: readonly PickIssue[], hueOf: (slot: string) => number = () => 0): { value: string; label: string; letter: string; hue: number; icon: string }[] {
  return issues.filter((s) => isOpenForPad(s) && s.pause === undefined)
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated) || b.number - a.number)
    .map((s) => ({ value: s.id, label: issueTitled(s), letter: (s.ownerName ?? '').trim().charAt(0).toUpperCase() || '?', hue: s.owner ? hueOf(s.owner) : 0, icon: 'flag' }))
}
