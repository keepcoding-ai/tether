// What the tab of a `process` pane shows and does (PaneType.tab): data and actions only, the core draws it. Pure (no DOM, unit-tested).
import type { PaneTabPane, PaneTabSpec, PaneTabView } from '../../app/renderer/ext-api.ts'
import type { ProcState } from '../../src/daemon/procs.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { FORGOTTEN, markOf, whenText } from './proc-rules.ts'
import { PROCESS_PANE_PREFIX } from './manifest.ts'

export const CLOSE_LABEL = 'Fechar painel'

/** The process' name: the pane's `name` param, or its id without the prefix. */
export function processNameOf(pane: Pick<PaneTabPane, 'id' | 'params'>): string {
  return String(pane.params.name ?? pane.id.slice(PROCESS_PANE_PREFIX.length))
}

/** The tab's tooltip: the name and the state's text ("‹name›: rodando 5m"), or that the process is forgotten. */
export function processTip(name: string, p: ProcState | undefined, now = Date.now()): string {
  return `${name}: ${p ? whenText(p, now) : FORGOTTEN}`
}

/**
 * The tab: the pulse, the pane's title (a rename in a manager changes it) with the process' name as fallback, and the
 * mark of its state (idle once the process is gone). The tooltip always names the real process.
 */
export function processTabView(name: string, p: ProcState | undefined, now = Date.now(), title?: string): PaneTabView {
  const tip = processTip(name, p, now)
  return { icon: 'pulse', title: title || name, tooltip: tip, marks: [{ kind: 'process', state: p ? markOf(p) : 'idle', tip }] }
}

/** What the tab asks of the extension. */
export interface ProcessTabHost {
  get(name: string): ProcState | undefined
  onDidChange(listener: () => void): IDisposable
  /** The × closes the pane only; the process keeps running. */
  close(id: string): void
}

export function processTab(host: ProcessTabHost): PaneTabSpec {
  return {
    describe: pane => { const name = processNameOf(pane); return processTabView(name, host.get(name), Date.now(), pane.title) },
    onDidChange: (_id, changed) => host.onDidChange(changed),
    close: { label: CLOSE_LABEL, run: id => { host.close(id) } },
  }
}
