// The desk of an effort on the screen, as pure rules: what to call it (its name, or "mesa apagada" when it is gone), the line that
// says who rules it, which activity entries are the desk's, and which effort a desk shows on the Regency's tree. No DOM here.
import { USER, type ActivityEntry, type Summary } from '../rules.ts'

/** What the daemon adds to an effort or a summary that has a desk (`deskName` or `deskGone`; absent while the desk map is unknown). */
export interface DeskInfo { deskName?: string; deskGone?: boolean }

/** The word for a desk that no longer exists. */
export const DESK_GONE_TEXT = 'mesa apagada'
/** The word for an effort with no desk. */
export const NO_DESK_TEXT = 'sem mesa'

/** How a desk reads on the screen: its words, whether it is gone, and the id the tooltip keeps. */
export interface DeskView { text: string; gone: boolean; id: string }

/**
 * The desk of an effort as it reads now. The tether's live desks (`known`, id → name) are the truth; the daemon's own words
 * (`deskName`, `deskGone`) stand while the live list is not there. With neither, the id is all there is to show.
 */
export function deskView(e: { desk?: string } & DeskInfo, known: ReadonlyMap<string, string>): DeskView | undefined {
  const id = e.desk
  if (!id) return undefined
  // With the live list in hand it alone decides: the daemon's words come with a read that may be older than the desk's closing.
  if (known.size > 0) {
    const name = known.get(id)
    return name !== undefined ? { text: name, gone: false, id } : { text: DESK_GONE_TEXT, gone: true, id }
  }
  if (e.deskGone === true) return { text: DESK_GONE_TEXT, gone: true, id }
  return { text: e.deskName ?? id, gone: false, id }
}

/** The small line under the Mesa property: who rules the desk because of the effort. */
export const DESK_RULE_TEXT = 'o dono da frente manda nesta mesa'

/** The value of the selector's "new desk" option: never a desk id (ids are `desk-N`). */
export const NEW_DESK_VALUE = '__new-desk__'
/** The words of that option. */
export const NEW_DESK_TEXT = 'Nova mesa para esta frente'

/**
 * Whether a refusal of `set` says the daemon does not know the desk (yet): a desk just made in the app reaches the daemon's map
 * a moment later, so the `set` that follows its creation tries again for a short while.
 */
export const isUnknownDeskRefusal = (message: string): boolean => /nenhuma mesa tem o id ou o nome/.test(message)
/** The tries and the wait between them (ms) for that case. */
export const NEW_DESK_RETRY = { tries: 25, waitMs: 120 } as const

/** The name of the desk made for an effort: its title (trimmed), or its id when the title is empty. */
export const newDeskName = (e: { title?: string; id: string }): string => e.title?.trim() || e.id

/**
 * The options of the property's selector: "Sem mesa" first, then the desks that exist (a gone desk is not offered), then, when
 * the host can make a desk (`canCreate`), "Nova mesa para este effort".
 */
export function deskOptions(known: readonly { id: string; name: string }[], canCreate = false): { value: string; text: string }[] {
  return [{ value: '', text: 'Sem mesa' }, ...known.map(d => ({ value: d.id, text: d.name })), ...(canCreate ? [{ value: NEW_DESK_VALUE, text: NEW_DESK_TEXT }] : [])]
}

/** The author the daemon uses for what it tells on its own. */
const DAEMON_NAME = 'tether'
const DESK_NOTE = /^(a posse da mesa |a mesa |o dono da mesa )/

/** The `field` of the change entry the daemon writes about the ownership of a desk. */
export const DESK_OWNER_FIELD = 'desk-owner'

/**
 * Whether an entry is what the daemon wrote about the ownership of a desk: a change with `field: 'desk-owner'`.
 * Legacy: entries written before that field existed are notes by the tether, recognised by the prefix of their text;
 * that fallback only keeps the old log lines drawn as they were.
 */
export const isDeskEntry = (e: Pick<ActivityEntry, 'kind' | 'by' | 'byName' | 'text'> & { field?: string }): boolean =>
  (e.kind === 'change' && e.field === DESK_OWNER_FIELD) ||
  (e.kind === 'note' && e.by === USER && e.byName === DAEMON_NAME && DESK_NOTE.test(e.text ?? ''))

/** The effort a desk shows on the tree: the one touched last among those that sit on it. */
export function lastOfDesk<T extends Pick<Summary, 'desk' | 'updated'>>(efforts: readonly T[], deskId: string): T | undefined {
  let best: T | undefined
  for (const e of efforts) if (e.desk === deskId && (best === undefined || e.updated > best.updated)) best = e
  return best
}
