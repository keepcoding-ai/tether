// The tabs of the efforts extension's pane types (PaneType.tab): data and actions only, the core draws them (pane-tab.ts).
import type { PaneTabSpec, PaneTabView } from '../../../app/renderer/ext-api.ts'
import { WORKBENCH_TITLE } from '../manifest.ts'
import { paneTitle } from './effort-rules.ts'

export const WORKBENCH_FIXED_TIP = 'Guia fixa da Regência'
export const CLOSE_LABEL = 'Fechar painel'

/** The Workbench's tab: a fixed title; fixed (a pin, no ×) while the Regency hosts it. */
export function workbenchTabView(docked: boolean): PaneTabView {
  return docked
    ? { icon: 'squares-four', title: WORKBENCH_TITLE, fixed: { tip: WORKBENCH_FIXED_TIP } }
    : { icon: 'squares-four', title: WORKBENCH_TITLE }
}

/** An effort's tab: the flag and the pane's own title (the effort's); "Frente" while the pane has none. */
export function effortTabView(title: string | undefined): PaneTabView {
  return { icon: 'flag', title: paneTitle(title) }
}

/** What the Workbench's tab asks of the extension. */
export interface WorkbenchTabHost {
  /** The Workbench is hosted by the Regency (a fixed tab). Read on every describe. */
  docked(): boolean
  /** The hosting changed: the tab is read again. */
  onDidChangeDock(listener: () => void): { dispose(): void }
  close(id: string): void
}

export function workbenchTab(host: WorkbenchTabHost): PaneTabSpec {
  return {
    describe: () => workbenchTabView(host.docked()),
    onDidChange: (_id, changed) => host.onDidChangeDock(changed),
    close: { label: CLOSE_LABEL, run: id => { host.close(id) } },
  }
}

export function effortTab(host: { close(id: string): void }): PaneTabSpec {
  return {
    describe: pane => effortTabView(pane.title),
    close: { label: CLOSE_LABEL, run: id => { host.close(id) } },
  }
}
