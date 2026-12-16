// The issue's tab (PaneType.tab): data and actions only, the core draws it (pane-tab.ts). The flag, the pane's title and, while
// something waits for the person, the count `withYou` of the issue's summary. The icon follows the flip: the channel's while the tab shows it.
import type { PaneTabSpec, PaneTabView } from '../../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { Summary } from '../schema.ts'
import { issueIdOf, paneTitle } from './pane-rules.ts'
import type { PaneView } from './flip-rules.ts'
import { plural, tabCount, waitingPause } from './view-rules.ts'

export const CLOSE_LABEL = 'Fechar painel'

/** An issue's tab: the flag (the channel's icon while it shows the channel), the number and title (the pane's own title while the issue was not read) and, when anything waits for the person, how many. */
export function issueTabView(title: string | undefined, summary: (Pick<Summary, 'withYou' | 'pause'> & Partial<Pick<Summary, 'number' | 'title'>>) | undefined, view: PaneView = 'issue', news = false): PaneTabView {
  const count = summary ? tabCount(summary) : 0
  return {
    icon: view === 'channel' ? 'chats-circle' : 'flag', title: summary?.title === undefined ? paneTitle(title) : paneTitle(summary.title, summary.number),
    ...(count > 0 || news ? { marks: [
      ...(news ? [{ kind: 'unread' as const, tip: 'novidades desde a última vez que você viu' }] : []),
      ...(count > 0 ? [{ kind: 'count' as const, count, tip: (summary ? waitingPause(summary) : undefined) ?? `com você: ${plural(count, 'coisa espera', 'coisas esperam')}` }] : []),
    ] } : {}),
  }
}

/** What the tab asks of the extension. */
export interface IssueTabHost {
  /** The summary the client holds of the issue (no request). */
  summary(issue: string): Summary | undefined
  /** The view the tab shows, from its saved params and the issue's channel (flip-rules.ts chipView). */
  view(params: unknown, summary: Summary | undefined): PaneView
  /** Whether the issue has news for the person since she last looked (news-rules.ts hasNews); absent = never. */
  news?(summary: Summary | undefined): boolean
  /** `changed` runs when the issue's summary moves; ONE client listener serves every tab. */
  watch(issue: string, changed: () => void): IDisposable
  close(paneId: string): void
}

export function issueTab(host: IssueTabHost): PaneTabSpec {
  return {
    describe: (pane) => {
      const issue = issueIdOf(pane.params, pane.id)
      const summary = issue ? host.summary(issue) : undefined
      return issueTabView(pane.title, summary, host.view(pane.params, summary), host.news?.(summary) ?? false)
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
  private readonly presence = new Set<(issue: string, open: boolean) => void>()

  watch(issue: string, changed: () => void): IDisposable {
    let set = this.by.get(issue)
    const opened = !set
    if (!set) this.by.set(issue, (set = new Set()))
    set.add(changed)
    if (opened) this.announce(issue, true)
    return {
      dispose: () => {
        const s = this.by.get(issue)
        s?.delete(changed)
        if (s?.size === 0) { this.by.delete(issue); this.announce(issue, false) }
      },
    }
  }

  /** The client heard a summary change (or removal) of this issue. */
  told(issue: string): void { for (const f of [...(this.by.get(issue) ?? [])]) f() }

  /** A tab of this issue is open (the core draws a tab and asks `onDidChange` of it for as long as it exists). */
  has(issue: string): boolean { return this.by.has(issue) }

  /** The first tab of an issue opened, or its last one closed. Heard by whoever keeps something that depends on it (the seals). */
  onPresence(listener: (issue: string, open: boolean) => void): IDisposable {
    this.presence.add(listener)
    return { dispose: () => { this.presence.delete(listener) } }
  }

  private announce(issue: string, open: boolean): void { for (const l of [...this.presence]) l(issue, open) }

  get size(): number { return this.by.size }
}
