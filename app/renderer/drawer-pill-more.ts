// The "⋯" inside a drawer's ⚡ pill (styles.css `.drawer-more`): shown while its drawer is on screen and holds something; it
// opens the pill's own menu (main.ts openDrawerPillMenu), the same as the pill's right click. A pill, not an action bar.
import { icon } from './icons.ts'

export const DRAWER_MORE_LABEL = 'Mais ações da gaveta'

export function drawerMoreButton(): HTMLElement {
  const more = document.createElement('span')
  more.className = 'drawer-more'
  more.title = DRAWER_MORE_LABEL
  more.hidden = true
  more.setAttribute('aria-hidden', 'true')
  more.append(icon('dots-three'))
  return more
}
