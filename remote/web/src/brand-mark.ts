// The brand's symbol alone (two panes joined by the blue tether bar), drawn from brand/src: one place for the shapes, so the
// pairing page and the pocket app's strip show the same mark. The dark strokes take the page's neutral (CSS: currentColor).
import logo from '../../../brand/src/light/logo.svg'
import { svgNode } from './svg-lite.ts'

/** The symbol as an svg element, cropped to its shapes; `label` makes it an image, none hides it from the readers. */
export function brandMark(label?: string): SVGSVGElement {
  const svg = svgNode(logo)
  svg.setAttribute('viewBox', '12 24 76 52')
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label) } else svg.setAttribute('aria-hidden', 'true')
  return svg
}
