// Pure screen detectors of the hands-remembers e2e: an answer the terminal wrapped is still one answer.
const BULLET = /^\s*[●⏺▪]/
/** A line that continues the block above it: indented, not blank, not a new bullet and not the question echo (▌). */
const continues = (l: string): boolean => /^\s+\S/.test(l) && !BULLET.test(l) && !/^\s*▌/.test(l)

/** The block that starts at line `i`: that line plus the indented continuation lines under it. */
export function blockAt(lines: string[], i: number, extra = 0): string {
  let end = i + 1
  while (end < lines.length && continues(lines[end]!)) end++
  return lines.slice(i, Math.min(end + extra, lines.length)).join('\n')
}

/** The agent's `LEMBRO:` answers (lines drawn after a bullet, so the question echo "▌ ... LEMBRO:" never counts), wrapped lines joined. */
export function lembroAnswers(text: string): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  lines.forEach((l, i) => { if (/^\s*[●⏺▪]\s*LEMBRO:/.test(l)) out.push(blockAt(lines, i).replace(/\s*\n\s*/g, ' ')) })
  return out
}
export const recalls = (text: string, word: string): boolean => lembroAnswers(text).some(a => a.includes(word))

/** What each agents_last_answer call returned: the call's line and its continuation lines (at least 3 lines under it). */
export function lastAnswers(text: string): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  lines.forEach((l, i) => {
    if (!/^\s*[●⏺]\s*(?:mcp__tether__)?agents_last_answer\b/.test(l)) return
    let end = i + 1
    while (end < lines.length && lines[end]!.trim() !== '' && !BULLET.test(lines[end]!) && !/^\s*▌/.test(lines[end]!)) end++
    out.push(lines.slice(i, Math.max(end, i + 4)).join('\n'))
  })
  return out
}
