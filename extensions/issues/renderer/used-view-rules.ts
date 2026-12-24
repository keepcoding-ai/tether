// What the section "Recursos" of the issue's tab says: the entries of `used` in their groups, in order, with every word its rows show.
// First what is in use (what outlived its milestone before the rest, for it is owed back), then what was left on the machine, then
// what ended well, folded in one line. Pure: no DOM, no clock (the moment comes in). It must not load zod, so it reads the entry's
// type only and keeps `endedOf` here, the same rule as `outlived` of used-rules.ts (a test holds the two together).
import type { IssueDocument, Used } from '../schema.ts'
import type { PlanView } from '../plan-walk.ts'
import { USED_KIND_NAME, USED_VIEW } from '../words.ts'
import { whenText } from './view-rules.ts'

/** The most entries that ended well shown when their line is open: the latest ones. */
export const CLEAN_SHOWN = 50

export type UsedLook = 'folder' | 'file' | 'process' | 'docker' | 'other'
export const USED_ICON = { folder: 'folder', file: 'file', process: 'pulse', docker: 'package', other: 'plug' } as const satisfies Record<UsedLook, string>

const LOOK: Readonly<Record<string, UsedLook>> = {
  folder: 'folder', pasta: 'folder', file: 'file', arquivo: 'file',
  process: 'process', processo: 'process',
  docker: 'docker', container: 'docker', conteiner: 'docker', 'docker container': 'docker', 'container docker': 'docker', 'conteiner docker': 'docker', 'container do docker': 'docker', 'conteiner do docker': 'docker',
}

/** The look of a kind, a free word: with or without accents, in Portuguese or in English. */
export function lookOf(kind: string): UsedLook {
  const key = kind.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return Object.hasOwn(LOOK, key) ? LOOK[key]! : 'other'
}

/** The name of a kind, as the icon's label: one the tab does not know is said by its own word. */
export function kindLabel(kind: string): string {
  const look = lookOf(kind)
  return look === 'other' ? kind : USED_KIND_NAME[look]
}

const isPath = (look: UsedLook): boolean => look === 'folder' || look === 'file'

/** A path as the person's system writes it: one with a drive letter takes backslashes. */
export const shownPath = (path: string): string => (/^[a-z]:\//i.test(path) ? path.replace(/\//g, '\\') : path)

/** The folder a place opens: a folder itself, a file's the one it is in; none for what is no path. */
export function folderToOpen(kind: string, where: string): string | undefined {
  const look = lookOf(kind)
  if (!isPath(look)) return undefined
  const path = shownPath(where)
  if (look === 'folder') return path
  const at = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  if (at < 0) return undefined
  // The root keeps its bar: "C:" alone is another place.
  return at === 0 || path[at - 1] === ':' ? path.slice(0, at + 1) : path.slice(0, at)
}

/** How the milestone an entry in use serves until ended: done, or gone from the plan. Undefined while it goes on. */
export function endedOf(u: Used, walk: PlanView): 'done' | 'gone' | undefined {
  if (u.state !== 'in-use' || u.until.milestone === undefined) return undefined
  const at = walk.at.get(u.until.milestone)
  if (at === undefined) return 'gone'
  return walk.nodes[at]!.state === 'done' ? 'done' : undefined
}

/** "até o fim de “M”", "até fechar a issue"; "servia até o fim de “M”" when the milestone ended. */
export function untilText(u: Used, walk: PlanView): string {
  const { milestone, words = '' } = u.until
  if (milestone === undefined) return /^até(\s|$)/i.test(words) ? `a${words.slice(1)}` : USED_VIEW.until(words)
  const at = walk.at.get(milestone)
  const text = at === undefined ? undefined : walk.nodes[at]!.item.text
  return endedOf(u, walk) === undefined ? USED_VIEW.untilEnd(text!) : USED_VIEW.servedUntil(text)
}

/** How it is undone; a folder or a file that says nothing is the tether's to remove. */
export function undoText(u: Used): string {
  const look = lookOf(u.kind)
  return u.undo ?? (look === 'folder' ? USED_VIEW.undoFolder : look === 'file' ? USED_VIEW.undoFile : '')
}

/** "Deixada para trás: <why>." with one final dot, whatever the reason ends in. */
export function leftText(u: Used): string {
  const why = (u.left ?? '').trim().replace(/[.\s]+$/, '')
  const head = lookOf(u.kind) === 'folder' ? USED_VIEW.leftFolder : USED_VIEW.leftOther
  return why === '' ? `${head}.` : `${head}: ${why}${/[!?…]$/.test(why) ? '' : '.'}`
}

/** The first letter lowered, inside a sentence; a word all in capitals ("API") stays as it is. */
export const lowerFirst = (s: string): string => {
  const [a = '', b = ''] = s
  return b !== b.toLowerCase() ? s : a.toLowerCase() + s.slice(a.length)
}

interface Row { id: string; look: UsedLook; label: string; text: string }
/** What is in use or was left. `open`: the folder its place opens. */
export interface UsedRow extends Row {
  where: string
  open?: string
  undo: string
  /** Until when, of what is in use. */
  until?: string
  /** Its milestone ended: the bold words, and who was told (absent with no owner). */
  ended?: { how: string; told?: string }
  /** Why it stayed on the machine. */
  left?: string
}
/** What ended well. `file`: the attachment it became, a name that opens while it is there. */
export interface CleanRow extends Row { done: string; file?: { name: string; there: boolean } }

export interface UsedView {
  /** The head, in two parts (the second one in the warning colour); both absent: `USED_VIEW.allClean`. */
  inUse?: string
  leftBehind?: string
  rows: UsedRow[]
  /** The line of what ended well, shut and open, its rows, and how many older ones are not among them. */
  clean?: { shut: string; open: string; rows: CleanRow[]; older: number }
}

export interface UsedInput { used: IssueDocument['used']; walk: PlanView; /** The owner's name; absent with no owner. */ owner?: string; /** The names of the attachments there now. */ files: ReadonlySet<string>; now: number }

function openRow(u: Used, p: UsedInput): UsedRow {
  const look = lookOf(u.kind)
  const open = folderToOpen(u.kind, u.where)
  const ended = endedOf(u, p.walk)
  return {
    id: u.id, look, label: kindLabel(u.kind), text: u.text, where: isPath(look) ? shownPath(u.where) : u.where, ...(open === undefined ? {} : { open }), undo: undoText(u),
    ...(u.state === 'left' ? { left: leftText(u) } : { until: untilText(u, p.walk) }),
    ...(ended ? { ended: { how: ended === 'done' ? USED_VIEW.milestoneDone : USED_VIEW.milestoneGone, ...(p.owner ? { told: USED_VIEW.told(p.owner) } : {}) } } : {}),
  }
}

function cleanRow(u: Used, p: UsedInput): CleanRow {
  const look = lookOf(u.kind)
  const file = u.state === 'kept' ? u.file : undefined
  const done = file !== undefined ? USED_VIEW.keptAs : `${u.state === 'kept' ? USED_VIEW.kept : USED_VIEW.undone[look]} ${whenText(endOf(u), p.now)}`
  return { id: u.id, look, label: kindLabel(u.kind), text: u.text, done, ...(file === undefined ? {} : { file: { name: file, there: p.files.has(file) } }) }
}

const endOf = (u: Used): string => u.endedAt ?? u.at

/** The whole section, or undefined when the issue never used anything. */
export function usedView(p: UsedInput): UsedView | undefined {
  const used = p.used ?? []
  if (used.length === 0) return undefined
  const inUse = used.filter((u) => u.state === 'in-use')
  const left = used.filter((u) => u.state === 'left')
  const well = used.filter((u) => u.state === 'clean' || u.state === 'kept').sort((a, b) => (Date.parse(endOf(a)) || 0) - (Date.parse(endOf(b)) || 0))
  const owed = inUse.filter((u) => endedOf(u, p.walk) !== undefined)
  const going = inUse.filter((u) => endedOf(u, p.walk) === undefined)
  const last = well.at(-1)
  return {
    ...(inUse.length > 0 ? { inUse: USED_VIEW.inUse(inUse.length) } : {}),
    ...(left.length > 0 ? { leftBehind: USED_VIEW.leftBehind(left.length) } : {}),
    rows: [...owed, ...going, ...left].map((u) => openRow(u, p)),
    ...(last ? { clean: {
      shut: USED_VIEW.cleanLast(well.length, lowerFirst(last.text)), open: USED_VIEW.clean(well.length),
      rows: well.slice(-CLEAN_SHOWN).map((u) => cleanRow(u, p)), older: Math.max(0, well.length - CLEAN_SHOWN),
    } } : {}),
  }
}

/** What holds the closing: the rows of what is in use, in the section's order. */
export function inUseRows(used: IssueDocument['used'], walk: PlanView): UsedRow[] {
  return usedView({ used: used?.filter((u) => u.state === 'in-use'), walk, files: new Set(), now: 0 })?.rows ?? []
}
