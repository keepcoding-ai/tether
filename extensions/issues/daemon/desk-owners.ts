// Who owns each desk, for the screen of the issues. The fact is for-agents' (`deskOwnerFeed`, a reading module anyone may read, as
// the channels extension does); the renderer of this extension cannot see it, so the daemon serves it: the request `desk-owners`
// answers { [deskId]: ownerSlotId } and the event `desk-owners` tells each change. No timer: the feed pushes, this only forwards.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { deskOwnerFeed, type DeskOwnerFeed } from '../../for-agents/desk-owners.ts'

export const DESK_OWNERS = 'desk-owners'

/** The answer of the request, and the payload of the event when the feed (re)activates. */
export type DeskOwnerMap = Record<string, string>
/** The payload of the event: one desk changed (`owner` absent: it has no owner now), or the whole map after an activation. */
export type DeskOwnersEvent = { deskId: string; owner?: string } | { all: DeskOwnerMap }

type Feed = Pick<DeskOwnerFeed, 'all' | 'onDidChange' | 'onDidActivate'>

/** The owners that command their desks: a struck mark (`ended`) is a desk nobody commands through. */
export function ownersOf(feed: Pick<DeskOwnerFeed, 'all'>): DeskOwnerMap {
  const out: DeskOwnerMap = {}
  for (const f of feed.all()) if (!f.ended) out[f.deskId] = f.owner
  return out
}

/** The request and the event over `feed` (the feed is a parameter, as in channels' requests). */
export function wireDeskOwners(api: Pick<TetherDaemon, 'requests' | 'events'>, feed: Feed = deskOwnerFeed): IDisposable[] {
  const emit = (e: DeskOwnersEvent): void => { api.events.emit(DESK_OWNERS, e) }
  return [
    // Only the person's screen asks, as the other requests of the issues.
    api.requests.handle<DeskOwnerMap>(DESK_OWNERS, async (_args, ctx: ExtRequestContext) => {
      if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) faz pedidos de issues')
      return ownersOf(feed)
    }),
    feed.onDidChange((deskId, fact) => { emit(fact && !fact.ended ? { deskId, owner: fact.owner } : { deskId }) }),
    feed.onDidActivate(() => { emit({ all: ownersOf(feed) }) }),
  ]
}
