import { readFileSync, writeFileSync } from 'node:fs'
const p = 'app/renderer/main.ts'
let s = readFileSync(p, 'utf8')
const a = s.indexOf('/**
 * The grid a new terminal')
// * The grid a new terminal')
const b = s.indexOf('/** `create`\'s cols/rows for a measured grid')
if (a < 0 || b < 0) throw new Error('anchor '+a+' '+b)
const neu = `/**
 * The grid a terminal born in the group of \`panel\` will show: the terminal in view there measures it (same box, same cell);
 * without one (a note or an empty pane in front, the group out of view) it is estimated from the group's content area with the
 * cell of the last measure in view. Undefined with neither: the pane's first fit sizes the pty, as before.
 */
function gridInGroup(panel: IDockviewPanel | undefined): Grid | undefined {
  const front = panel?.group.activePanel ?? panel
  if (!front) return undefined
  return panels.get(front.id)?.viewGrid() ?? estimateGrid({ width: front.api.width, height: front.api.height })
}

/** The frame (dockview of one frame) a pane lives in, in a desk, the drawer or a pad. */
function frameOfPane(id: string): ReturnType<Desk['frameOf']> {
  return desks.frameOf(id) ?? drawer?.desk.frameOf(id) ?? framePadOf(id)?.desk.frameOf(id)
}

/**
 * The grid a new terminal will show when it is born beside \`reference\` at \`target\`: a tab (same group: measured or estimated
 * from it) or a split of the pane (half of the group's content along the split, when the group is alone in its frame: with
 * siblings dockview redistributes them all and the share is not known before the pane exists). Undefined for any other place.
 */
function gridBeside(reference: string | undefined, target?: Target): Grid | undefined {
  if (!reference) return undefined
  const ref = findPanel(reference)
  if (!ref) return undefined
  if (!target || (target.level === 'pane' && target.placement === 'within')) return gridInGroup(ref)
  if (target.level !== 'pane') return undefined
  const frame = frameOfPane(reference)
  if (!frame || frame.dock.groups.length !== 1) return undefined
  const front = ref.group.activePanel ?? ref
  const { width, height } = front.api
  const vertical = target.placement === 'left' || target.placement === 'right'
  return estimateGrid(vertical ? { width: width / 2, height } : { width, height: height / 2 })
}

/**
 * The grid of a pane that lands where a pane with no reference lands in \`desk\`: beside the active pane of its active frame, or,
 * with no pane there, in the frame's whole area (its first group takes it all, under its tab strip).
 */
function gridOnDesk(desk: Desk | undefined): Grid | undefined {
  if (!desk) return undefined
  const active = desk.activePanel
  if (active) return gridInGroup(active)
  const dock = desk.activeFrame?.dock
  const header = groupHeaderHeight()
  return dock && header !== undefined ? estimateGrid({ width: dock.width, height: dock.height - header }) : undefined
}

`
s = s.slice(0, a) + neu.replace(/\n/g, '\r\n') + s.slice(b)
s = s.replace("import { PROBE } from './panel.ts'", "import { estimateGrid, groupHeaderHeight, PROBE } from './panel.ts'")
writeFileSync(p, s)
