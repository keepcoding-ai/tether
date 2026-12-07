import { readFileSync, writeFileSync } from 'node:fs'
const p = 'app/renderer/main.ts'
let s = readFileSync(p, 'utf8')
function rep(a, b) { a = a.replace(/\n/g, '\r\n'); b = b.replace(/\n/g, '\r\n'); if (s.split(a).length !== 2) throw new Error('anchor: ' + a.slice(0, 60)); s = s.replace(a, () => b) }
rep(` * from it) or a split of the pane (half of the group's content along the split, when the group is alone in its frame: with
 * siblings dockview redistributes them all and the share is not known before the pane exists). Undefined for any other place.
 */`, ` * from it) or a split of the pane when its group is alone in a desk's frame: the frame then turns into cards (styles.css,
 * \`.frame-dock.split\`: its inset goes, each group gets a gutter of --gap as padding and a 1px border) and dockview halves it.
 * With siblings dockview redistributes them all and the share is not known before the pane exists. Undefined for any other place.
 */`)
rep(`  if (!frame || frame.dock.groups.length !== 1) return undefined
  const front = ref.group.activePanel ?? ref
  const { width, height } = front.api
  const vertical = target.placement === 'left' || target.placement === 'right'
  return estimateGrid(vertical ? { width: width / 2, height } : { width, height: height / 2 })
}`, `  const header = groupHeaderHeight()
  if (!frame || frame.dock.groups.length !== 1 || header === undefined || !frame.dockEl.closest('.desk-grid')) return undefined
  const gap = parseFloat(window.getComputedStyle(frame.dockEl).getPropertyValue('--gap'))
  const { width, height } = (ref.group.activePanel ?? ref).api
  if (!(gap >= 0)) return undefined
  // The dock gains its inset (gap / 2 on each side) and is halved; each half loses the gutter and the border (gap + 2) of its card.
  return target.placement === 'left' || target.placement === 'right'
    ? estimateGrid({ width: (width + gap) / 2 - gap - 2, height })
    : estimateGrid({ width, height: (height + header + gap) / 2 - gap - 2 - header })
}`)
writeFileSync(p, s)
