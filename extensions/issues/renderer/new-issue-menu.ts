// The rows "Nova issue…" in the ⋯ of a channel and of every tab that is not an issue (an agent's tab has it as the owner), as data: when each is there and what the dialog starts with.
// No DOM, no requests: the menu of the app draws them (`ui.panes.tabMenu`) and who calls says where the issue opens.
import type { ContextMenuRow, PaneInfo } from '../../../app/renderer/ext-api.ts'
import { CHANNEL_PANE_PREFIX } from '../../channels/manifest.ts'
import { ISSUE_PREFIX } from '../manifest.ts'
import { NEW_ISSUE } from '../words.ts'
import type { ChannelInfo } from './channel-rules.ts'
import { askable, type NewIssueAgent, type NewIssueGiven } from './new-issue-rules.ts'

/** A channel as the row needs it: who owns it, and whether that agent gave it up. */
export interface OwnedChannel extends ChannelInfo { owner?: { kind: 'user' } | { kind: 'agent'; id: string }; ownerEnded?: unknown }

export interface NewIssueMenuHost {
  channels(): readonly OwnedChannel[]
  agents(): readonly NewIssueAgent[]
  /** The slot of the agent that pane is (a shell, a note: undefined). */
  agentOf(paneId: string): string | undefined
  /** The dialog, then the issue's tab by the pane: at its `right`, or `within` its group. */
  make(given: NewIssueGiven, pane: string, at: 'right' | 'within'): void
}

/** The channel's owner, when it is an agent that is running and still has the channel. */
export function channelOwner(c: OwnedChannel, agents: readonly NewIssueAgent[]): string | undefined {
  const id = c.owner?.kind === 'agent' && !c.ownerEnded ? c.owner.id : undefined
  return id !== undefined && askable(agents, id) !== undefined ? id : undefined
}

export function newIssueRows(pane: Pick<PaneInfo, 'id'>, host: NewIssueMenuHost): ContextMenuRow[] {
  if (pane.id.startsWith(CHANNEL_PANE_PREFIX)) {
    const channel = host.channels().find((c) => c.id === pane.id.slice(CHANNEL_PANE_PREFIX.length))
    if (!channel || channel.closed) return []
    // The owner is read at the press: it may have left since the menu opened.
    return [{ id: 'issues.new-in-channel', icon: 'flag', label: NEW_ISSUE.rowInChannel, run: () => { host.make({ channel: channel.id, owner: channelOwner(channel, host.agents()) }, pane.id, 'right') } }]
  }
  // An issue's own tab has its own menu; any other tab (shell, browser, note…) gets the row, with the dialog's defaults when it holds no agent.
  if (pane.id.startsWith(ISSUE_PREFIX)) return []
  const owner = host.agentOf(pane.id)
  return [{ id: 'issues.new-for-agent', icon: 'flag', label: NEW_ISSUE.row, group: 'new', run: () => { host.make(owner === undefined ? {} : { owner }, pane.id, 'within') } }]
}
