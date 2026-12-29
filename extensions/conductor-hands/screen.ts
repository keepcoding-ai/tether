// What the Hands' screen says (tether for agents, the hands conductor): a pure reading of the lines the headless terminal gives
// (`ScreenText.screen`); no state, no I/O. The Hands runs the same conversation component as the Soul (`ui/App.tsx` of soul-cli),
// so the permission card and the question card are the Soul's: their reading is the Soul's (`cardOf`, imported). What differs:
//   - the composer is a BANNER, not a box: `──── <agent> ──` / `❯ …` / `──────` (the Hands always runs with an agent flag).
//     The round box (`╭─╮ │ ❯ │ ╰─╯`) is still read, for a conversation with no banner;
//   - there is no trust dialog and no profile dialog; instead the host choice (`Which host do you want to connect to?`, then
//     `Which host?` and `Which agent on <origin>?`) and the bypass warning (`WARNING: Hands running in Bypass Permissions mode`,
//     options `No, go back` and `Yes, I accept`, the refusal first);
//   - the permission card may have `2. Yes, and don’t ask again for: …`, and then the No is `3.`: `cardOf` finds the No by its
//     label, never by its place.
// Every marker here comes from READING the client's source (soul-cli `ui/box-banner.ts`, `ui/entry-text.ts`, `ui/bypass-warning.ts`,
// `ui/QuestionCard.tsx`), not from a captured screen: a real capture may still change the exact text.
// A text outside those markers is `unknown`: the conductor never guesses.
import {
  BUSY, COMPOSER_BOTTOM, COMPOSER_LINE, COMPOSER_TOP, IDLE_FOOTER, RULE, SLASH_MENU, TAIL, WAITING,
  cardOf, hasAll, isBlank,
  type CardSeen, type ParsedOption,
} from '../conductor-soul/screen.ts'
import type { DetectedCard } from '../for-agents/conductor-api.ts'

export type { CardSeen, ParsedOption }
export type { Role } from '../conductor-soul/screen.ts'

export type Seen =
  | CardSeen
  | { kind: 'dialog'; dialog: 'host' | 'bypass'; card: DetectedCard; options: ParsedOption[] }
  | { kind: 'busy' | 'idle' | 'unknown' }

/** The banner's top row: a rule with the agent's name in it (` <name> `, no `@`), then a short tail. */
export const BANNER_TOP = /^\s*─{4,}\s+\S.*?\s+─{2,}\s*$/
const BANNER_LINE = /^\s*❯/

const BYPASS_DIALOG: readonly string[] = ['WARNING: Hands running in Bypass Permissions mode']
const HOST_DIALOG: readonly string[] = ['Which host do you want to connect to?']
/** The later pages of the same flow: they own the screen like the first one. */
const HOST_PAGES: readonly RegExp[] = [/Which host\?/, /Which agent on\b/]
/** A select-list row: `❯ 1  label   description` (the digit, then two spaces or more, then the label up to the next gap). */
const LIST_ROW = /^\s*(?:❯\s*)?(\d)\s{2,}(\S.*?)(?:\s{2,}\S.*)?$/
/** A bypass option, numbered or not. */
const BYPASS_ROW = /^\s*(?:❯\s*)?(?:(\d+)[.)]?\s+)?((?:No, go back|Yes, I accept)\b.*?)\s*$/

/** The first rows of the conversation's own composer, wherever it is in `tail`: the banner or the round box, with a line of input. */
function composerAt(tail: readonly string[]): number {
  for (let i = 0; i + 2 < tail.length; i++) {
    if (!COMPOSER_LINE.test(tail[i + 1]!) && !BANNER_LINE.test(tail[i + 1]!)) continue
    if (BANNER_TOP.test(tail[i]!) && RULE.test(tail[i + 2]!)) return i
    if (COMPOSER_TOP.test(tail[i]!) && COMPOSER_BOTTOM.test(tail[i + 2]!)) return i
  }
  return -1
}

function dialogOf(rows: readonly string[]): Seen | undefined {
  if (hasAll(rows, BYPASS_DIALOG)) {
    const options: ParsedOption[] = []
    for (const l of rows) {
      const m = BYPASS_ROW.exec(l)
      if (m) options.push({ n: m[1] ? Number(m[1]) : undefined, label: m[2]!.trim(), role: undefined })
    }
    // Both rows must be there: the words of the warning in a conversation's text are not the dialog.
    if (options.length < 2) return undefined
    const text = rows.filter((l) => !isBlank(l) && !RULE.test(l)).map((l) => l.trim()).join('\n')
    return { kind: 'dialog', dialog: 'bypass', card: { title: BYPASS_DIALOG[0]!, text, options: options.map((o, i) => ({ id: String(o.n ?? i + 1), label: o.label })) }, options }
  }
  const first = hasAll(rows, HOST_DIALOG)
  const page = HOST_PAGES.find((p) => rows.some((l) => p.test(l)))
  if (!first && !page) return undefined
  const options: ParsedOption[] = []
  for (const l of rows) {
    const m = LIST_ROW.exec(l)
    if (m) options.push({ n: Number(m[1]), label: m[2]!.trim(), role: undefined })
  }
  // The menu rows must be there too (a later page needs two): a question asked in a conversation's text is not the dialog.
  if (options.length < (first ? 1 : 2)) return undefined
  const title = first ? HOST_DIALOG[0]! : rows.map((l) => l.trim()).find((l) => page!.test(l)) ?? ''
  const text = rows.filter((l) => !isBlank(l) && !RULE.test(l)).map((l) => l.trim()).join('\n')
  return { kind: 'dialog', dialog: 'host', card: { title, text, options: options.map((o) => ({ id: String(o.n), label: o.label })) }, options }
}

/** What the screen shows now. `screen` is `ScreenText.screen`: the rows of the terminal as the person sees them. */
export function readHandsScreen(screen: readonly string[]): Seen {
  const rows = screen.map((l) => l.replace(/\s+$/, ''))
  let last = rows.length - 1
  while (last >= 0 && isBlank(rows[last]!)) last--
  if (last < 0) return { kind: 'unknown' }

  // Only the bottom counts: a card or a footer left in the scrollback above is history.
  const from = Math.max(0, last - TAIL + 1)
  const tail = rows.slice(from, last + 1)

  // A card is told by its waiting marker, which sits above the composer: it wins over any dialog text still in the scrollback.
  const waiting = tail.findIndex((l) => WAITING.test(l))
  if (waiting >= 0) return cardOf(rows, from + waiting) ?? { kind: 'unknown' }

  const dialog = dialogOf(rows)
  if (dialog) return dialog

  if (tail.some((l) => BUSY.test(l))) return { kind: 'busy' }
  if (tail.some((l) => SLASH_MENU.test(l))) return { kind: 'unknown' }

  // The composer: its three rows near the bottom, and no turn marker: ready for input.
  const top = composerAt(tail)
  if (top >= 0 && (tail.slice(top + 3).some((l) => IDLE_FOOTER.test(l)) || tail.length > top + 3)) return { kind: 'idle' }
  return { kind: 'unknown' }
}
