// The channels in the palette, pure: `#` lists the open channels that are not broadcasts and `!` the open broadcasts. Closed
// ones are left out, as in the chooser and in the top bar's list; a channel's line of facts is the chooser's too.
import type { PaletteRow } from '../../../app/renderer/ext-api.ts'
import type { ChannelSummary } from '../daemon/requests.ts'
import { channelPaneId } from '../manifest.ts'
import { channelLabel } from './broadcast-rules.ts'
import { membersCount } from './view-model.ts'

/** The unread lines when there are any, else the owner and the members. */
export function channelHint(c: ChannelSummary, unread: number): string {
  if (unread) return `${unread} ${unread === 1 ? 'mensagem nova' : 'mensagens novas'}`
  const owner = c.owner.kind === 'user' ? 'você' : c.owner.name
  return c.kind === 'broadcast' ? `dono: ${owner} · sem membros fixos` : `dono: ${owner} · ${membersCount(c.members, c)}`
}

/** The rows of one kind, the newest channel first (the box puts the ones visited last on top). */
export function channelRows(list: readonly ChannelSummary[], kind: 'channel' | 'broadcast', unreadOf: (id: string) => number): PaletteRow[] {
  return list
    .filter(c => c.closed === undefined && (c.kind === 'broadcast') === (kind === 'broadcast'))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map(c => ({
      id: c.id, title: channelLabel(c), icon: 'chats-circle', info: channelHint(c, unreadOf(c.id)), paneId: channelPaneId(c.id),
      ...(c.title && c.title !== c.name ? { detail: c.title } : {}),
    }))
}
