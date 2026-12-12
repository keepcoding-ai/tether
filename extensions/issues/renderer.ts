// The issues extension in the app: the issue's tab (extensions/issues/renderer/), drawn from the daemon's requests and events, and
// the way a link `tether://issue/<id>?item=<item>` opens it (the CORE places the pane; this only names it and reveals the item).
// Reading only in this step: the gestures come with their own file. Off unless the settings turn the extension on.
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core'
import type { Disposable, TetherUi } from '../../app/renderer/ext-api.ts'
import { ISSUE_COMPONENT, ISSUE_LAYOUT, ISSUE_TAB, ISSUE_TYPE } from './manifest.ts'
import { IssuesClient } from './renderer/client.ts'
import { IssuePane, type IssueHost } from './renderer/issue-pane.ts'
import { issueIdOf, issueParams, issuePaneId, paneTitle } from './renderer/pane-rules.ts'
import { PlanAccordion } from './renderer/plan-view.ts'
import { issueTab, TabWatch } from './renderer/tabs.ts'
import { issueUrl } from './rules.ts'

export { manifest } from './manifest.ts'

/** The most reveals kept for panes the core has not initialised yet. */
const MOST_ASKED = 20

/** The content the core creates before it knows the pane: it builds the issue's pane once `init` names the issue. */
class IssuePaneShell implements IContentRenderer {
  readonly element = document.createElement('div')
  private pane: IssuePane | undefined

  constructor(private readonly host: IssueHost, private readonly live: Map<string, IssuePane>, private readonly asked: Map<string, string | undefined>) {
    this.element.className = 'is-shell'
  }

  init(p: GroupPanelPartInitParameters): void {
    const id = issueIdOf(p.params, p.api.id)
    if (!id) return
    this.pane = new IssuePane(this.host, id)
    this.live.set(p.api.id, this.pane)
    this.element.append(this.pane.element)
    this.pane.init(p)
    if (this.asked.has(p.api.id)) { const item = this.asked.get(p.api.id); this.asked.delete(p.api.id); this.pane.reveal(item) }
  }

  dispose(): void {
    if (this.pane) {
      for (const [k, v] of this.live) if (v === this.pane) this.live.delete(k)
      this.pane.dispose()
    }
    this.pane = undefined
    this.element.remove()
  }
}

export function activate(ui: TetherUi): Disposable[] {
  const client = new IssuesClient(ui.daemon)
  const watch = new TabWatch()
  const live = new Map<string, IssuePane>()
  const asked = new Map<string, string | undefined>()
  client.start()

  const copy = (issue: string, item: string | undefined): void => {
    ui.shell.writeClipboard(issueUrl(issue, item))
    ui.toast.show({ text: 'Link copiado', ms: 2500 })
  }
  const host: IssueHost = {
    client,
    linkify: (text) => ui.links.linkify(text),
    copyLink: copy,
    itemMenu: (issue, item, at) => {
      ui.menus.context(at.x, at.y, [{ id: 'issues.copy-link', icon: 'link', label: 'Copiar link', run: () => { copy(issue, item) } }])
    },
    mountPlan: (options) => new PlanAccordion(options),
    markdown: () => import('./renderer/description.ts').then((m) => m.createMarkdownReader()),
    saved: () => { ui.layout.scheduleSave() },
    now: () => Date.now(),
  }

  const spec = (id: string): { id: string; component: string; tabComponent: string; title: string; params: Record<string, unknown> } =>
    ({ id: issuePaneId(id), component: ISSUE_COMPONENT, tabComponent: ISSUE_TAB, title: paneTitle(client.summary(id)?.title), params: issueParams(id) })

  /** Brings the item into view in the pane: now when the pane is alive, else when it is born. */
  const reveal = (paneId: string, item: string | undefined): void => {
    const pane = live.get(paneId)
    if (pane) { pane.reveal(item); return }
    if (!item) return
    if (asked.size >= MOST_ASKED) asked.delete(asked.keys().next().value as string)
    asked.set(paneId, item)
  }

  ui.test.expose('issue', (id: string) => live.get(issuePaneId(id))?.snapshot())
  const summaries = client.onSummary((id) => { watch.told(id) })

  return [
    summaries,
    { dispose: () => { client.dispose() } },
    ui.links.registerKind('issue', {
      // The core places the pane (pad, the asking agent's desk, the quiet sign); this is only the way when it cannot.
      open: (id, _origin, item) => {
        const s = spec(id)
        if (ui.panes.find(s.id)) ui.panes.reveal(s.id)
        else ui.panes.open(s)
        reveal(s.id, item)
      },
      pane: (id) => { const s = spec(id); return { type: ISSUE_TYPE, id: s.id, title: s.title, params: s.params } },
      reveal,
      label: (id) => client.summary(id)?.title,
      copy: (id) => issueUrl(id),
    }),
    ui.panes.register({
      ...ISSUE_LAYOUT, hasSlot: false, icon: 'flag', peek: 'fresh',
      create: () => new IssuePaneShell(host, live, asked) as unknown as IContentRenderer,
      tab: issueTab({ summary: (id) => client.summary(id), watch: (id, changed) => watch.watch(id, changed), close: (id) => { ui.panes.close(id) } }),
      has: (id) => live.has(id),
      focus: (id) => { const e = live.get(id)?.element; if (e && !e.contains(document.activeElement)) e.focus({ preventScroll: true }) },
      tabMenu: (id, x, y) => {
        const issue = issueIdOf(undefined, id)
        if (issue) ui.menus.context(x, y, [{ id: 'issues.copy-link', icon: 'link', label: 'Copiar link', run: () => { copy(issue, undefined) } }])
      },
    }),
  ]
}
