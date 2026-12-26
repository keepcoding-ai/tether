// The efforts, for beings (agents that live outside the tether): what `effort` means in a being's reach, the efforts as a caller
// with a sight sees them, and what of an effort it is not told (the desk and the channel it does not reach).
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import { hasPersonsPower } from '../../channels/daemon/beings.ts'
import { seenBy, type Sight } from '../../channels/daemon/sight.ts'
import type { EffortsCtx } from './ops.ts'
import type { EffortsStore } from './store.ts'

/**
 * Teaches the kind `effort`: with total reach, every effort there is; without, the ones that are the being's or of a pane it
 * reaches (owner, or who made it), and those whose channel or desk it reaches. The record not open yet: none.
 */
export function teachEfforts(api: Pick<TetherDaemon, 'delivery'> & Partial<Pick<TetherDaemon, 'reach'>>, store: () => Pick<EffortsStore, 'peek'> | undefined): IDisposable[] {
  const { reach } = api
  if (!reach) return []
  return [reach.teach('effort', (being, id) => {
    const s = store()?.peek(id)
    if (!s) return false
    if (hasPersonsPower(api, being)) return true
    return [s.owner, s.createdBy].some((who) => who !== undefined && who !== '' && (who === being || reach.sees(being, { kind: 'pane', id: who })))
      || (s.channel !== undefined && reach.sees(being, { kind: 'channel', id: s.channel }))
      || (s.desk !== undefined && reach.sees(being, { kind: 'desk', id: s.desk }))
  })]
}

/** The efforts as the caller with this sight sees them: one it does not reach is not there. `whole` is the ctx without it. */
export function effortsSeenBy(ctx: EffortsCtx, sight: Sight): EffortsCtx {
  const { store } = ctx
  return {
    ...seenBy(ctx, sight), whole: ctx,
    store: {
      ...store,
      get: async (id) => { await store.ready; return sight.sees('effort', id) ? store.get(id) : undefined },
      list: (q) => store.list(q, (s) => sight.sees('effort', s.id)),
    },
  }
}

type Told = { desk?: string; deskName?: string; deskGone?: true; channel?: string }

/** An effort as it is told to the caller: without the desk and the channel it does not reach. */
export function toldEffort<T extends Told>(sight: Sight | undefined, e: T): T {
  if (!sight) return e
  const out = { ...e }
  if (out.desk !== undefined && !sight.sees('desk', out.desk)) { delete out.desk; delete out.deskName; delete out.deskGone }
  if (out.channel !== undefined && !sight.sees('channel', out.channel)) delete out.channel
  return out
}

/** The changes of a desk or a channel, as told to the caller: the ones it does not reach are not named. */
export function toldActivity<T extends { kind: string; field?: string; from?: string; to?: string; text?: string }>(sight: Sight | undefined, entries: readonly T[]): T[] {
  if (!sight) return [...entries]
  return entries.map((e) => {
    if (e.field !== 'desk' && e.field !== 'desk-owner' && e.field !== 'channel') return e
    const { from, to, text: _text, ...rest } = e
    const seen = (v: string | undefined): boolean => v !== undefined && e.field !== 'desk-owner' && sight.sees(e.field!, v)
    return { ...rest, ...(seen(from) ? { from } : {}), ...(seen(to) ? { to } : {}) } as T
  })
}
