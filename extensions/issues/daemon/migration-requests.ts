// The screen's two requests about the issues leaving for the folder that travels (travel.ts), the person's alone: `migration` answers
// how it is, and `migration-answer` takes what she said of the secrets it found, `{ allow: [ids], hide: [ids] }`, one or many at a time,
// and `go: true`, with them or alone, once each has its answer: only that sets it going. The event `migration` tells while it moves.
import type { IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import { DoorError } from '../../../src/daemon/door/port.ts'
import type { ExtRequestContext } from '../../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../../src/daemon/ext-api.ts'
import type { ErrorCode } from '../../../src/daemon/protocol.ts'
import { TRAVEL_TITLE } from '../../sync/manifest.ts'
import { IssueError } from '../rules.ts'
import type { MigrationState, Travel } from './travel.ts'

export const MIGRATION = 'migration'
export const MIGRATION_ANSWER = 'migration-answer'

const isIds = (v: unknown): v is string[] | undefined => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'))

export function wireMigration(api: Pick<TetherDaemon, 'requests'>, travel: () => Pick<Travel, 'state' | 'answer'> | undefined, on: () => boolean): IDisposable[] {
  const person = (ctx: ExtRequestContext): void => {
    if (ctx.client !== 'app' && ctx.client !== 'remote') throw new DoorError('not-moderator' as ErrorCode, 'só a pessoa (no app ou de longe) decide se as issues viajam')
  }
  /** With the setting off at this start, nothing of the carrying exists: only what the setting says now. */
  const off = (): MigrationState => {
    const now = on()
    return { on: now, ...(now ? { note: 'Ligado: as issues são levadas no próximo início do tether.' } : {}), record: 'today', moving: false, waiting: 0, left: [], findings: [], unread: 0, taken: [] }
  }
  return [
    api.requests.handle<MigrationState>(MIGRATION, async (_args, ctx) => { person(ctx); return travel()?.state() ?? off() }),
    api.requests.handle<MigrationState>(MIGRATION_ANSWER, async (args, ctx) => {
      person(ctx)
      const { allow, hide, go } = (args ?? {}) as { allow?: unknown; hide?: unknown; go?: unknown }
      try {
        if (!isIds(allow) || !isIds(hide) || (go !== undefined && typeof go !== 'boolean') || !(allow?.length || hide?.length || go)) throw new IssueError('bad-arg', 'migration-answer pede allow (viaja) e hide (fica só nesta máquina), listas de ids dos achados, ao menos uma com algo, ou go: true (levar agora)')
        const t = travel()
        if (!t) throw new IssueError('bad-state', `as issues não estão sendo levadas; nada espera resposta. Ligue "${TRAVEL_TITLE}" e reinicie o tether`)
        return await t.answer({ ...(allow ? { allow } : {}), ...(hide ? { hide } : {}), ...(go ? { go } : {}) })
      } catch (e) {
        if (e instanceof IssueError) throw new DoorError(e.code as ErrorCode, e.message)
        throw e
      }
    }),
  ]
}
