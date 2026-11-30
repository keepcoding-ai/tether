// The Regency's tab (PaneType.tab): data only, the core draws it (pane-tab.ts). Always fixed: a pin, no ×.
import type { PaneTabSpec, PaneTabView } from '../../../app/renderer/ext-api.ts'
import { REGENCY_TITLE } from '../manifest.ts'

export const REGENCY_FIXED_TIP = 'Guia fixa da Regência'
export const REGENCY_TAB_TIP = `${REGENCY_TITLE}\nQuem espera você, os canais e todas as mesas`

export function regencyTabView(): PaneTabView {
  return { icon: 'tree-view', title: REGENCY_TITLE, tooltip: REGENCY_TAB_TIP, fixed: { tip: REGENCY_FIXED_TIP } }
}

export function regencyTab(): PaneTabSpec {
  return { describe: () => regencyTabView() }
}
