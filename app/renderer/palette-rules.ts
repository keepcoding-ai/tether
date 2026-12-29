// The command palette's rules, pure (app/renderer/palette.ts puts them on screen): what the text in the box
// means, and how the commands are ordered and filtered for it.
//
// One box, as in VS Code: text starting with `>` is a command search; with another declared prefix (`@` agents, the core's;
// the extensions' `contributes.palettePrefixes`), that prefix's list; anything else goes to the default
// mode an extension registers (the quick-open extension: files in the focused pane's folder; with none, the box only
// hints at `>`). Ctrl+Shift+P opens the box with `>` already typed; the default mode's chord opens it empty.
// Deleting the prefix goes back to the default mode.
import type { IDisposable } from '../shared/vscode-lifecycle.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'
import type { Command } from './commands.ts'
import { clipRanges, wordFilter, type Range } from './word-filter.ts'

/** The modes the box can be opened in. */
export type PaletteMode = 'commands' | 'default'
/** The modes it can be in: those, and the list of a declared prefix. */
export type PaletteInputMode = PaletteMode | 'prefix'

export const COMMAND_PREFIX = '>'
export const AGENTS_PREFIX = '@'

/** What the user wrote means: the mode and the query without the prefix (trimmed at the start). `prefixes`: the declared ones, besides `>`. */
export function parsePaletteInput(text: string, prefixes: readonly string[] = []): { mode: PaletteMode; query: string } | { mode: 'prefix'; prefix: string; query: string } {
  if (text.startsWith(COMMAND_PREFIX)) return { mode: 'commands', query: text.slice(COMMAND_PREFIX.length).trimStart() }
  const prefix = prefixes.find(p => text.startsWith(p))
  if (prefix !== undefined) return { mode: 'prefix', prefix, query: text.slice(prefix.length).trimStart() }
  return { mode: 'default', query: text }
}

/** The text the box opens with for a mode. */
export function initialInput(mode: PaletteMode): string {
  return mode === 'commands' ? COMMAND_PREFIX : ''
}

// ---------- the prefixes ----------

/** A prefix the box knows. `extension`: the name of the extension that declares it (absent: the core's). */
export interface PalettePrefix {
  prefix: string
  /** What it lists, in the plural ("canais"). */
  name: string
  extension?: string
}

/** The core's prefix, then the ones the extensions declare, on or off. A character belongs to the first that declares it. */
export function palettePrefixes(manifests: readonly Pick<ExtensionManifest, 'displayName' | 'contributes'>[]): PalettePrefix[] {
  const out: PalettePrefix[] = [{ prefix: AGENTS_PREFIX, name: 'agentes' }]
  for (const m of manifests) {
    for (const { prefix, name } of m.contributes?.palettePrefixes ?? []) {
      if (prefix !== COMMAND_PREFIX && !out.some(p => p.prefix === prefix)) out.push({ prefix, name, extension: m.displayName })
    }
  }
  return out
}

/** The line that names the prefixes while the box is empty. */
export function prefixesHint(prefixes: readonly PalettePrefix[]): string {
  return [{ prefix: COMMAND_PREFIX, name: 'comandos' }, ...prefixes].map(p => `${p.prefix} ${p.name}`).join('  ·  ')
}

/** What the box says for a prefix nobody answers. */
export function prefixOffText(p: PalettePrefix): string {
  return p.extension === undefined ? `A lista de ${p.name} não está disponível.` : `A extensão ${p.extension} está desligada. Ligue em Extensões para ver ${p.name} aqui.`
}

/** One row of a prefix's list. */
export interface PaletteRow {
  /** Unique in the list; what `open` gets. */
  id: string
  title: string
  /** An icon name of app/renderer/icons.ts. */
  icon: string
  /** Beside the title; the typed text finds the row by it too (an agent's desk). */
  detail?: string
  /** At the right end, never searched. */
  info?: string
  /** The separator the row is under; the sections come in the order of their first row. */
  section?: string
  /** The pane that shows it: the ones visited last come first in their section. */
  paneId?: string
}

/** What a prefix of the box lists and opens (TetherUi.palette.registerPrefix). */
export interface PalettePrefixProvider {
  /** The declared character. */
  prefix: string
  /** Under the list while only the prefix is typed ("Digite o nome de um canal."). */
  placeholder: string
  /** Every row there is now, in the order of those never visited. Read when the mode is entered and at each change, not per key. */
  rows(): readonly PaletteRow[]
  /** The text when there is no row at all. */
  emptyText: string
  /** Enter or a click on a row; the box is already closed. */
  open(id: string): void | Promise<void>
  /** The rows changed: the box draws them again while it shows them. */
  onDidChange?(listener: () => void): IDisposable
}

export interface RankedRow {
  row: PaletteRow
  /** Highlighted ranges in the title and in the detail. */
  title: Range[]
  detail: Range[]
}

/**
 * The rows for a query: section by section, the panes visited last on top (`visited`, most recent first), then the others as
 * given. A query only filters, by the title or else by the detail; it never reorders.
 */
export function rankRows(rows: readonly PaletteRow[], query: string, visited: readonly string[]): RankedRow[] {
  const q = query.trim()
  const rank = new Map(visited.map((id, i) => [id, i]))
  const rankOf = (row: PaletteRow): number => (row.paneId === undefined ? undefined : rank.get(row.paneId)) ?? visited.length
  const sections = new Map<string | undefined, PaletteRow[]>()
  for (const row of rows) {
    const list = sections.get(row.section)
    if (list) list.push(row); else sections.set(row.section, [row])
  }
  return [...sections.values()].flatMap(list => list.sort((a, b) => rankOf(a) - rankOf(b))).flatMap((row): RankedRow[] => {
    if (q === '') return [{ row, title: [], detail: [] }]
    const title = wordFilter(q, row.title)
    if (title) return [{ row, title, detail: [] }]
    const detail = row.detail === undefined ? null : wordFilter(q, row.detail)
    return detail ? [{ row, title: [], detail }] : []
  })
}

/** How many visited panes are kept. */
export const VISITS_MAX = 200

/** The panes the person was in, most recent first, kept across restarts by `store`. */
export class PaneVisits {
  private ids: readonly string[] | undefined
  private readonly store: { load(): unknown; save(ids: readonly string[]): void }

  constructor(store: { load(): unknown; save(ids: readonly string[]): void }) { this.store = store }

  list(): readonly string[] {
    if (!this.ids) {
      const kept = this.store.load()
      this.ids = Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string').slice(0, VISITS_MAX) : []
    }
    return this.ids
  }

  note(id: string | undefined): void {
    if (id === undefined || this.list()[0] === id) return
    this.ids = [id, ...this.list().filter(x => x !== id)].slice(0, VISITS_MAX)
    this.store.save(this.ids)
  }
}

export interface RankedCommand {
  command: Command
  /** "recent": in the history (shown first, last run on top); "start": on the phone, what a person does there; "other": the rest, alphabetical by title. */
  section: 'recent' | 'start' | 'other'
  /** Highlighted ranges in the title and in the group (the match may have come through "group: title"). */
  title: Range[]
  group: Range[]
}

/** On the phone, after the recent ones: what a person does there, in this order. */
const PHONE_START: readonly string[] = ['issues.new', 'note.new', 'channels.open', 'channels.create', 'desk.new', 'desk.actions']
/** The PC reaches it by the pad's own button; the phone has it here too. */
const PHONE_ONLY: ReadonlySet<string> = new Set(['issues.new'])
/**
 * What only says something with a keyboard (the tab or the desk number N, the next one) or with several boards and side bars on
 * screen. The box itself is out too: it is open.
 */
const NOT_ON_PHONE = new RegExp(`^(?:${[
  'pane\\.(?:go|duplicate|split-empty)\\..+', 'pane\\.(?:next-tab|previous-tab|last|new-at-frame-edge)',
  'frame\\..+', 'group\\..+', 'panel-pad\\..+',
  'desk\\.(?:go\\..+|next|previous|builder|edge-.+)',
  'sidebar\\..+', 'pad\\.(?:move-to-other-side|reset-location)',
  'keybindings\\..+', 'palette\\.show', 'markdown\\.preview\\.side',
].join('|')})$`)

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base' })

/**
 * The commands for a query, in the order of VS Code's palette: the history first (most recently run on top,
 * no frequency counting), then the other commands by title. A query only filters; it never reorders. A command
 * matches by its title or by "group: title" (the way VS Code matches "Category: Label").
 */
export function rankCommands(commands: readonly Command[], query: string, recents: readonly string[], phone = false): RankedCommand[] {
  const rank = new Map(recents.map((id, i) => [id, i]))
  const q = query.trim()
  const recent: RankedCommand[] = []
  const start: RankedCommand[] = []
  const other: RankedCommand[] = []
  for (const command of commands) {
    if (command.hideFromPalette || (phone ? NOT_ON_PHONE.test(command.id) : PHONE_ONLY.has(command.id))) continue
    let title: Range[] = [], group: Range[] = []
    if (q !== '') {
      const direct = wordFilter(q, command.title)
      if (direct) title = direct
      else {
        if (!command.group) continue
        const whole = `${command.group}: ${command.title}`
        const via = wordFilter(q, whole)
        if (!via) continue
        group = clipRanges(via, 0, command.group.length)
        title = clipRanges(via, command.group.length + 2, whole.length)
      }
    }
    const isRecent = rank.has(command.id)
    const section = isRecent ? 'recent' : phone && PHONE_START.includes(command.id) ? 'start' : 'other'
    ;({ recent, start, other })[section].push({ command, section, title, group })
  }
  recent.sort((a, b) => rank.get(a.command.id)! - rank.get(b.command.id)!)
  other.sort((a, b) => collator.compare(a.command.title, b.command.title))
  start.sort((a, b) => PHONE_START.indexOf(a.command.id) - PHONE_START.indexOf(b.command.id))
  return [...recent, ...start, ...other]
}

/** While the later part of a file search is still being read, the box asks again this often. */
export const MORE_POLL_MS = 400

/**
 * Which row is selected after the list was redrawn. A new text starts at the first row. For the same text the row the
 * person had (identified by its file, not by its place) stays selected; when that file is gone the same place is kept,
 * clamped. In the first part's poll a selection never moved by key stays on the first row; in a redraw from `more` the
 * highlighted row always stays by its file (the rows above may be replaced by better matches under the person's Enter).
 */
export function selectionAfterRedraw(o: { files: readonly string[]; sameText: boolean; moved: boolean; part?: 'first' | 'more'; prevFile: string | undefined; prevIndex: number }): number {
  const n = o.files.length
  if (n === 0 || !o.sameText) return 0
  if (o.part !== 'more' && !o.moved) return 0
  if (o.prevFile === undefined) return 0
  const at = o.files.indexOf(o.prevFile)
  if (at >= 0) return at
  return Math.min(Math.max(o.prevIndex, 0), n - 1)
}

/** What the flow needs of one answer: the box draws it; `more` asks for the later part (the whole list again). */
export interface FlowAnswer<S> {
  pending: boolean
  more?(): Promise<S | null>
}

export interface FilesFlowHost<S extends FlowAnswer<S>> {
  search(text: string): Promise<S | null>
  /** The box is still open, in the mode this flow serves, with this text in the field. */
  current(text: string): boolean
  /** The box is still open in this mode (any text). */
  alive(): boolean
  /** `part`: the first answer (and its polls) or the later part from `more`. */
  draw(answer: S, sameText: boolean, part: 'first' | 'more'): void
  setMore(expected: boolean): void
  schedule(fn: () => void, ms: number): unknown
  cancel(handle: unknown): void
  pollMs: number
  morePollMs: number
}

/**
 * The async order of a file search (DOM-free so it can be tested): the first part is drawn and, while it is pending,
 * asked again; only after a first part that is not pending is `more` asked, and asked again while it is pending.
 * A newer run, `cancel()` or a closed box drops every step in flight; one timer at a time.
 */
export class FilesFlow<S extends FlowAnswer<S>> {
  private seq = 0
  private timer: unknown
  private lastText: string | undefined

  private readonly host: FilesFlowHost<S>

  constructor(host: FilesFlowHost<S>) { this.host = host }

  /** Next run counts as a new text (a fresh opening). */
  forget(): void { this.lastText = undefined }

  /** Drops whatever is in flight. */
  cancel(): void {
    this.seq++
    this.clearTimer()
    this.host.setMore(false)
  }

  async run(text: string): Promise<void> {
    const seq = ++this.seq
    this.clearTimer()
    this.host.setMore(true) // a later part may come; 'false' only once this text is complete
    const s = await this.host.search(text)
    if (!s || !this.fresh(seq)) return
    const sameText = this.lastText === text
    this.lastText = text
    this.host.draw(s, sameText, 'first')
    if (!s.more) this.host.setMore(false)
    if (s.pending) this.later(seq, text, this.host.pollMs, () => this.run(text))
    else if (s.more) void this.more(seq, text, s)
  }

  private async more(seq: number, text: string, first: S): Promise<void> {
    const r = await first.more!()
    if (!this.fresh(seq)) return
    if (r) this.host.draw(r, true, 'more')
    if (r?.pending) this.later(seq, text, this.host.morePollMs, () => this.more(seq, text, first))
    else this.host.setMore(false)
  }

  private fresh(seq: number): boolean {
    return seq === this.seq && this.host.alive()
  }

  private later(seq: number, text: string, ms: number, step: () => Promise<void>): void {
    this.timer = this.host.schedule(() => {
      this.timer = undefined
      if (seq === this.seq && this.host.current(text)) void step()
    }, ms)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) { this.host.cancel(this.timer); this.timer = undefined }
  }
}
