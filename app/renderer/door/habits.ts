// The app's way to tell tetherd what was opened where (`habit`) and to read the habits back (`habits`): the service keeps them
// (src/daemon/door/habits.ts), the app only reports what the person opened, in the desk where the pane was born.
// A daemon that errs or is not there is "no answer": nothing is thrown, the app goes on.
import type { Reply } from '../../../src/daemon/protocol.ts'
import type { NoteDestination } from '../../../src/core/desk-habits.ts'
import type { RequestBody } from '../../shared/api.ts'

type Ask = (body: RequestBody) => Promise<Reply>
export type HabitsAnswer = NonNullable<Extract<Reply, { t: 'ok' }>['habits']>

export class HabitClient {
  private readonly ask: Ask
  constructor(ask: Ask) { this.ask = ask }

  /** The folder, profile and/or note destination opened in the desk (`deskId` absent: only the overall habit). True when the service took it. */
  async note(what: { deskId?: string; folder?: string; profileId?: string; note?: NoteDestination }): Promise<boolean> {
    try { return (await this.ask({ t: 'habit', ...what })).t === 'ok' } catch { return false }
  }

  /** The app's old list of recent profiles (newest first), handed over once; true when the service took it. */
  async migrate(profiles: readonly string[]): Promise<boolean> {
    try { return (await this.ask({ t: 'habit', profiles: [...profiles] })).t === 'ok' } catch { return false }
  }

  async habits(deskId?: string): Promise<HabitsAnswer | undefined> {
    try {
      const r = await this.ask({ t: 'habits', ...(deskId !== undefined ? { deskId } : {}) })
      return r.t === 'ok' ? r.habits : undefined
    } catch { return undefined }
  }
}
