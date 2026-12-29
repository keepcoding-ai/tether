// What the narrow header keeps of "3 membros · dono: Fulano" when the line is short, as pure rules: the pane gives the widths it measured.

/** Below the smallest step of the layout (1/64 px): only the error of the subtraction. */
const SLACK_PX = 0.01

/**
 * Whether the count stays beside the owner: only when the whole line, `line` wide with the count in it, fits in `room`. The line is
 * always measured with the count, so the answer does not depend on what was shown before and never goes back and forth.
 */
export function countFits(line: number, room: number): boolean {
  return line <= room + SLACK_PX
}
