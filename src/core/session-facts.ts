// What makes a slot recognizable later: the first line submitted to it. Pure, so the daemon's input path stays cheap and testable.

/** Longest conversation-start excerpt, in characters. */
export const CONVERSATION_START_MAX = 120
/** The typed-but-not-submitted text is never kept longer than this. */
const PENDING_MAX = 400

// Escape sequences that are not text: CSI (arrows, bracketed-paste marks), SS3 (F-keys), and any other ESC + one char.
const ESCAPES = /\x1b\[[0-9;?<>]*[ -/]*[@-~]|\x1bO.|\x1b./g

/** One line, whitespace collapsed, trimmed, capped at CONVERSATION_START_MAX (an ellipsis marks a cut). Empty when there is no text. */
export function excerptOf(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > CONVERSATION_START_MAX ? one.slice(0, CONVERSATION_START_MAX - 1).trimEnd() + '…' : one
}

/**
 * Feeds typed bytes to the pending line. Backspace edits it; Enter submits it. Returns the new pending text and, when a
 * non-empty line was submitted, its excerpt. Anything after the submission is not looked at (only the first line counts).
 */
export function typedLineStep(pending: string, data: string): { pending: string; submitted?: string } {
  let buf = pending
  for (const ch of data.replace(ESCAPES, '')) {
    if (ch === '\r' || ch === '\n') {
      const line = excerptOf(buf)
      if (line) return { pending: '', submitted: line }
      buf = ''
    } else if (ch === '\x7f' || ch === '\b') buf = buf.slice(0, -1)
    else if (ch === '\t') buf += ' '
    else if (ch >= ' ') buf += ch
  }
  return { pending: buf.length > PENDING_MAX ? buf.slice(0, PENDING_MAX) : buf }
}
