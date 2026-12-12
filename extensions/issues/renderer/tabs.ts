// The issue's tab (PaneType.tab): data and actions only, the core draws it (pane-tab.ts). The flag, the pane's title and, while
// something waits for the person, the count `withYou` of the issue's summary.
import type { PaneTabSpec, PaneTabView } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Summary } from '../schema.ts'
import { issueIdOf, paneTitle } from './pane-rules.ts'
import { plural, tabCount } from './view-rules.ts'

export const CLOSE_LABEL = 'Fechar painel'

/** An issue's tab: the flag, the title and, when anything waits for the person, how many. */
export function issueTabView(title: string | undefined, summary: Pick<Summary, 'withYou'> | undefined): PaneTabView {
  const count = summary ? tabCount(summary) : 0
  return {
    icon: 'flag', title: paneTitle(title),
    ...(count > 0 ? { marks: [{ kind: 'count' as const, count, tip: plural(count, 'coisa espera por você', 'coisas esperam por você') }] } : {}),
  }
}

/** What the tab asks of the extension. */
export interface IssueTabHost {
  /** The summary the client holds of the issue (no request). */
  summary(issue: string): Summary | undefined
  /** `changed` runs when the issue's summary moves; ONE client listener serves every tab. */
  watch(issue: string, changed: () => void): IDisposable
  close(paneId: string): void
}

export function issueTab(host: IssueTabHost): PaneTabSpec {
  return {
    describe: (pane) => {
      const issue = issueIdOf(pane.params, pane.id)
      return issueTabView(pane.title, issue ? host.summary(issue) : undefined)
    },
    onDidChange: (id, changed) => {
      const issue = issueIdOf(undefined, id)
      return issue ? host.watch(issue, changed) : { dispose: () => {} }
    },
    close: { label: CLOSE_LABEL, run: (id) => { host.close(id) } },
  }
}

/** The fan-out behind `IssueTabHost.watch`: the client's one summary listener calls only the tabs of that issue. */
export class TabWatch {
  private readonly by = new Map<string, Set<() => void>>()

  watch(issue: string, changed: () => void): IDisposable {
    let set = this.by.get(issue)
    if (!set) this.by.set(issue, (set = new Set()))
    set.add(changed)
    return { dispose: () => { const s = this.by.get(issue); s?.delete(changed); if (s?.size === 0) this.by.delete(issue) } }
  }

  /** The client heard a summary change (or removal) of this issue. */
  told(issue: string): void { for (const f of [...(this.by.get(issue) ?? [])]) f() }

  get size(): number { return this.by.size }
}
