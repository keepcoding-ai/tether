// What Claude Code's screen says (tether for agents, the claude conductor): a pure reading of the lines the headless terminal
// gives (`ScreenText.screen`). Every marker below is from the sonda of 21/11 (Claude Code 2.1.330, `sonda-digitar-claude`):
//   - a card (permission, a question of the agent, a dialog) ends the screen with a footer: `Esc to cancel · Tab to amend`
//     (permission), `Enter to select · ↑/↓ to navigate · Esc to cancel` (AskUserQuestion), `Enter to confirm · Esc to cancel`
//     (the trust folder and the channels dialogs); above it the numbered options, above them a full-width rule `────`;
//   - `esc to interrupt` in the footer of the prompt box = a turn is running;
//   - `Interrupted · What should Claude do instead?` just above the prompt box = the agent was stopped;
//   - a prompt box (`❯` between two full-width rules) with none of those = idle.
// The box's text (`boxText`, sonda of 05/12, Claude Code 2.1.337): the first row starts `❯ `, every further row is indented two
// columns; the text is `cols - 4` wide (the rule is `cols` wide), word-wrapped, a word longer than that split hard. An empty box
// shows `❯` alone or the dim placeholder `❯ Try "…"`. A real newline and a wrap look alike on the screen: a continuation row is a
// wrap when its first word could not have fit on the row above, else a newline (a line whose first word could not have fit
// either reads as a wrap: the screen cannot tell them apart). The wrap is wrap-ansi's `hard` (2.1.339 at 57 columns, 08/12): a
// word longer than the row is split where it stands, or moved down first when that saves a break; so a split row is full, and
// a full row whose last word ends at the edge followed by a long word stays ambiguous (`sameLine` forgives that space).
// A named session (`/rename`, or a title Claude gives it) shows the title on the box's top rule, `───…─── title ─` (06/12): only
// the top rule takes that form; the bottom rule stays plain. The `❯` is followed by a NO-BREAK SPACE (U+00A0) on the real screen.
// A text outside those markers is `unknown`: the conductor never guesses. No state, no I/O.
import type { DetectedCard, ScreenText } from '../for-agents/conductor-api.ts'

export type Role = 'yes' | 'always' | 'no'

export interface ParsedOption {
  /** The number on the screen; undefined for an option with none (the trust dialog). */
  n: number | undefined
  label: string
  /** What a permission option means for `answer yes|always|no` (only on a permission card). */
  role: Role | undefined
}

export type Seen =
  | { kind: 'permission' | 'question' | 'dialog'; card: DetectedCard; options: ParsedOption[]; boxText?: undefined; boxCut?: undefined; unreadable?: undefined }
  | { kind: 'busy' | 'idle' | 'interrupted' | 'unknown'; boxText?: string; boxCut?: number; unreadable?: Unreadable }

/**
 * Why no prompt box was read (`boxText` undefined): `code` is the check that failed, `shape` the screen's outline with no text in it
 * (`50x29; rules@[18]; prompt@[19]; tail=…`: one char per row, R rule, P prompt, I indented, _ blank, o other). Safe to log.
 */
export interface Unreadable { code: UnreadableCode; shape: string }
export type UnreadableCode =
  /** Every row of the screen is blank. */
  | 'blank-screen'
  /** No rule on the screen at all. */
  | 'no-rule'
  /** A `❯` row, but no rule right above it. */
  | 'prompt-without-top-rule'
  /** Rules on the screen, but none with a `❯` row right under it (and none reading `↑ N more`). */
  | 'rule-without-prompt'
  /** A top rule found, but a row under it (before any rule) is neither indented nor blank. */
  | 'row-not-indented'

const RULE = /^\s*─{10,}❯?\s*$/  // a `❯` glued at the end of a rule (50x29 live screen, 09/12) is not a prompt
/** The box's top rule of a named session: the title rides near its right end (`─────… stacking-input ─`, 2.1.337, 06/12). */
const TITLED_RULE = /^\s*─{10,} \S.* ─+❯?\s*$/
const isTopRule = (l: string): boolean => RULE.test(l) || TITLED_RULE.test(l)
const OPTION = /^\s*(?:❯\s*)?(\d+)\.\s+(\S.*)$/
const FOOTER = /esc to cancel|enter to (?:select|confirm)/i
const BUSY = /esc to interrupt/i
const INTERRUPTED = /^\s*(?:⎿\s*)?Interrupted\s*·/

const PLACEHOLDER = /^Try ".*"$/

const isBlank = (l: string): boolean => l.trim() === ''

/** The columns a char takes on the screen: 2 for a wide one (CJK, fullwidth, emoji), 0 for a combining mark or a joiner, else 1. */
function charWidth(cp: number): number {
  if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0x20d0 && cp <= 0x20ff)) return 0
  const wide =
    (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0x33ff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xa000 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)
  return wide ? 2 : 1
}
/** The columns of a text on the screen (what Claude's wrap measures), not its length in UTF-16 units. */
export function displayWidth(text: string): number {
  let n = 0
  for (const c of text) n += charWidth(c.codePointAt(0)!)
  return n
}
const firstCols = (text: string): number => (text === '' ? 1 : charWidth(text.codePointAt(0)!) || 1)

function roleOf(label: string): Role | undefined {
  if (/auto[ -]mode/i.test(label)) return undefined
  if (/^Yes, and (?:don.t ask again|always allow|allow)/i.test(label)) return 'always'
  if (/^Yes\b/i.test(label)) return 'yes'
  if (/^No\b/i.test(label)) return 'no'
  return undefined
}

/** The numbered options of a card: from the last `1.` to the footer; wrapped lines join the option they continue. */
function numbered(rows: readonly string[], footer: number): { first: number; options: ParsedOption[] } | undefined {
  let first = -1
  for (let i = footer - 1; i >= 0; i--) {
    const m = OPTION.exec(rows[i]!)
    if (m && Number(m[1]) === 1) { first = i; break }
  }
  if (first < 0) return undefined
  const options: ParsedOption[] = []
  for (let i = first; i < footer; i++) {
    const row = rows[i]!
    const m = OPTION.exec(row)
    if (m) {
      options.push({ n: Number(m[1]), label: m[2]!.trim(), role: undefined })
    } else if (!isBlank(row) && !RULE.test(row) && options.length > 0) {
      const last = options[options.length - 1]!
      last.label = `${last.label} ${row.trim()}`
    }
  }
  // A list of one is not a menu; and the numbers must run 1, 2, 3...
  if (options.length < 2 || options.some((o, i) => o.n !== i + 1)) return undefined
  return { first, options }
}

/** The unnumbered options of a dialog: the block of lines right above the footer (`❯ No, exit` / `Yes, I trust this folder`). */
function plain(rows: readonly string[], footer: number): { first: number; options: ParsedOption[] } | undefined {
  let end = footer - 1
  while (end >= 0 && isBlank(rows[end]!)) end--
  let start = end
  while (start > 0 && !isBlank(rows[start - 1]!) && !RULE.test(rows[start - 1]!)) start--
  if (end < 0 || start === end) return undefined
  const options = rows.slice(start, end + 1).map((r): ParsedOption => ({ n: undefined, label: r.replace(/^\s*❯\s*/, '').trim(), role: undefined }))
  return { first: start, options }
}

function cardOf(rows: readonly string[], footer: number): Seen | undefined {
  const text = rows[footer]!
  const menu = numbered(rows, footer) ?? (/enter to confirm/i.test(text) ? plain(rows, footer) : undefined)
  if (!menu) return undefined
  let top = 0
  for (let i = menu.first - 1; i >= 0; i--) if (RULE.test(rows[i]!)) { top = i + 1; break }
  if (top === 0) top = Math.max(0, menu.first - 6)
  const lines = rows.slice(top, footer)
  while (lines.length > 0 && isBlank(lines[0]!)) lines.shift()
  while (lines.length > 0 && isBlank(lines[lines.length - 1]!)) lines.pop()
  const title = lines.find((l) => !isBlank(l))?.trim().replace(/^☐\s*/, '') ?? ''
  const options = menu.options.map((o) => ({ ...o, role: roleOf(o.label) }))
  const numberedMenu = options.every((o) => o.n !== undefined)
  const kind: 'permission' | 'question' | 'dialog' =
    /enter to select/i.test(text) && numberedMenu ? 'question'
      : /enter to confirm/i.test(text) ? 'dialog'
        : numberedMenu && options[0]!.role === 'yes' ? 'permission'
          : 'dialog'
  const shown = kind === 'permission'
    ? options.filter((o) => o.role !== undefined).map((o) => ({ id: o.role!, label: o.label }))
    : options.map((o, i) => ({ id: String(o.n ?? i + 1), label: o.label }))
  return { kind, card: { title, text: lines.join('\n'), options: shown }, options }
}

/** `cut`: the rows hidden above a box a short pane scrolled (its top rule reads `↑ N more`); `text` is then only the tail. */
interface Box { top: number; text: string; cut?: number }
const CUT_RULE = /^\s*─+ ↑ (\d+) more ─+\s*$/

/** The prompt box: its top rule and its text; `{ fail }` (the check that failed) when the rows are not a box. */
function boxOf(rows: readonly string[], last: number, ghost?: readonly boolean[]): Box | { fail: UnreadableCode } {
  // The top rule: the lowest rule whose next row is the `❯` row. Under the box may come the footer and a long list (background
  // agents, a suggestion list), so the anchor is the top, not the bottom.
  let top = -1
  let cut: number | undefined
  for (let i = last; i >= 1; i--) if (rows[i]!.startsWith('❯') && isTopRule(rows[i - 1]!)) { top = i - 1; break }
  // A short pane shows only the tail of a tall box: no `❯` row, and the top rule says how many rows are above.
  if (top < 0) {
    for (let i = last; i >= 0; i--) {
      const m = CUT_RULE.exec(rows[i]!)
      if (m) { top = i; cut = Number(m[1]); break }
    }
  }
  if (top < 0) {
    const anyRule = rows.some((r) => isTopRule(r))
    const anyPrompt = rows.some((r) => r.startsWith('❯'))
    return { fail: anyRule ? 'rule-without-prompt' : anyPrompt ? 'prompt-without-top-rule' : 'no-rule' }
  }
  // The bottom rule: the first rule under the top; every row between is the `❯` row or an indented one. A short pane cuts the
  // box at the bottom (no bottom rule, no footer): the screen ends inside the box, which then runs to the last row.
  let bottom = -1
  for (let i = top + 1; i <= last + 1; i++) {
    if (i > last) { bottom = i; break }
    const row = rows[i]!
    if (RULE.test(row)) { bottom = i; break }
    if (i === top + 1 && cut === undefined) continue
    if (!row.startsWith('  ') && !isBlank(row)) return { fail: 'row-not-indented' }
  }
  const width = displayWidth((rows[bottom] ?? rows[top]!).trim()) - 4
  const lines = rows.slice(top + 1, bottom).map((r, i) => (i === 0 ? r.replace(/^❯[  ]?/, '') : r.slice(2)))
  let text = lines[0] ?? ''
  // The columns the row above took before its text: Claude wraps like wrap-ansi with `trim: false` and trims only when it
  // draws, so the space after a full row opens the next row and takes one column there, unseen (2.1.341 at 47 columns, 09/12).
  let lead = 0
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1]!
    const line = lines[i]!
    const head = /^\S*/.exec(line)![0]
    const tail = /\S*$/.exec(prev)![0]
    const used = lead + displayWidth(prev)
    if (head !== '' && used + 1 + displayWidth(head) > width) {
      // A wrap: one word split hard is glued; a word that moved down took a space. A split fills its row to the last column
      // and its two pieces could not fit one row; a row cut short ended at a space, whatever its last word's length.
      const split = used + firstCols(head) > width && displayWidth(tail) + displayWidth(head) > width
      text += split ? line : ` ${line}`
      lead = !split && used + 1 > width ? 1 : 0
    } else {
      text += `\n${line}`
      lead = 0
    }
  }
  if (lines.length === 1 && cut === undefined && PLACEHOLDER.test(text)) text = ''
  // A suggestion Claude shows faint after the mark is not typed: every row of the box is ghost.
  if (ghost && ghost.length > 0) {
    let all = true
    for (let i = top + 1; i < bottom; i++) if (!isBlank(rows[i]!) && ghost[i] !== true) { all = false; break }
    if (all && text !== '') text = ''
  }
  return cut === undefined ? { top, text } : { top, text, cut }
}

/** The outline of the screen for a log line: size, where the rules and `❯` rows are, and a char per row of the last 12. No text. */
export function shapeOf(rows: readonly string[], cols?: number): string {
  const at = (f: (r: string) => boolean): string => `[${rows.flatMap((r, i) => (f(r) ? [i] : [])).join(',')}]`
  const cls = (r: string): string => isBlank(r) ? '_' : isTopRule(r) || CUT_RULE.test(r) ? 'R' : r.startsWith('❯') ? 'P' : r.startsWith('  ') ? 'I' : 'o'
  return `${cols ?? '?'}x${rows.length}; rules@${at((r) => isTopRule(r) || CUT_RULE.test(r))}; prompt@${at((r) => r.startsWith('❯'))}; tail=${rows.slice(-12).map(cls).join('')}`
}

/** What the screen shows now. `screen` is `ScreenText.screen`: the rows of the terminal as the person sees them; `ghost` is `ScreenText.ghost`, which
 * marks the box rows whose text is faint or gray (a suggestion, not a draft: the box then reads as empty). */
export function readClaudeScreen(screen: readonly string[], ghost?: readonly boolean[], cols?: number): Seen {
  const rows = screen.map((l) => l.replace(/\s+$/, ''))
  let last = rows.length - 1
  while (last >= 0 && isBlank(rows[last]!)) last--
  if (last < 0) return { kind: 'unknown', unreadable: { code: 'blank-screen', shape: shapeOf(rows, cols) } }

  // A card has its footer on the last line of the screen.
  if (FOOTER.test(rows[last]!)) {
    const card = cardOf(rows, last)
    if (card) return card
  }

  // The prompt box: a `❯` row (and its continuation rows) between two full-width rules, near the bottom.
  const found = boxOf(rows, last, ghost)
  const box = 'fail' in found ? undefined : found
  const unreadable = (): { unreadable: Unreadable } => ({ unreadable: { code: (found as { fail: UnreadableCode }).fail, shape: shapeOf(rows, cols) } })
  const tail = rows.slice(Math.max(0, last - 5), last + 1)
  if (tail.some((l) => BUSY.test(l))) return box ? { kind: 'busy', boxText: box.text, ...(box.cut !== undefined ? { boxCut: box.cut } : {}) } : { kind: 'busy', ...unreadable() }
  if (!box) return { kind: 'unknown', ...unreadable() }
  let above = box.top - 1
  while (above >= 0 && isBlank(rows[above]!)) above--
  if (above >= 0 && INTERRUPTED.test(rows[above]!)) return { kind: 'interrupted', boxText: box.text, ...(box.cut !== undefined ? { boxCut: box.cut } : {}) }
  return { kind: 'idle', boxText: box.text, ...(box.cut !== undefined ? { boxCut: box.cut } : {}) }
}

/**
 * What a read screen shows: the reading goes by the rows (`rowText`), not by the wrapped rows joined. Claude lays its rows out
 * and fills them to the last column, so the terminal marks the row after a full one as wrapped: joined, the top rule sticks to
 * the `❯` row and the bottom one to the footer, and no box is found (2.1.341 at 47 columns, `no-rule`, 09/12).
 */
export function readClaudeText(t: Pick<ScreenText, 'screen' | 'ghost' | 'rowText' | 'rowGhost' | 'cols'>): Seen {
  return t.rowText ? readClaudeScreen(t.rowText, t.rowGhost, t.cols) : readClaudeScreen(t.screen, t.ghost, t.cols)
}

/**
 * Whether the box shows `line` (one line, no newline): equal, or equal but for the spaces, since a full row ending a word
 * followed by a word longer than the row reads as one word split hard. A box with a newline in it never shows a line.
 */
export function sameLine(box: string | undefined, line: string, cut?: number): boolean {
  // A cut box shows only its tail: it shows the line when the tail, without whitespace, is the end of the line.
  if (cut !== undefined) {
    const seen = box?.replace(/\s/g, '') ?? ''
    return seen !== '' && line.replace(/\s/g, '').endsWith(seen)
  }
  if (box === undefined || box.includes('\n')) return false
  return box === line || box.replace(/ /g, '') === line.replace(/ /g, '')
}

/** The class of a char for a log line: what kind it is, never the char itself. */
function classOf(c: string | undefined): string {
  if (c === undefined) return 'fim'
  if (c === '\n') return 'quebra'
  if (/\s/.test(c)) return 'espaço'
  if (/[A-Za-z0-9]/.test(c)) return 'ascii'
  if (/\p{L}/u.test(c)) return 'letra'
  return (c.codePointAt(0) ?? 0) > 0x2e7f ? 'largo' : 'sinal'
}

/**
 * Which check of `sameLine` failed, and where, safe to log: positions and char classes, never the text. Undefined when the box
 * shows the line.
 */
export function echoGap(box: string | undefined, line: string, cut?: number): string | undefined {
  if (sameLine(box, line, cut)) return undefined
  if (box === undefined) return 'caixa ilegível'
  if (cut !== undefined) return `caixa cortada (${cut} linha(s) acima): o fim visível não é o fim da linha`
  const at = (xs: number[]): string => `@[${xs.slice(0, 5).join(',')}${xs.length > 5 ? ',…' : ''}]`
  const breaks = [...box].flatMap((c, i) => (c === '\n' ? [i] : []))
  if (breaks.length > 0) {
    const forSpace = breaks.filter((i) => line[i] === ' ')
    return `quebra de linha na caixa ${at(breaks)}${forSpace.length === breaks.length ? ' onde a linha tem espaço (dobra lida como quebra)' : ''}`
  }
  const first = [...box].findIndex((c, i) => c !== line[i])
  const p = first < 0 ? box.length : first
  if (box.length !== line.length) return `comprimento difere (${box.length} de ${line.length}): primeira diferença @${p} (${classOf(box[p])} por ${classOf(line[p])})`
  const diffs = [...box].flatMap((c, i) => (c !== line[i] ? [i] : []))
  return `conteúdo difere em ${diffs.length} posição(ões) ${at(diffs)}; a primeira: ${classOf(box[p])} por ${classOf(line[p])}`
}

/** Whether every fragment is on the screen, compared without whitespace or case (the rule of the core's channel confirmation). */
export function hasAll(screen: readonly string[], fragments: readonly string[]): boolean {
  const flat = screen.join('').replace(/\s+/g, '').toLowerCase()
  return fragments.every((f) => flat.includes(f.replace(/\s+/g, '').toLowerCase()))
}

/** The trust-folder dialog of a folder Claude has not met. */
export const TRUST_DIALOG: readonly string[] = ['Quick safety check', 'Yes, I trust this folder', 'Enter to confirm']
/** The trust dialog's row with the cursor on the answer that keeps Claude running. */
export const TRUST_YES_SELECTED = /^\s*❯\s*Yes, I trust this folder/

// ---- the permission mode in the footer ---------------------------------------------------------------------------------------
// Under the prompt box's bottom rule Claude shows the mode that shift+tab cycles: `⏵⏵ auto mode on (shift+tab to cycle)`,
// `⏵⏵ bypass permissions on · …`, `⏵⏵ accept edits on …`, `⏸ plan mode on …` (fixtures of 2.1.33x); the default mode shows
// none of them.

/** Claude Code's permission modes (its `--permission-mode` names). */
export type ClaudeMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'

const MODE_ROW = /^\s*(?:⏵⏵|⏸)\s*(.+?)\s+on\b/i
const MODE_NAMES: readonly [RegExp, ClaudeMode][] = [
  [/^auto mode$/i, 'auto'],
  [/^bypass permissions$/i, 'bypassPermissions'],
  [/^accept edits$/i, 'acceptEdits'],
  [/^plan mode$/i, 'plan'],
]

/**
 * The mode the footer shows, or undefined when the screen does not show the footer (no box with both its rules, or the bottom
 * rule is the last row) or names a mode not known here. A footer under the box with no mode row is the default mode.
 */
export function modeOfFooter(screen: readonly string[]): ClaudeMode | undefined {
  const rules: number[] = []
  screen.forEach((row, i) => { if (isTopRule(row) || CUT_RULE.test(row)) rules.push(i) })
  if (rules.length < 2) return undefined
  const bottom = rules[rules.length - 1]!
  const footer = screen.slice(bottom + 1)
  if (footer.length === 0) return undefined
  for (const row of footer) {
    const m = MODE_ROW.exec(row)
    if (!m) continue
    const hit = MODE_NAMES.find(([re]) => re.test(m[1]!.trim()))
    return hit?.[1]
  }
  return 'default'
}

// ---- a panel over the box -----------------------------------------------------------------------------------------------------
// A slash command may open a panel in place of the prompt box instead of doing its work: `/fast` without usage credits shows
// `↯ Fast mode`, a line of explanation, `ℹ Fast mode requires usage credits · …` and `esc to cancel` on the last row, under a rule
// of `▔` (2.1.352, 17/12). The panel is known by its footer (an `esc to …` that is not `esc to interrupt`, or `enter to …`) on
// the last rows, with no prompt box under it; its lines are the rows from the rule above the footer down to it.

const PANEL_FOOT = /\besc to (?:cancel|close|exit|go back|dismiss)\b|\benter to (?:select|confirm|continue)\b/i
const PANEL_RULE = /^\s*[▔─━═]{10,}\s*$/
/** A row of a notice inside a panel: what it says after its mark is the panel's reason. */
const NOTICE = /^\s*[ℹ⚠✗✘×!]\uFE0F?\s+(\S.*)$/u
/** The most rows a panel is read up from its footer when no rule bounds it. */
const PANEL_ROWS = 12

export interface ClaudePanel {
  /** The panel's rows that say something, trimmed, the footer left out. */
  lines: string[]
  /** What it says first that matters: its notice (`ℹ …`) without the mark, else its first line with a letter, without its mark. */
  says: string
}

/** The panel Claude shows in place of the prompt box (one row per screen row), or undefined when the screen shows none. */
export function panelOf(rows: readonly string[]): ClaudePanel | undefined {
  let last = rows.length - 1
  while (last >= 0 && rows[last]!.trim() === '') last--
  if (last < 0) return undefined
  // The footer is the last row or the one above it (a hint may follow it).
  let foot = -1
  for (let i = last; i >= Math.max(0, last - 1); i--) if (PANEL_FOOT.test(rows[i]!)) { foot = i; break }
  if (foot < 0) return undefined
  // A prompt box under the footer is not a panel's: the footer belongs to something else.
  if (rows.slice(foot + 1).some((r) => r.startsWith('❯'))) return undefined
  let top = foot - 1
  while (top >= 0 && foot - top <= PANEL_ROWS && !PANEL_RULE.test(rows[top]!)) top--
  const lines = rows.slice(top + 1, foot).map((r) => r.trim()).filter((r) => r !== '' && !PANEL_RULE.test(r))
  if (lines.some((r) => r.startsWith('❯') && !/^❯\s*\d+\./.test(r))) return undefined
  const notice = lines.map((r) => NOTICE.exec(r)?.[1]).find((r) => r !== undefined)
  const first = lines.find((r) => /\p{L}/u.test(r))?.replace(/^[^\p{L}\p{N}]+/u, '')
  return { lines, says: (notice ?? first ?? '').trim() }
}
