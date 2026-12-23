// The command palette's rules, pure (app/renderer/palette.ts puts them on screen): what the text in the box
// means, and how the commands are ordered and filtered for it.
//
// One box, two modes, as in VS Code: text starting with `>` is a command search; anything else goes to the default
// mode an extension registers (the quick-open extension: files in the focused pane's folder; with none, the box only
// hints at `>`). Ctrl+Shift+P opens the box with `>` already typed; the default mode's chord opens it empty.
// Deleting the `>` turns one into the other.
import type { Command } from './commands.ts'
import { clipRanges, wordFilter, type Range } from './word-filter.ts'

export type PaletteMode = 'commands' | 'default'

export const COMMAND_PREFIX = '>'

/** What the user wrote means: the mode and the query without the prefix (trimmed at the start). */
export function parsePaletteInput(text: string): { mode: PaletteMode; query: string } {
  if (text.startsWith(COMMAND_PREFIX)) return { mode: 'commands', query: text.slice(COMMAND_PREFIX.length).trimStart() }
  return { mode: 'default', query: text }
}

/** The text the box opens with for a mode. */
export function initialInput(mode: PaletteMode): string {
  return mode === 'commands' ? COMMAND_PREFIX : ''
}

export interface RankedCommand {
  command: Command
  /** "recent": in the history (shown first, last run on top); "other": the rest, alphabetical by title. */
  section: 'recent' | 'other'
  /** Highlighted ranges in the title and in the group (the match may have come through "group: title"). */
  title: Range[]
  group: Range[]
}

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base' })

/**
 * The commands for a query, in the order of VS Code's palette: the history first (most recently run on top,
 * no frequency counting), then the other commands by title. A query only filters; it never reorders. A command
 * matches by its title or by "group: title" (the way VS Code matches "Category: Label").
 */
export function rankCommands(commands: readonly Command[], query: string, recents: readonly string[]): RankedCommand[] {
  const rank = new Map(recents.map((id, i) => [id, i]))
  const q = query.trim()
  const recent: RankedCommand[] = []
  const other: RankedCommand[] = []
  for (const command of commands) {
    if (command.hideFromPalette) continue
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
    ;(isRecent ? recent : other).push({ command, section: isRecent ? 'recent' : 'other', title, group })
  }
  recent.sort((a, b) => rank.get(a.command.id)! - rank.get(b.command.id)!)
  other.sort((a, b) => collator.compare(a.command.title, b.command.title))
  return [...recent, ...other]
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
