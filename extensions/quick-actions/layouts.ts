// The quick-actions screen's pane type as layout.json knows it. Pure: the manifest declares it, so a saved screen keeps
// its place (as a placeholder) with the extension off.
import { QUICK_ACTIONS_COMPONENT, QUICK_ACTIONS_PANEL_PREFIX, QUICK_ACTIONS_TAB, QUICK_ACTIONS_TITLE } from '../../app/shared/quick-actions.ts'
import type { PaneTypeContribution } from '../types.ts'

export const QUICK_ACTIONS_LAYOUT: PaneTypeContribution = {
  id: 'quick-actions', placement: 'main-area', idPrefix: QUICK_ACTIONS_PANEL_PREFIX, component: QUICK_ACTIONS_COMPONENT, tabComponent: QUICK_ACTIONS_TAB, remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: QUICK_ACTIONS_COMPONENT, tabComponent: QUICK_ACTIONS_TAB, title: QUICK_ACTIONS_TITLE, params: {} }),
}
