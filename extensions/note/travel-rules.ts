// The notes that travel between the person's machines (#84), without the disk: which files of "Minhas notas" go, what each is called
// here, and what the screens and the note's own band are told. Pure, for the three halves.
import type { SecretKind } from '../../app/shared/records/secret-rules.ts'
import { numberedName } from '../../app/shared/records/names.ts'

/** Files a system or an editor leaves in any folder. */
const LITTER = /^(?:desktop\.ini|thumbs\.db|~\$.*)$/i
/** Whether a file of the folder goes: `name` is its path inside it, with '/'. What the content or a name of secret holds back is told, not here. */
export const travels = (name: string): boolean => !/(?:^|\/)\./.test(name) && !/\.tmp$/i.test(name) && !LITTER.test(baseOf(name))

export const baseOf = (name: string): string => name.slice(name.lastIndexOf('/') + 1)
const inBase = (name: string, change: (base: string) => string): string => name.slice(0, name.lastIndexOf('/') + 1) + change(baseOf(name))

/** Two names with the same key cannot be two files on every disk. */
export const nameKey = (name: string): string => name.normalize('NFC').toLowerCase()

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i
const partOnDisk = (part: string): string => part
  // eslint-disable-next-line no-control-regex
  .replace(/[\x00-\x1f<>:"|?*\\]/g, '_').replace(/[. ]+$/, (end) => '_'.repeat(end.length)).replace(/^\./, '_').replace(RESERVED, (word) => `${word}_`)
/** A name that came from another machine as this disk takes it: always inside the folder, never one that does not travel, and the same name whenever it can be. */
export function diskPath(name: string): string {
  const path = name.split('/').filter((part) => part !== '').map(partOnDisk).join('/') || '_'
  return travels(path) ? path : `${path}_`
}

/** The name for the disk, numbered while `taken`. */
export function freePath(name: string, taken: (path: string) => boolean): string {
  const path = diskPath(name)
  for (let n = 1; ; n++) {
    const next = inBase(path, (base) => numberedName(base, n))
    if (!taken(next)) return next
  }
}

const two = (n: number): string => String(n).padStart(2, '0')
const OTHER = / \(outra versão, \d\d-\d\d \d\dh\d\d\)/
/** "viagem/Roteiro.md" -> "viagem/Roteiro (outra versão, 26-12 14h02).md". */
export const otherVersionOf = (name: string, at: Date): string => inBase(name, (base) => {
  const plain = base.replace(OTHER, '')
  const dot = plain.lastIndexOf('.')
  const end = dot > 0 ? dot : plain.length
  return `${plain.slice(0, end)} (outra versão, ${two(at.getDate())}-${two(at.getMonth() + 1)} ${two(at.getHours())}h${two(at.getMinutes())})${plain.slice(end)}`
})

/** More than this many notes, and more than half of them, gone at once: she is asked before any is taken as removed. */
export const GONE_AT_ONCE = 5
export const tooManyGone = (gone: number, of: number): boolean => gone > GONE_AT_ONCE && gone * 2 > of

// ---- what is told ------------------------------------------------------------------------------

export interface NoteRef { id: string; /** Its path inside the folder, as it is on this disk. */ name: string; /** Absolute. */ path: string }
/** One of two versions; `hash` is of the text it had at the last look, so that an act over it can tell a newer one. */
export interface VersionRef extends NoteRef { hash: string }
export type HeldKind = SecretKind | 'nome-de-segredo'
export interface HeldFinding { id: string; kind: HeldKind; /** A sure one always stays: nothing she says makes it go. */ sure: boolean }
export interface HeldNote extends NoteRef {
  /** Why, for her to read after "ela"; never what was found. */
  why: string
  findings: HeldFinding[]
  /** She was not asked yet, or something new was found since. False: it stays because she said so. */
  asks: boolean
}
export interface NotesTravel {
  kind: 'notes'
  /** `ask`: the one setting is on and she did not say "levar" for the notes. `off` too when this tether has no synced folder. */
  state: 'off' | 'ask' | 'on'
  /** "Minhas notas", absolute. */
  folder: string
  /** That folder is not the usual one, and so does not travel. */
  elsewhere: boolean
  /** How many files of it can go, when it was asked for; none while `off`, or with the folder away. */
  total?: number
  /** Notes being sent for the first time, now. */
  sending?: { done: number; total: number }
  held: HeldNote[]
  /** Notes that changed on two machines: both are in the folder. `note` has the name, `other` is the version put beside it. */
  conflicts: { note: VersionRef; other: VersionRef }[]
  /** Notes that are not in the folder any more and nobody said were removed; nothing is done to them on any machine until she says. */
  gone?: { why: 'folder' | 'many'; count: number; /** The first ones. */ names: string[] }
  /** What could not be carried, and is tried again. */
  failed: { name?: string; why: string }[]
  /** Lists are cut at this many; the counts are whole. */
  counts: { held: number; conflicts: number; failed: number }
  /** How many files the mirror wrote in the folder since it began: it changes when notes arrive, or a removal does. */
  brought?: number
  /** The end of the last pass that went through. */
  at?: string
}
export const SHOWN = 200

/** What the band of the note at `path` says; none for most. `same`: whether two paths are the same file. */
export type NoteBand =
  | { kind: 'versions'; note: VersionRef; other: VersionRef }
  | { kind: 'held'; note: HeldNote; canGo: boolean }
export function bandOf(t: NotesTravel | undefined, path: string, same: (a: string, b: string) => boolean): NoteBand | undefined {
  if (t?.state !== 'on') return undefined
  for (const c of t.conflicts) {
    if (same(c.note.path, path)) return { kind: 'versions', note: c.note, other: c.other }
    if (same(c.other.path, path)) return { kind: 'versions', note: c.other, other: c.note }
  }
  const note = t.held.find((h) => h.asks && same(h.path, path))
  return note && { kind: 'held', note, canGo: note.findings.length > 0 && note.findings.every((f) => !f.sure) }
}
