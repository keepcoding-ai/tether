// The tab's flip between the issue and its channel, as data and words: which view a saved tab wants, when the flip is offered, which
// view is in force, what the person's wish becomes when the issue's channel changes, and the words of the switch and of its ⋯ row.
// No DOM, no clock, no requests: the tab draws and mounts what these say.
import type { ContextMenuEntry } from '../../../app/renderer/ext-api.ts'
import { PEEK_ID } from '../../../app/renderer/tab-menu-basics.ts'
import { channelHere } from '../away-rules.ts'
import type { Summary } from '../schema.ts'
import type { ChannelInfo } from './channel-rules.ts'

/** What the tab shows in its body: the issue's own sections or the channel's view. */
export type PaneView = 'issue' | 'channel'

/** The view a tab saved in its params; anything else is the issue. */
export const viewOf = (raw: unknown): PaneView => ((raw as { view?: unknown } | null | undefined)?.view === 'channel' ? 'channel' : 'issue')

/** The channel the flip stands for: the issue's, when the directory knows it and it is not closed. Undefined: no flip is offered. */
export function flipChannel(channel: string | undefined, list: readonly ChannelInfo[]): ChannelInfo | undefined {
  if (channel === undefined) return undefined
  const room = list.find((c) => c.id === channel)
  return room && !room.closed ? room : undefined
}

/** The view in force: the person's wish, as long as the flip is offered (it is not: the issue). */
export const effectiveView = (want: PaneView, offered: boolean): PaneView => (offered ? want : 'issue')

/**
 * What the wish becomes when the issue's channel is read again. `known`: a channel was read before for this tab (a first reading keeps
 * what a restored tab asked). A channel swapped or untied takes the wish back to the issue: the old view is gone with its channel.
 */
export const wishAfter = (want: PaneView, known: boolean, before: string | undefined, now: string | undefined): PaneView =>
  known && before !== now ? 'issue' : want

/** The words of the two ends of the switch (always the same two) and their tooltips, which name the channel. */
export const FLIP_WORD = { issue: 'issue', channel: 'canal' } as const
export const flipTips = (channelName: string): { issue: string; channel: string } => ({ issue: 'Ver a issue', channel: `Ver o canal #${channelName}` })

/**
 * The view a tab's chip stands for, before or without its content: the saved wish, while the issue's channel still takes the flip.
 * `summary` undefined or an empty `list`: the issue or the channels were not read yet, so the wish is believed.
 */
export const chipView = (params: unknown, summary: { channel?: string | undefined; away?: Summary['away'] } | undefined, list: readonly ChannelInfo[]): PaneView =>
  effectiveView(viewOf(params), summary === undefined || (list.length === 0 && channelHere(summary) !== undefined) || flipChannel(channelHere(summary), list) !== undefined)

/** The ⋯ row for the flip: it names where it goes, with a stable id. */
export function flipRow(view: PaneView): { id: string; icon: string; label: string } {
  return view === 'issue'
    ? { id: 'issues.flip', icon: 'chats-circle', label: 'Alternar para o canal' }
    : { id: 'issues.flip', icon: 'flag', label: 'Alternar para a issue' }
}

/**
 * The tab menu's rows as the issue's header takes them: Espiar without its pin. Every guide's bar shows it by default (bar-menu-rows.ts
 * TAB_PRESET); this header has the flip and the ⋯ alone, so it stays a row of the ⋯ until the person pins it.
 */
export const headTabRows = (rows: readonly ContextMenuEntry[]): ContextMenuEntry[] =>
  rows.map((r) => { if (r === 'sep' || r.id !== PEEK_ID) return r; const { pin: _pin, ...rest } = r; return rest })

/** The other view. */
export const otherView = (v: PaneView): PaneView => (v === 'issue' ? 'channel' : 'issue')
