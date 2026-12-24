// The icons of an impediment that the core's table (app/renderer/icons.ts, closed to extensions) does not have: Phosphor's own files,
// imported here as the channels do. The rest of the boards' icons come from the core.
import alarm from '@phosphor-icons/core/assets/regular/alarm.svg'
import memory from '@phosphor-icons/core/assets/regular/memory.svg'
import warningCircle from '@phosphor-icons/core/assets/regular/warning-circle.svg'
import { icon, type IconName } from '../../../app/renderer/icons.ts'
import { svgNode } from '../../../app/renderer/svg-node.ts'

const LOCAL = { alarm, memory, 'warning-circle': warningCircle } as const
type LocalGlyph = keyof typeof LOCAL
export type GlyphName = LocalGlyph | IconName

const isLocal = (name: string): name is LocalGlyph => Object.hasOwn(LOCAL, name)
const templates = new Map<LocalGlyph, SVGSVGElement>()

/** A fresh inline <svg> (class `ph`, 1em, currentColor). */
export function glyph(name: GlyphName): SVGSVGElement {
  if (!isLocal(name)) return icon(name)
  let el = templates.get(name)
  if (!el) {
    el = svgNode(LOCAL[name])
    el.classList.add('ph')
    el.setAttribute('aria-hidden', 'true')
    el.setAttribute('focusable', 'false')
    templates.set(name, el)
  }
  return el.cloneNode(true) as SVGSVGElement
}
