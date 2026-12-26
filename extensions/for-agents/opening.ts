// The wait for the prompt of a pane just opened (tether for agents), shared by every conductor's `boot`: one loop that looks at the
// screen until the engine's prompt is there or the pane ends. A conductor gives only its look: what its prompt is, and which
// first-open dialogs it answers. There is no give-up: a pane whose prompt was not seen is not ready, however long it takes.
//
// A screen that is not the prompt and stands still for STANDING_MS, with words on it, is a question of the agent: it is told once
// (`OpeningWatch.standing`). A blank screen, or one still changing, is a slow opening and is told to nobody.
import { slotIsLive } from '../../app/shared/agent-info.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { ConductError, type ConductorContext, type ScreenText } from './conductor-api.ts'

/** How often the screen is looked at: often at first, less once the opening took EAGER_MS. */
export const LOOK_MS = 300
export const EAGER_MS = 90_000
export const SLOW_LOOK_MS = 3_000
/** The same screen for this long, with no prompt, is a question. */
export const STANDING_MS = 10_000

export interface OpeningClock { now(): number; sleep(ms: number): Promise<void> }
const realClock: OpeningClock = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

/** Who follows an opening. */
export interface OpeningWatch {
  /** The opening stands on a screen that is not the prompt: its rows, blank ones left out. Once per screen. */
  standing?(rows: string[]): void
  /** True ends the wait (the extension is going away). */
  stopped?(): boolean
  clock?: OpeningClock
}

/** How the wait ended: the prompt was seen, the pane ended first, or it was stopped. */
export type OpeningEnd = 'prompt' | 'ended' | 'stopped'

/** One look of the engine's conductor: `prompt`, or how long to wait after what it did, or nothing. */
export type OpeningLook = (read: ScreenText, slot: SlotState) => Promise<'prompt' | { waitMs: number } | undefined>

/** The pane has a process, or was put to sleep and comes back with what waits for it. */
const lives = (slot: SlotState): boolean => slotIsLive(slot) || slot.want === 'asleep' || slot.want === 'suspended'

/** What makes a screen another one: its words. The cursor of a list moving is the same question. */
const wordsOf = (rows: readonly string[]): string => rows.map((r) => r.replace(/^[\s│❯›>]+/, '').trimEnd()).join('\n')

export async function untilPrompt(ctx: ConductorContext, look: OpeningLook, watch: OpeningWatch = {}): Promise<OpeningEnd> {
  const clock = watch.clock ?? realClock
  const start = clock.now()
  const told = new Set<string>()
  let words = ''
  let since = start
  let failure: string | undefined
  /** `with-user` and `not-commanded` (the app puts the pane in the owner's desk a moment after `open`) pass by themselves; the rest is logged once. */
  const tried = async <T>(act: () => Promise<T>): Promise<T | undefined> => {
    try { return await act() } catch (e) {
      const why = (e as Error | null)?.message ?? String(e)
      if (!(e instanceof ConductError) && why !== failure) ctx.log(`boot: a tela não pôde ser lida ou respondida (${why}); continua esperando`)
      failure = why
      return undefined
    }
  }
  for (;;) {
    if (watch.stopped?.()) return 'stopped'
    const slot = ctx.slot()
    if (!slot || !lives(slot)) return 'ended'
    let waitMs = clock.now() - start < EAGER_MS ? LOOK_MS : SLOW_LOOK_MS
    const read = slotIsLive(slot) ? await tried(() => ctx.screen()) : undefined
    if (read) {
      const rows = (read.rowText ?? read.screen).map((r) => r.trimEnd()).filter((r) => r !== '')
      const now = wordsOf(rows)
      if (now !== words) { words = now; since = clock.now() }
      const seen = await tried(() => look(read, slot))
      if (seen === 'prompt') return 'prompt'
      if (seen) waitMs = seen.waitMs
      if (clock.now() - since >= STANDING_MS && /\p{L}/u.test(words) && !told.has(words)) {
        told.add(words)
        watch.standing?.(rows)
      }
    }
    await clock.sleep(waitMs)
  }
}
