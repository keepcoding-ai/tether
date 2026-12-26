// The issues, for beings (agents that live outside the tether): what `issue` means in a being's reach, and what of an issue the
// caller does not reach is left out of what it reads. Which references it may name is asked where each is resolved (ops.ts).
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { Channel } from '../../channels/rules.ts'
import { agentOwnerOf, isMember } from '../../channels/rules.ts'
import { hasPersonsPower } from '../../channels/daemon/beings.ts'
import type { Sight } from '../../channels/daemon/sight.ts'
import type { Summary } from '../schema.ts'
import type { IssuesStore } from './store.ts'

/**
 * Teaches the kind `issue`: with total reach, every issue there is; without, the ones that are the being's or of a pane it reaches
 * (owner, whom it is for, or who opened it), and those tied to a channel or living in a desk it reaches. The record not open yet: none.
 */
export function teachIssues(api: Pick<TetherDaemon, 'delivery'> & Partial<Pick<TetherDaemon, 'reach'>>, store: () => Pick<IssuesStore, 'tiesOf'> | undefined): IDisposable[] {
  const { reach } = api
  if (!reach) return []
  return [reach.teach('issue', (being, id) => {
    const ties = store()?.tiesOf(id)
    if (!ties) return false
    if (hasPersonsPower(api, being)) return true
    return [ties.owner, ties.to, ties.openedBy].some((who) => who !== undefined && (who === being || reach.sees(being, { kind: 'pane', id: who })))
      || (ties.channel !== undefined && reach.sees(being, { kind: 'channel', id: ties.channel }))
      || (ties.desk !== undefined && reach.sees(being, { kind: 'desk', id: ties.desk }))
  })]
}

/** A room the caller reaches, or is itself in. */
export const seesRoom = (sight: Sight, ch: Channel): boolean => sight.sees('channel', ch.id) || isMember(ch, sight.self) || agentOwnerOf(ch) === sight.self

/** The summary without the desk and the channel the caller does not reach. `room`: the issue's channel, when the channels know it. */
export function seenSummary(sight: Sight | undefined, s: Summary, room: Channel | undefined): Summary {
  if (!sight) return s
  const { desk, channel, channelAt, ...rest } = s
  return {
    ...rest, ...(desk !== undefined && sight.sees('desk', desk) ? { desk } : {}),
    ...(channel !== undefined && room !== undefined && seesRoom(sight, room) ? { channel, ...(channelAt === undefined ? {} : { channelAt }) } : {}),
  }
}
