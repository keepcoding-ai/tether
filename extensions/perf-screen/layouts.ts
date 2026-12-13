// The performance screen's pane type as layout.json knows it. Pure: the manifest declares it, so a saved screen keeps its
// place (as a placeholder) with the extension off.
import { PERF_COMPONENT, PERF_PANEL_PREFIX, PERF_TAB, PERF_TITLE } from '../../app/shared/perf-screen.ts'
import type { PaneTypeContribution } from '../types.ts'

export const PERF_SCREEN_LAYOUT: PaneTypeContribution = {
  id: 'perf', placement: 'main-area', idPrefix: PERF_PANEL_PREFIX, component: PERF_COMPONENT, tabComponent: PERF_TAB, remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: PERF_COMPONENT, tabComponent: PERF_TAB, title: PERF_TITLE, params: {} }),
}
