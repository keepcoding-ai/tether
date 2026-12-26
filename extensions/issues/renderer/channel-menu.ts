// The three rows of the ⋯ of a channel's tab about issues, as data: "Nova issue…" (new-issue-menu.ts), "Trazer uma issue para cá…" and
// "Tirar a issue deste canal". No DOM: the menu of the app draws them and the host says how to read and write.
import type { ContextMenuRow, PaneInfo, PickItem, PickSpec } from '../../../app/renderer/ext-api.ts'
import { CHANNEL_PANE_PREFIX } from '../../channels/manifest.ts'
import type { Summary } from '../schema.ts'
import { channelAway } from '../away-rules.ts'
import { issueThe, issueTitled } from '../words.ts'
import { isOpenIssue } from './channel-rules.ts'
import type { IssueListPage, ListArgs } from './client.ts'
import { newIssueRows, type NewIssueMenuHost } from './new-issue-menu.ts'

export const CHANNEL_MENU = {
  bring: 'Trazer uma issue para cá…',
  take: 'Tirar a issue deste canal',
  pickTitle: (channel: string): string => `Trazer uma issue para #${channel}`,
  empty: 'Nenhuma outra issue aberta.',
  noChannel: 'sem canal',
  gone: (s: Pick<Summary, 'number'>): string => `A ${issueThe({ number: s.number })} já não está neste canal.`,
  taken: (s: Pick<Summary, 'number'>): string => `A ${issueThe({ number: s.number })} continua, sem canal.`,
} as const

/** The most issues read for the picker. */
export const MOST_BROUGHT = 500
const PAGE = 200
const HINT_MAX = 40

export interface ChannelMenuHost extends NewIssueMenuHost {
  list(args: ListArgs): Promise<Pick<IssueListPage, 'issues' | 'next'>>
  /** The issue the channel's strip shows now (`ChannelStrips.focusOf`). */
  focus(channel: string): Summary | undefined
  /** Whether the channel still holds the issue (`ChannelStrips.holds`). */
  holds(channel: string, issue: string): boolean
  pick(spec: PickSpec<Summary>): Promise<Summary | undefined>
  setChannel(issue: string, channel: string): Promise<unknown>
  say(text: string): void
}

const cut = (t: string): string => (t.length > HINT_MAX ? `${t.slice(0, HINT_MAX - 1).trimEnd()}…` : t)
const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The open issues that are not in the channel, the most recent first, read only now (pages until MOST_BROUGHT). */
export async function readOthers(host: Pick<ChannelMenuHost, 'list'>, channel: string): Promise<Summary[]> {
  const got: Summary[] = []
  let cursor: string | undefined
  while (got.length < MOST_BROUGHT) {
    const page = await host.list({ limit: PAGE, ...(cursor ? { cursor } : {}) })
    got.push(...page.issues)
    cursor = page.next
    if (!cursor) break
  }
  return got.slice(0, MOST_BROUGHT).filter((s) => isOpenIssue(s) && s.channel !== channel).sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
}

export function channelMenuRows(pane: Pick<PaneInfo, 'id'>, host: ChannelMenuHost): ContextMenuRow[] {
  const rows = newIssueRows(pane, host)
  if (!pane.id.startsWith(CHANNEL_PANE_PREFIX) || rows.length === 0) return rows
  const channel = host.channels().find((c) => c.id === pane.id.slice(CHANNEL_PANE_PREFIX.length))
  if (!channel) return rows
  const bring: ContextMenuRow = {
    id: 'issues.bring-to-channel', icon: 'link', label: CHANNEL_MENU.bring,
    run: () => {
      void (async () => {
        try {
          const others = await readOthers(host, channel.id)
          const nameOf = (id: string | undefined): string => {
            if (id === undefined) return CHANNEL_MENU.noChannel
            const c = host.channels().find((x) => x.id === id)
            return c ? `#${c.name}` : `#${id}`
          }
          const items: PickItem<Summary>[] = others.map((s) => ({ value: s, label: issueTitled(s), detail: channelAway(s) ?? nameOf(s.channel) }))
          const chosen = await host.pick({ title: CHANNEL_MENU.pickTitle(channel.name), items, emptyText: CHANNEL_MENU.empty })
          if (chosen) await host.setChannel(chosen.id, channel.id)
        } catch (e) { host.say(words(e)) }
      })()
    },
  }
  const focus = host.focus(channel.id)
  if (!focus) return [...rows, bring]
  // The row names the issue the strip showed when the menu opened; that one is let go, even if the strip moved on since.
  const take: ContextMenuRow = {
    id: 'issues.take-from-channel', icon: 'link-break', label: CHANNEL_MENU.take, hint: cut(focus.title),
    run: () => {
      if (!host.holds(channel.id, focus.id)) { host.say(CHANNEL_MENU.gone(focus)); return }
      void host.setChannel(focus.id, '').then(() => { host.say(CHANNEL_MENU.taken(focus)) }, (e: unknown) => { host.say(words(e)) })
    },
  }
  return [...rows, bring, take]
}
