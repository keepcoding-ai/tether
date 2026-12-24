// The faults screen's pane type as layout.json knows it. Pure: the manifest declares it, so a saved screen keeps its
// place (as a placeholder) with the extension off.
import { FAULTS_COMPONENT, FAULTS_PANEL_PREFIX, FAULTS_TAB, FAULTS_TITLE } from '../../app/shared/faults-screen.ts'
import type { PaneTypeContribution } from '../types.ts'

export const FAULTS_SCREEN_LAYOUT: PaneTypeContribution = {
  id: 'faults', placement: 'main-area', idPrefix: FAULTS_PANEL_PREFIX, component: FAULTS_COMPONENT, tabComponent: FAULTS_TAB, remote: 'pc-only',
  optionsOf: p => ({ id: p.id, component: FAULTS_COMPONENT, tabComponent: FAULTS_TAB, title: FAULTS_TITLE, params: {} }),
}
