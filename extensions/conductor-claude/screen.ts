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
// In the middle of a turn a command's question or panel is drawn ABOVE the box (2.1.352, 17/12), which stays visible and empty under
// it, and `esc to interrupt` leaves the footer: `panelAbove` finds it by its own rule (full width, from column 0), its key-hint
// footer and the box's rules right below; what an agent writes is indented, so it never draws that rule.
// A request is a card when it is a closed list (a key or the arrows pick one option and that answers it); a picker, a form or a
// notice is a card with no options and a `view`: its rows as drawn and the keys its footer names. Two requests of the first run
// have no rule and no esc (theme, login): `firstRun` takes them only on a screen with nothing of a conversation on it.
// A text outside those markers is `unknown`: the conductor never guesses. No state, no I/O.
import type { DetectedCard, ScreenText, ViewKey } from '../for-agents/conductor-api.ts'

export type Role = 'yes' | 'session' | 'always' | 'no'

export interface ParsedOption {
  /** The number on the screen; undefined for an option with none (the trust dialog). */
  n: number | undefined
  label: string
  /** What a permission option means for `answer yes|session|always|no` (only on a permission card). */
  role: Role | undefined
}

export type Seen =
  | { kind: 'permission' | 'question' | 'dialog'; card: DetectedCard; options: ParsedOption[]; /** The options are picked with the arrows and Enter: the index of the one the cursor is on. */ marked?: number; boxText?: undefined; boxCut?: undefined; unreadable?: undefined }
  | { kind: 'busy' | 'idle' | 'interrupted' | 'unknown'; boxText?: string; boxCut?: number; unreadable?: Unreadable; /** `unknown` only: the part of the screen under the last full rule, when there is one. */ region?: string[] }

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

/** The row of the turn running: `✻ Swooping… (3s · ↓ 124 tokens)`. Once it ends the row reads `✻ Worked for 3s`, with no `…`. */
const SPINNER = /^[·✢✳✶✻✽*] \S.*…(?: \(|\s*$)/
/** A row of the conversation itself: what the agent said or did (`●`), or what was typed (`❯ text`, not a menu's cursor). */
const TALK = /^(?:●|❯[ \u00a0]+(?!\d+\.\s)\S)/

// A card's or panel's footer is a line of key hints, `<key> to <do> · … · esc to cancel`; a narrow pane wraps it in rows.
const FOOT_HINT = /^\S+(?: \S+)? to \S/
const FOOT_ESC = /^esc to (?:cancel|close|exit|go back|dismiss)$/i
const FOOT_ROWS = 3
interface Foot { start: number; text: string }
const hintsOf = (text: string): string[] => text.split(' · ').map((p) => p.trim())
/** A part of the footer that is no key: the name of the file an editor key opens, cut at its start or under the home (`~…`). */
const FOOT_FILE = /^(?:…|~(?=[…\\/]))\S+$/
/** The hints that leave a closed list one: they move in it, choose, or leave it; any other key does something of its own. */
const CLOSED_HINT = /^(?:esc|(?:↑\/↓|[↑↓]) to navigate|←\/→ to switch|enter to (?:select|confirm|continue)|tab to amend|shift\+tab|ctrl\+)/i
/** The row a list hangs under its option to say what a key does there; not part of the label. */
const KEY_ROW = /^(?:shift|ctrl|alt)\+\S+(?: \S)? to \S/i

/** The key-hint footer ending at row `last`, with the rows it wrapped in joined; undefined when the row is not one. */
function footAt(rows: readonly string[], last: number): Foot | undefined {
  let text = ''
  let found: Foot | undefined
  for (let i = last; i >= 0 && i > last - FOOT_ROWS; i--) {
    const row = rows[i]!
    if (isBlank(row) || OPTION.test(row)) break
    text = text === '' ? row.trim() : `${row.trim()} ${text}`
    const hints = hintsOf(text)
    if (hints.every((p) => FOOT_HINT.test(p) || FOOT_FILE.test(p)) && hints.some((p) => FOOT_ESC.test(p))) found = { start: i, text }
  }
  return found
}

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
  if (/^Yes, and switch to accept edits/i.test(label)) return 'session'
  if (/^Yes, and (?:don.t ask again|always allow|allow)/i.test(label)) return 'always'
  if (/^Yes\b/i.test(label)) return 'yes'
  if (/^No\b/i.test(label)) return 'no'
  return undefined
}

/** The row `next` goes on with `prev`: its first word could not have fit there, `width` columns wide. */
function wraps(prev: string, next: string, width: number): boolean {
  return displayWidth(prev) + 1 + displayWidth(/^\S*/.exec(next.trim())![0]) > width - 2
}

interface Menu { first: number; options: ParsedOption[]; marked?: number }

/** The numbered options of a card: from the last `1.` to the footer; wrapped lines and descriptions join the option they continue. */
function numbered(rows: readonly string[], footer: number, width: number): Menu | undefined {
  let first = -1
  for (let i = footer - 1; i >= 0; i--) {
    const m = OPTION.exec(rows[i]!)
    if (m && Number(m[1]) === 1) { first = i; break }
  }
  if (first < 0) return undefined
  // The conversation goes on under that list: it is something the agent wrote, not the menu of this footer.
  if (rows.slice(first + 1, footer).some((r) => TALK.test(r))) return undefined
  const options: ParsedOption[] = []
  let marked: number | undefined
  for (let i = first; i < footer; i++) {
    const row = rows[i]!
    const m = OPTION.exec(row)
    if (m) {
      if (/^\s*❯/.test(row)) marked = options.length
      options.push({ n: Number(m[1]), label: m[2]!.trim(), role: undefined })
    } else if (!isBlank(row) && !RULE.test(row) && options.length > 0 && !KEY_ROW.test(row.trim())) {
      const last = options[options.length - 1]!
      const more = row.trim()
      // A description that only repeats the label says nothing.
      if (more.toLowerCase() === last.label.toLowerCase()) continue
      last.label = `${last.label}${wraps(rows[i - 1]!, row, width) ? ' ' : ' · '}${more}`
    }
  }
  // A list of one is not a menu; and the numbers must run 1, 2, 3...
  if (options.length < 2 || options.some((o, i) => o.n !== i + 1)) return undefined
  return { first, options, ...(marked !== undefined ? { marked } : {}) }
}

/** The unnumbered options in the rows `start` to `end`, one of them marked; a row that could not fit in the one above goes on with it. */
function plainIn(rows: readonly string[], start: number, end: number, width: number): Menu | undefined {
  const options: ParsedOption[] = []
  let marked: number | undefined
  for (let i = start; i <= end; i++) {
    const row = rows[i]!
    const label = row.replace(/^\s*❯\s*/, '').replace(/^\s*[✓✔]\s+/, '').trim()
    if (/^\s*❯/.test(row)) {
      if (marked !== undefined) return undefined
      marked = options.length
    } else if (options.length > 0 && wraps(rows[i - 1]!, row, width)) {
      options[options.length - 1]!.label += ` ${label}`
      continue
    }
    options.push({ n: undefined, label, role: undefined })
  }
  return options.length < 2 || marked === undefined ? undefined : { first: start, options, marked }
}

/** The unnumbered options of a dialog: the block of lines right above the footer (`❯ No, exit` / `Yes, I trust this folder`). */
function plain(rows: readonly string[], footer: number, width: number): Menu | undefined {
  let end = footer - 1
  while (end >= 0 && isBlank(rows[end]!)) end--
  let start = end
  while (start > 0 && !isBlank(rows[start - 1]!) && !RULE.test(rows[start - 1]!)) start--
  return end < 0 ? undefined : plainIn(rows, start, end, width)
}

const unmark = (row: string): string => row.replace(/^(\s*)❯/, '$1 ')
/** The words a request shows first: the cells a row lays apart (a hint at its right end, tabs) are not part of it. */
const headOf = (line: string | undefined): string => (line ?? '').trim().replace(/^☐\s*/, '').split(/\s{2,}/)[0]!.trim()

function trimBlank(rows: readonly string[]): string[] {
  let a = 0
  let b = rows.length
  while (a < b && isBlank(rows[a]!)) a++
  while (b > a && isBlank(rows[b - 1]!)) b--
  return rows.slice(a, b)
}

type CardSeen = Extract<Seen, { card: unknown }>

/**
 * The row a request's own rows start at: under the nearest rule above row `from`, or the top of a pane too short to show one.
 * Undefined when the conversation is there instead, or the prompt box: a `❯` at column 0 right under the rule is a box cut at
 * the bottom, whatever the draft in it looks like.
 */
function topOf(rows: readonly string[], from: number): number | undefined {
  let i = from
  for (; i >= 0 && !ASK_RULE.test(rows[i]!); i--) if (CUT_RULE.test(rows[i]!) || TITLED_RULE.test(rows[i]!) || TALK.test(rows[i]!)) return undefined
  return rows[i + 1]!.startsWith('❯') ? undefined : i + 1
}

/**
 * The request whose footer starts at row `footer` (`text`: the footer's words, its rows joined) as a closed list. Undefined: none
 * is there, or choosing is not all it takes (a checkbox, a field, a key of its own).
 */
function cardOf(rows: readonly string[], footer: number, text: string, width: number): CardSeen | undefined {
  if (/enter to submit/i.test(text) || !hintsOf(text).every((p) => CLOSED_HINT.test(p) || FOOT_FILE.test(p))) return undefined
  const menu = numbered(rows, footer, width) ?? (/enter to (?:confirm|continue)/i.test(text) ? plain(rows, footer, width) : undefined)
  if (!menu || menu.options.some((o) => /^\[.\] /.test(o.label))) return undefined
  const top = topOf(rows, menu.first - 1)
  if (top === undefined) return undefined
  const lines = trimBlank(rows.slice(top, footer)).map(unmark)
  const options = menu.options.map((o) => ({ ...o, role: roleOf(o.label) }))
  const numberedMenu = options.every((o) => o.n !== undefined)
  const asksLeave = numberedMenu && options[0]!.role === 'yes'
  const kind: 'permission' | 'question' | 'dialog' =
    /enter to select/i.test(text) && numberedMenu ? 'question'
      : /enter to confirm/i.test(text) ? (asksLeave && options.some((o) => o.role === 'always') ? 'permission' : 'dialog')
        : asksLeave ? 'permission'
          : 'dialog'
  // A permission's option goes by its role, where it has one to itself; any other by its number.
  const taken = new Set<string>()
  const shown = options.map((o, i) => {
    const id = kind === 'permission' && o.role !== undefined && !taken.has(o.role) ? o.role : String(o.n ?? i + 1)
    taken.add(id)
    return { id, label: o.label }
  })
  return { kind, card: { title: titleOf(lines, rows.slice(top, menu.first)), text: lines.join('\n'), options: shown }, options, ...(numberedMenu ? {} : { marked: menu.marked! }) }
}

/** The title of a request: its first row; for the agent's own questions (`Ask · Fruit`, a row of tabs) the question under it. */
function titleOf(lines: readonly string[], before: readonly string[]): string {
  const head = headOf(lines.find((l) => !isBlank(l)))
  if (!/^Ask\b/.test(head)) return head
  const asked = before.filter((l) => !isBlank(l)).slice(1)
  return asked.length === 0 || asked.some((l) => /:\s{2,}/.test(l)) ? head : asked.map((l) => l.trim()).join(' ')
}

const KEY_NAMES: Readonly<Record<string, readonly string[]>> = {
  '↑/↓': ['up', 'down'], '←/→': ['left', 'right'], '↑': ['up'], '↓': ['down'], '←': ['left'], '→': ['right'],
  enter: ['enter'], esc: ['esc'], tab: ['tab'], space: ['space'], backspace: ['backspace'],
}

/** The keys a footer names, with what it says they do: the ones with a name of the contract's, and the single characters. */
function keysOf(text: string): ViewKey[] {
  const out: ViewKey[] = []
  for (const hint of hintsOf(text)) {
    const m = /^(\S+) to (\S.*)$/.exec(hint)
    if (!m) continue
    for (const key of KEY_NAMES[m[1]!.toLowerCase()] ?? (/^[!-~]$/.test(m[1]!) ? [m[1]!] : [])) out.push({ key, does: m[2]! })
  }
  return out
}

/**
 * A request answered with keys (a picker, a form, a notice): its rows as they are drawn, down to the end of its footer at row
 * `last`. Every one is indented: at column 0 is the conversation.
 */
function viewOf(rows: readonly string[], foot: Foot, last: number): CardSeen | undefined {
  const top = topOf(rows, foot.start - 1)
  if (top === undefined || rows.slice(top, last + 1).some((r) => !isBlank(r) && !r.startsWith(' ')) || rows.slice(top, foot.start).every(isBlank)) return undefined
  const lines = trimBlank(rows.slice(top, foot.start))
  const shown = trimBlank(rows.slice(top, last + 1))
  const indent = Math.min(...shown.filter((r) => !isBlank(r)).map((r) => r.length - r.trimStart().length))
  const title = headOf(lines.find((l) => /\p{L}/u.test(l)))
  return {
    kind: 'dialog',
    card: {
      title: title.replace(/^[^\p{L}\p{N}]+/u, ''),
      text: lines.map(unmark).join('\n'), options: [],
      view: { rows: shown.map((r) => r.slice(indent)), keys: keysOf(foot.text) },
    },
    options: [],
  }
}

/**
 * A request whose footer has a rule, titled or not, as the last row right under it (a named session draws the box's top rule
 * there): that rule is no part of the request, which is read as if it were not there. Strict, since that row may also be the top of
 * a box not drawn yet: the footer is a whole one and the request stands under a rule of its own.
 */
function underRule(rows: readonly string[], last: number, width: number): CardSeen | undefined {
  if (last < 1 || !isTopRule(rows[last]!)) return undefined
  const above = rows.slice(0, last)
  const foot = footAt(above, last - 1)
  if (!foot || !topOf(above, foot.start - 1)) return undefined
  return cardOf(above, foot.start, foot.text, width) ?? viewOf(above, foot, last - 1)
}

/**
 * The requests of the first run, before any conversation: the theme (unnumbered, a key footer with no esc, a sample of code
 * between the list and the footer) and the login (numbered, with no footer). Both stand on a screen with no rule, no prompt box and
 * nothing of a conversation, under a title; the list is the only place with a cursor.
 */
function firstRun(rows: readonly string[], last: number, width: number): CardSeen | undefined {
  if (rows.some((r) => isTopRule(r) || CUT_RULE.test(r) || /^[●❯]|^\s*⎿/.test(r) || SPINNER.test(r))) return undefined
  const at = rows.findIndex((r) => /^ {1,4}❯ +\S/.test(r))
  if (at < 0 || rows.slice(at + 1).some((r) => /^\s*❯/.test(r))) return undefined
  let start = at
  while (start > 0 && !isBlank(rows[start - 1]!)) start--
  let end = at
  while (end < last && !isBlank(rows[end + 1]!)) end++
  const hints = hintsOf(rows[last]!.trim())
  const menu = OPTION.test(rows[at]!)
    ? (end === last ? numbered(rows.slice(0, end + 1), end + 1, width) : undefined)
    : (end < last && hints.every((p) => FOOT_HINT.test(p)) && hints.some((p) => /^enter to (?:continue|confirm|select)$/i.test(p)) ? plainIn(rows, start, end, width) : undefined)
  if (!menu || menu.first !== start || menu.marked === undefined) return undefined
  let head = start - 1
  while (head >= 0 && isBlank(rows[head]!)) head--
  if (head < 0) return undefined
  while (head > 0 && !isBlank(rows[head - 1]!)) head--
  const lines = trimBlank(rows.slice(head, end + 1)).map(unmark)
  return {
    kind: 'dialog',
    card: { title: headOf(lines[0]).replace(/:$/, ''), text: lines.join('\n'), options: menu.options.map((o, i) => ({ id: String(i + 1), label: o.label })) },
    options: menu.options, marked: menu.marked,
  }
}

/** `cut`: the rows hidden above a box a short pane scrolled (its top rule reads `↑ N more`); `text` is then only the tail. */
interface Box { top: number; text: string; cut?: number; /** Its bottom rule, when the screen shows it. */ bottom?: number }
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
  return { top, text, ...(cut !== undefined ? { cut } : {}), ...(bottom <= last ? { bottom } : {}) }
}

const FULL_RULE = /^[▔─]{10,}$/
/** The rule over a request in place of the box: from column 0 (one an agent writes is indented). */
const ASK_RULE = /^[▔─]{10,}❯?$/
/** The most rows read up from a panel's footer to its rule, and from that rule to the row of the turn. */
const PANEL_MAX_ROWS = 40

/**
 * The question or panel Claude draws above the prompt box in the middle of a turn: `top` is its rule, `foot` its footer. Strict,
 * because the rows above the box are the conversation: the box is whole, its top rule is right under the footer, and a
 * rule of the box's own width from column 0 closes the rows above, all of them indented.
 */
function panelAbove(rows: readonly string[], box: Box): { top: number; foot: Foot } | undefined {
  if (box.cut !== undefined || box.bottom === undefined) return undefined
  const width = displayWidth(rows[box.bottom]!.replace(/❯?\s*$/, ''))
  let last = box.top - 1
  while (last >= 0 && isBlank(rows[last]!)) last--
  const foot = last >= 0 ? footAt(rows, last) : undefined
  if (!foot) return undefined
  for (let i = foot.start - 1; i >= 0 && foot.start - i <= PANEL_MAX_ROWS; i--) {
    const row = rows[i]!.replace(/\s+$/, '')
    if (FULL_RULE.test(row) && displayWidth(row) === width) return { top: i, foot }
    if (!isBlank(row) && !row.startsWith('  ')) return undefined
  }
  return undefined
}

/** A turn runs: its spinner is the first row of the conversation above row `top` (the rows between are its own details). */
function turnAbove(rows: readonly string[], top: number): boolean {
  for (let i = top - 1; i >= 0 && top - i <= PANEL_MAX_ROWS; i--) {
    const row = rows[i]!
    if (isBlank(row) || row.startsWith('  ')) continue
    return SPINNER.test(row)
  }
  return false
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

  // A card has its footer on the last line of the screen (the last lines, wrapped in a narrow pane).
  const width = cols ?? Math.max(...rows.map(displayWidth))
  const foot = footAt(rows, last)
  const loose = foot ?? (FOOTER.test(rows[last]!) ? { start: last, text: rows[last]!.trim() } : undefined)
  const asked = (loose ? cardOf(rows, loose.start, loose.text, width) : undefined) ?? (foot ? viewOf(rows, foot, last) : undefined) ?? underRule(rows, last, width) ?? firstRun(rows, last, width)
  if (asked) return asked

  // The prompt box: a `❯` row (and its continuation rows) between two full-width rules, near the bottom.
  const found = boxOf(rows, last, ghost)
  const box = 'fail' in found ? undefined : found
  const unreadable = (): { unreadable: Unreadable } => ({ unreadable: { code: (found as { fail: UnreadableCode }).fail, shape: shapeOf(rows, cols) } })
  // A command's question or panel above the box, in the middle of a turn: it has the keyboard, not the box.
  const above = box ? panelAbove(rows, box) : undefined
  if (above) {
    const end = box!.top
    const region = rows.slice(above.top, end)
    region[0] = '─'.repeat(10)
    const foot = { start: above.foot.start - above.top, text: above.foot.text }
    const card = cardOf(region, foot.start, foot.text, width) ?? viewOf(region, foot, region.length - 1)
    if (card) return turnAbove(rows, above.top) ? { ...card, card: { ...card.card, busy: true } } : card
  }
  const tail = rows.slice(Math.max(0, last - 5), last + 1)
  if (tail.some((l) => BUSY.test(l))) return box ? { kind: 'busy', boxText: box.text, ...(box.cut !== undefined ? { boxCut: box.cut } : {}) } : { kind: 'busy', ...unreadable() }
  if (!box) {
    let top = last
    while (top >= 0 && !FULL_RULE.test(rows[top]!)) top--
    const region = top < 0 ? [] : trimBlank(rows.slice(top + 1))
    if (region.length > 0 && region.every((r) => isBlank(r) || r.startsWith(' '))) return { kind: 'unknown', ...unreadable(), region }
    // The box is gone for a moment (a redraw) and the row of the turn is still the last thing of the conversation.
    return { kind: turnAbove(rows, last + 1) ? 'busy' : 'unknown', ...unreadable() }
  }
  let prev = box.top - 1
  while (prev >= 0 && isBlank(rows[prev]!)) prev--
  if (prev >= 0 && INTERRUPTED.test(rows[prev]!)) return { kind: 'interrupted', boxText: box.text, ...(box.cut !== undefined ? { boxCut: box.cut } : {}) }
  // A command in the box takes `esc to interrupt` out of the footer while the turn still runs (2.1.352, 17/12).
  const running = box.text !== '' && turnAbove(rows, box.top)
  return { kind: running ? 'busy' : 'idle', boxText: box.text, ...(box.cut !== undefined ? { boxCut: box.cut } : {}) }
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
  // 2.1.352 names the default mode too; before it showed no mode row.
  [/^manual mode$/i, 'default'],
]

/** The rows under the prompt box (its footer), or undefined when the screen does not show a box with both its rules and a row under it. */
export function footerRows(screen: readonly string[]): readonly string[] | undefined {
  const rules: number[] = []
  screen.forEach((row, i) => { if (isTopRule(row) || CUT_RULE.test(row)) rules.push(i) })
  if (rules.length < 2) return undefined
  const footer = screen.slice(rules[rules.length - 1]! + 1)
  return footer.length === 0 ? undefined : footer
}

/**
 * The mode the footer shows, or undefined when the screen does not show the footer (no box with both its rules, or the bottom
 * rule is the last row) or names a mode not known here. A footer under the box with no mode row is the default mode.
 */
export function modeOfFooter(screen: readonly string[]): ClaudeMode | undefined {
  const footer = footerRows(screen)
  if (!footer) return undefined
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
// the last rows, with no prompt box under it; its lines are the rows from the rule above the footer down to it. In the middle of
// a turn it is drawn above the box instead (`panelAbove`).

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
  /** It asks for a choice (options, or a key besides esc in its footer); without one it is a notice, and esc is all it takes. */
  choice: boolean
  /** Drawn above the prompt box, in the middle of a turn: with it gone, esc would interrupt the turn. */
  over: boolean
}

function panelFrom(rows: readonly string[], top: number, foot: Foot, over: boolean): ClaudePanel {
  const body = rows.slice(top + 1, foot.start).filter((r) => !isBlank(r) && !PANEL_RULE.test(r))
  const lines = body.map((r) => r.trim())
  const indent = (r: string): number => r.length - r.trimStart().length
  const at = body.findIndex((r) => NOTICE.test(r))
  let notice = at < 0 ? undefined : NOTICE.exec(body[at]!)![1]!
  // A narrow pane wraps the notice: the rows that go on with it are indented past its mark.
  for (let i = at + 1; notice !== undefined && i < body.length && indent(body[i]!) > indent(body[at]!); i++) notice += ` ${lines[i]!}`
  const first = lines.find((r) => /\p{L}/u.test(r))?.replace(/^[^\p{L}\p{N}]+/u, '')
  const choice = !hintsOf(foot.text).every((p) => FOOT_ESC.test(p)) || lines.filter((r) => OPTION.test(r)).length > 1
  return { lines, says: (notice ?? first ?? '').trim(), choice, over }
}

/** The panel Claude shows in place of the prompt box, or above it mid-turn (one row per screen row); undefined when there is none. */
export function panelOf(screen: readonly string[]): ClaudePanel | undefined {
  const rows = screen.map((r) => r.replace(/\s+$/, ''))
  let last = rows.length - 1
  while (last >= 0 && rows[last] === '') last--
  if (last < 0) return undefined
  const box = boxOf(rows, last)
  const above = 'fail' in box ? undefined : panelAbove(rows, box)
  if (above) return panelFrom(rows, above.top, above.foot, true)
  // The footer is the last row (or the last rows, wrapped) or the one above it (a hint may follow it).
  let foot: Foot | undefined
  for (let i = last; i >= Math.max(0, last - 1) && !foot; i--) foot = footAt(rows, i) ?? (PANEL_FOOT.test(rows[i]!) ? { start: i, text: rows[i]!.trim() } : undefined)
  if (!foot) return undefined
  // A prompt box under the footer is not a panel's: the footer belongs to something else.
  if (rows.slice(foot.start + 1).some((r) => r.startsWith('❯'))) return undefined
  let top = foot.start - 1
  while (top >= 0 && foot.start - top <= PANEL_MAX_ROWS && !PANEL_RULE.test(rows[top]!)) top--
  if (top < 0 || !PANEL_RULE.test(rows[top]!)) top = Math.max(-1, foot.start - PANEL_ROWS - 1)
  const panel = panelFrom(rows, top, foot, false)
  if (panel.lines.some((r) => r.startsWith('❯') && !/^❯\s*\d+\./.test(r))) return undefined
  return panel
}
