// What a tool of the other one did, in a conversation of two (PairLine.tool): the line becomes a block that opens, with the
// change it made to a file or what a command answered. The same drawing of a change serves the card that asks permission for it
// (pair-card.ts). Its sheet is pair-tools.css.
import { icon, iconByName } from '../../../app/renderer/icons.ts'
import type { PairDiff, PairTool } from './pair.ts'
import { PAIR_TOOL_TEXT as T } from './texts.ts'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

/** A change to a file, row by row. It says no line numbers: the tool's input does not have them. */
export function diffEl(diff: PairDiff): HTMLElement {
  const box = el('div', 'ch-diff')
  box.tabIndex = 0
  box.setAttribute('role', 'region')
  box.setAttribute('aria-label', T.diff(diff.path))
  for (const r of diff.rows) {
    const row = el('div', r.op === '+' ? 'a' : r.op === '-' ? 'm' : '')
    row.append(el('b', '', r.op === '-' ? '−' : r.op), r.text)
    box.append(row)
  }
  for (const note of [diff.everywhere ? T.everywhere : '', diff.cut ? T.cut : '']) if (note) box.append(el('div', 'n', note))
  return box
}

/** How long a call has been running, from its line's time; nothing for a line without one. */
const sinceText = (at: string): string => {
  const start = Date.parse(at)
  return Number.isFinite(start) ? T.since(Math.max(0, Math.round((Date.now() - start) / 1000))) : ''
}

/** Writes the time of every call still running under `root` again; how many there are (none: the caller's clock may stop). */
export function tickTools(root: HTMLElement): number {
  const running = root.querySelectorAll<HTMLElement>('.ch-tool[data-state="running"]')
  for (const b of running) {
    const right = b.querySelector<HTMLElement>('.r')
    const text = sinceText(b.dataset.at ?? '')
    if (right && !right.firstElementChild && right.textContent !== text) right.textContent = text
  }
  return running.length
}

/** What stands at the right of the block's line: the rows that came and went, or how the command ended. */
function resultEl(tool: PairTool, at: string): HTMLElement {
  const right = el('span', 'r')
  if (tool.state === 'failed' || tool.state === 'refused' || tool.state === 'stopped') {
    right.append(el('span', tool.state === 'stopped' ? '' : 'ch-del', T.state[tool.state]))
  } else if (tool.diff) {
    const { added, removed } = tool.diff
    if (added > 0) right.append(el('span', 'ch-add', `+${added}`))
    if (removed > 0) right.append(el('span', 'ch-del', `−${removed}`))
  } else if (tool.state === 'done') right.append(el('span', 'ch-add', T.state.done))
  else right.textContent = sinceText(at)
  return right
}

export interface ToolBlock { seq: number; text: string; at: string; tool: PairTool; open: boolean }

/** The block of one line. `chosen`: the person opened or closed it. */
export function toolBlock(b: ToolBlock, chosen: (open: boolean) => void): HTMLDetailsElement {
  const e = el('details', 'ch-tool')
  e.dataset.seq = String(b.seq)
  e.dataset.state = b.tool.state
  e.dataset.at = b.at
  e.open = b.open
  const line = el('summary', '')
  line.append(iconByName(b.tool.icon), el('span', 't', b.text), resultEl(b.tool, b.at))
  e.append(line)
  if (b.tool.diff) e.append(diffEl(b.tool.diff))
  // Of a change that went through, the answer only repeats that it did.
  const said = b.tool.diff && b.tool.state === 'done' ? '' : (b.tool.result ?? '').trimEnd()
  if (said !== '') e.append(el('pre', 'ch-tool-out', said))
  else if (!b.tool.diff) e.append(el('pre', 'ch-tool-out', b.tool.state === 'running' ? T.noOutputYet : T.noOutput))
  line.append(icon('caret-down'))
  line.addEventListener('click', () => { chosen(!e.open) })
  return e
}
