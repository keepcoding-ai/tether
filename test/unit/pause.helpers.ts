// Shared bits of the pause tests: the agent's authenticated answer and its own report of a turn's start or end.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { slotAttentionPath } from '../../src/core/paths.ts'
import type { PauseEntry } from '../../src/daemon/pause.ts'
import type { Daemon } from '../../src/daemon/server.ts'

export interface Answer { slotId: string; batchId: string; kind: 'ack' | 'done' | 'more'; text: string; minutes?: number }
export interface Answered { ok: boolean; reason?: string; entry?: PauseEntry }

/** What the pause extension's verbs end in, after the identity was proven: the daemon's own transition (SlotPort.pauseAnswer). */
export async function tryAnswer(daemon: Daemon, answer: Answer): Promise<Answered> {
  return (daemon as unknown as { pauseAnswer(a: Answer): Promise<Answered> }).pauseAnswer(answer)
}

/** The same, expected to be taken. */
export async function answerPause(daemon: Daemon, answer: Answer): Promise<PauseEntry> {
  const r = await tryAnswer(daemon, answer)
  assert.equal(r.ok, true, `answer ${answer.kind} taken (${r.reason ?? ''})`)
  return r.entry!
}

/** What a `done` report says runs in the background: nothing. */
export const NOTHING = { tasks: 0, crons: 0 }

/** The engine's attention report, as its hook writes it; `background` only goes in a `done` of a newer hook. */
export function reportTurn(home: string, slotId: string, kind: 'start' | 'done' | 'waiting', more: Record<string, unknown> = {}): void {
  writeFileSync(slotAttentionPath(home, slotId), JSON.stringify({ ts: new Date().toISOString(), kind, ...more }))
}
