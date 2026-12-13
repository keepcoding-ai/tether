// The fullscreen canary shared by every e2e that runs a real Claude: Claude Code writes `fullscreenAutoDisabled`
// into the global ~/.claude.json after a boot strike (a fullscreen session that dies within 10 s). The file is
// shared with the person's own sessions and older runs, so only a mark written DURING this run fails a test.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The mark Claude Code keeps: `{ at, strikes, ... }`. */
export interface FullscreenMark { at?: unknown; [k: string]: unknown }

export interface CanaryRun { startMs: number; markAtStart: FullscreenMark | undefined }

function readFullscreenMark(): FullscreenMark | undefined {
  const p = join(homedir(), '.claude.json')
  const cfg = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown> : {}
  return cfg.fullscreenAutoDisabled as FullscreenMark | undefined
}

/** Call at module load of each test file: its own run start and the mark as it was then. */
export function startCanaryRun(): CanaryRun {
  return { startMs: Date.now(), markAtStart: readFullscreenMark() }
}

/** Pure rule: true when `mark` was written during the run (appeared since the start, or stamped after it, or unreadable time). */
export function markFromThisRun(mark: FullscreenMark | undefined, run: CanaryRun): boolean {
  if (!mark) return false
  if (!run.markAtStart) return true
  const raw = mark.at
  // Claude Code stores epoch milliseconds (number); older/other writers may use a date string.
  const at = typeof raw === 'number' ? raw : typeof raw === 'string' ? Date.parse(raw) : Number.NaN
  return !Number.isFinite(at) || at > run.startMs
}

/** The canary assertion: fails only on a mark from this run; an older one is logged and not counted. */
export function assertNoFullscreenMark(run: CanaryRun): void {
  const mark = readFullscreenMark()
  if (!mark) return
  if (markFromThisRun(mark, run)) assert.fail(`fullscreenAutoDisabled was set during this run (at ${String(mark.at)}): a Claude session died before 10 s of life; run /tui fullscreen`)
  console.log(`fullscreenAutoDisabled predates this run (at ${String(mark.at)}); not counted`)
}
