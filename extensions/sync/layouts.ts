// The screen "O que eu crio viaja" as layout.json knows it. Pure: the manifest declares it, so a saved tab keeps its place with the
// extension off. Ids never change.
import type { PaneTypeContribution } from '../types.ts'

export const TRAVELS_COMPONENT = 'sync-travels'
export const TRAVELS_TAB = 'sync-travels-tab'
export const TRAVELS_PREFIX = 'sync-travels:'
export const TRAVELS_TITLE = 'O que eu crio viaja'

export const TRAVELS_LAYOUT: PaneTypeContribution = {
  id: 'sync.travels', placement: 'main-area', idPrefix: TRAVELS_PREFIX, component: TRAVELS_COMPONENT, tabComponent: TRAVELS_TAB, remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: TRAVELS_COMPONENT, tabComponent: TRAVELS_TAB, title: TRAVELS_TITLE, params: {} }),
}
