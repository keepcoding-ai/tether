// The screen as text: the pure part. `XtermTerminal` is the slice of @xterm/headless the reader uses (the vendored package is
// not typechecked: it is imported by path at the first read), and `readText` turns a fed terminal into a ScreenText.

/** What the reader uses of a buffer line and of the terminal (structural: the vendored package has no types here). */
export interface XtermCell {
  getChars(): string
  isDim(): number
  isFgDefault(): number
  isFgPalette(): number
  isFgRGB(): number
  getFgColor(): number
}
export interface XtermLine { isWrapped: boolean; translateToString(trimRight?: boolean): string; getCell?(x: number, cell?: XtermCell): XtermCell | undefined }
export interface XtermBuffer { readonly baseY: number; readonly length: number; getLine(y: number): XtermLine | undefined }
export interface XtermTerminal {
  readonly rows: number
  readonly cols: number
  readonly buffer: { readonly active: XtermBuffer }
  write(data: string, callback?: () => void): void
  resize(cols: number, rows: number): void
  dispose(): void
}
export interface XtermModule {
  Terminal: new (options: { cols: number; rows: number; scrollback: number; allowProposedApi: boolean }) => XtermTerminal
}

export interface ScreenText {
  /** The screen now: the rows from baseY to baseY+rows, the wrapped ones (isWrapped) joined into one line. */
  screen: string[]
  /** The history: the rows from 0 to baseY, wrapped rows joined. */
  history: string[]
  cols: number
  rows: number
  /** The offset read up to: the `since` of the next read. */
  end: number
  /**
   * Parallel to `screen`: true for a line of an input box (starting with a prompt mark or indented) whose text after the mark is all
   * faint or gray, i.e. a suggestion the agent shows, not text typed. Style is read only for those lines, on demand.
   */
  ghost?: boolean[]
  /**
   * The screen one line per row, as the person sees it, when `screen` joined wrapped rows (else `screen` is already that), and
   * its `ghost`. A program that lays its own rows out and fills them to the last column (Claude's box) gets the next row marked
   * wrapped by the terminal: joined, its rules stick to the rows under them.
   */
  rowText?: string[]
  rowGhost?: boolean[]
}

/** The first column of a box row's text: the mark and the space after it (the rows below are indented two columns too). */
const TEXT_COL = 2
const isBoxRow = (text: string): boolean => /^(?:[❯›]|  \S)/.test(text)

/** A gray the agents use for a suggestion: the bright-black of the palette, the gray ramp, or an RGB whose channels are near and mid. */
function isGray(c: XtermCell): boolean {
  if (c.isFgPalette()) { const n = c.getFgColor(); return n === 8 || n === 7 || (n >= 232 && n <= 255) || n === 59 || n === 102 || n === 145 }
  if (c.isFgRGB()) {
    const v = c.getFgColor()
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255
    return Math.max(r, g, b) - Math.min(r, g, b) <= 12 && r >= 60 && r <= 200
  }
  return false
}

/** Whether the row has text after the mark and all of it is faint or gray (a line without cell access is never ghost). */
function isGhostRow(line: XtermLine, cols: number): boolean {
  if (!line.getCell) return false
  let cell: XtermCell | undefined
  let seen = false
  for (let x = TEXT_COL; x < cols; x++) {
    cell = line.getCell(x, cell)
    if (!cell) break
    const ch = cell.getChars()
    if (ch === '' || ch === ' ' || ch === ' ') continue
    if (!cell.isDim() && !isGray(cell)) return false
    seen = true
  }
  return seen
}

/** The lines of rows [from, to): a wrapped row is glued to the line before it, and a row that continues on the next one keeps its trailing blanks. */
function linesOf(buf: XtermBuffer, from: number, to: number, join: boolean, cols?: number, ghost?: boolean[]): string[] {
  const out: string[] = []
  for (let i = from; i < to; i++) {
    const line = buf.getLine(i)
    if (!line) continue
    const continues = join && buf.getLine(i + 1)?.isWrapped === true
    const text = line.translateToString(!continues)
    const glue = join && line.isWrapped && out.length > 0
    if (glue) out[out.length - 1] += text
    else out.push(text)
    if (ghost && cols !== undefined) {
      if (glue) ghost[ghost.length - 1] = ghost[ghost.length - 1]! && isGhostRow(line, cols)
      else ghost.push(isBoxRow(text) && isGhostRow(line, cols))
    }
  }
  return out
}

/**
 * The text of a terminal that has been fed: the screen now and the history (of the active buffer; the alternate one has none).
 * `joinWrapped` false gives one line per row of the screen, as a person sees it.
 */
export function readText(term: XtermTerminal, end: number, joinWrapped = true): ScreenText {
  const buf = term.buffer.active
  const ghost: boolean[] = []
  const screen = linesOf(buf, buf.baseY, buf.baseY + term.rows, joinWrapped, term.cols, ghost)
  const text: ScreenText = { screen, ghost, history: linesOf(buf, 0, buf.baseY, joinWrapped), cols: term.cols, rows: term.rows, end }
  if (!joinWrapped) return text
  const rowGhost: boolean[] = []
  return { ...text, rowText: linesOf(buf, buf.baseY, buf.baseY + term.rows, false, term.cols, rowGhost), rowGhost }
}

/** The screen as the probes recorded it: lines joined by a line feed, the trailing whitespace of the whole cut. */
export function screenString(text: ScreenText): string {
  return text.screen.join('\n').trimEnd()
}

/** The history as one string, the same way. */
export function historyString(text: ScreenText): string {
  return text.history.join('\n').trimEnd()
}
