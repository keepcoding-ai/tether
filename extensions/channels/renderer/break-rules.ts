// "\" + Enter breaks the line, as in the terminal. An odd run of backslashes right before the caret ends in an
// unpaired one (the escape); an even run is literal backslashes, and Enter sends.
export function backslashBreak(value: string, start: number, end: number): boolean {
  if (start !== end) return false
  let run = 0
  while (run < start && value[start - 1 - run] === '\\') run++
  return run % 2 === 1
}
