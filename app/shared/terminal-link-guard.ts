// What a terminal link must still be when it is followed. xterm hands the provider a range of the buffer at the moment of the
// hover; by the Ctrl+click the buffer can have moved (output trimmed the scrollback, the line was redrawn, a full-screen program
// repainted) and the range then points at other text. The link keeps what the range read when it was made and, at the click,
// asks the buffer again: a different text is no link anymore, and following it would open an address the person is not looking at.
import type { BufferRange, LinkTerminal } from './vscode-terminal-link-detector.ts'

/** The cells of a range (1-based, end inclusive, as xterm's links) read from the buffer now; undefined when a row is gone. */
export function bufferRangeText(term: LinkTerminal, range: BufferRange): string | undefined {
  const buffer = term.buffer.active
  let out = ''
  for (let y = range.start.y; y <= range.end.y; y++) {
    const line = buffer.getLine(y - 1)
    if (!line) return undefined
    out += line.translateToString(false, y === range.start.y ? range.start.x - 1 : 0, y === range.end.y ? range.end.x : term.cols)
  }
  return out
}

/** The text of the wrapped line the buffer line (1-based) belongs to, rows joined; undefined when the row is gone. */
export function lineGroupText(term: LinkTerminal, bufferLineNumber: number): string | undefined {
  const buffer = term.buffer.active
  let start = bufferLineNumber - 1
  if (!buffer.getLine(start)) return undefined
  while (start > 0 && buffer.getLine(start)?.isWrapped) start--
  let out = ''
  for (let y = start; ; y++) {
    const line = buffer.getLine(y)
    if (!line || (y > start && !line.isWrapped)) break
    out += line.translateToString(false)
  }
  return out
}
