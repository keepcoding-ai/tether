// Agent CLI kit, piece 4: how the tether learns a turn ended and how it types into the pane, for a CLI declared in one line.
//   - turnByReport():  the CLI reports its own turns (hooks, a notify program, a plugin writing `turn` events): the screen
//                      heuristics stay off, as Claude's (attention idle:false, bel:false);
//   - turnByScreen():  no hooks at all: Enter followed by output marks the turn busy and output going quiet marks it done,
//                      a bare BEL is "waiting for you" (attention idle:true, bel:true, src/daemon/attention.ts), as codex,
//                      soul and hands. Also usable next to a partial report (codex: notify ends turns, nothing starts them).
// Both bring the typing: text, a wait, Enter (several lines go as a bracketed paste). The wait is per CLI: Claude and soul
// submit at 150 ms, Codex 0.169 takes text and Enter under ~170 ms apart as one paste and needs more (door/typing.ts).
import type { AttentionOptions } from '../../daemon/attention.ts'
import { DEFAULT_ENTER_DELAY_MS, ENTER, PASTE_END, PASTE_START, type Typing, type TypingChunk } from '../../daemon/door/typing.ts'
import type { AgentContribution } from '../registry.ts'

export interface CliTypingOptions {
  /** Wait between a single line and its Enter (default 150 ms, the core's). */
  enterDelayMs?: number
  /** Wait between a bracketed paste and its Enter (default: `enterDelayMs`). */
  pasteEnterDelayMs?: number
  /** The bytes the terminal must receive for a text (codex on Windows: key events); default the text itself. */
  encode?: (text: string) => string
}

/** Text, a wait, Enter; several lines as a bracketed paste (lines joined with CR, as a terminal pastes), a wait, Enter. */
export function cliTyping(opts: CliTypingOptions = {}): Typing {
  const enter = opts.enterDelayMs ?? DEFAULT_ENTER_DELAY_MS
  const paste = opts.pasteEnterDelayMs ?? enter
  const encode = opts.encode ?? ((t: string) => t)
  return {
    submit(text: string): TypingChunk[] {
      const lines = text.replace(/\r\n?/g, '\n').split('\n')
      if (lines.length === 1) return [{ data: encode(lines[0]!) }, { data: ENTER, waitMs: enter }]
      return [{ data: `${PASTE_START}${encode(lines.join('\r'))}${PASTE_END}` }, { data: ENTER, waitMs: paste }]
    },
  }
}

export type TurnParts = Pick<AgentContribution, 'attention' | 'typing'>

export interface TurnByScreenOptions extends CliTypingOptions {
  /** Silence after a turn's output that counts as done (default attention.ts IDLE_MS). */
  idleMs?: number
  /** Output a turn must show before silence can end it (default attention.ts BURST_BYTES). */
  burstBytes?: number
  /** A bare BEL means "waiting for you" (default true). */
  bel?: boolean
}

/** A CLI with no turn report: the screen heuristics read "done" and "waiting". `...turnByScreen({ enterDelayMs: 300 })`. */
export function turnByScreen(opts: TurnByScreenOptions = {}): TurnParts {
  const attention: AttentionOptions = { idle: true, bel: opts.bel ?? true }
  if (opts.idleMs !== undefined) attention.idleMs = opts.idleMs
  if (opts.burstBytes !== undefined) attention.burstBytes = opts.burstBytes
  return { attention, typing: cliTyping(opts) }
}

/** A CLI that reports its turns itself: no screen heuristics. `...turnByReport()`. */
export function turnByReport(opts: CliTypingOptions = {}): TurnParts {
  return { attention: { idle: false, bel: false }, typing: cliTyping(opts) }
}
