// The pad "Computador" on the agent-resources mold (app/renderer/resource-pad.ts): a computer-use session (sessions.ts) as the
// mold's record, the adapter over the sessions' lifecycle on the pipe (wire.ts: resources, sessions {reserved}, restore, empty,
// release), and the rules of the replay (replay.ts): which screen each step shows, where the keys move, what the action list
// keeps in view. Pure: the unit tests run these as they are.
import type { PadCounts, ResourceAdapter, ResourceRecord } from '../../app/renderer/resource-pad-rules.ts'
import type { ResourceCounts } from '../../app/shared/resource-life.ts'
import { CLOSE_REASON_TEXT } from '../../app/shared/resource-lease.ts'
import type { JournalEntry } from './journal.ts'
import type { ComputerSession } from './sessions.ts'

/** The header's words: "1 ativa · 12 encerradas · 3 na lixeira". */
export const SESSION_WORDS = {
  active: ['ativa', 'ativas'],
  closed: ['encerrada', 'encerradas'],
  reserved: ['na lixeira', 'na lixeira'],
} as const satisfies { active: readonly [string, string]; closed: readonly [string, string]; reserved: readonly [string, string] }

const pad2 = (n: number): string => String(n).padStart(2, '0')
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** When a session started: '14:03' on the same day as `now`, else '05/12 14:03'. Local time. */
export function startText(at: number, now: number): string {
  const d = new Date(at)
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return sameDay(d, new Date(now)) ? hm : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${hm}`
}

/** How long a session ran, first to last action: '< 1 min', '12 min', '1 h 05 min'. */
export function durationText(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000)
  if (min < 1) return '< 1 min'
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h ${pad2(min % 60)} min`
}

export const actionsText = (n: number): string => (n === 1 ? '1 ação' : `${n} ações`)
/** After the duration of an earlier session (lines recorded before sessions existed, sessions.ts legacy). */
export const LEGACY_MARK = 'anterior'
export const failuresText = (n: number): string => (n === 1 ? '1 falha' : `${n} falhas`)

/** A session's name where the row is not (the replay's bar, the Lixeira): 'Sessão das 14:03' / 'Sessão de 05/12 14:03'. */
export function sessionTitle(startedAt: number, now: number): string {
  const t = startText(startedAt, now)
  return t.length <= 5 ? `Sessão das ${t}` : `Sessão de ${t}`
}

/** The thumbnail's key in the pad's cache: one slot's file name. */
export const shotKey = (slotId: string, name: string): string => `${slotId}/${name}`

/**
 * A session as the mold's record: its group is its agent, its time is its start (a session never jumps in its group while the
 * agent acts), the duration and the count of actions are the shown texts, and what else the row shows (the failures, the
 * last screen) goes in `sig`, so the row is redrawn only when one of them changes.
 */
export function sessionRecord(s: ComputerSession, now: number): ResourceRecord {
  return {
    id: s.id, owner: s.slotId, state: s.state, title: sessionTitle(s.startedAt, now), sub: s.legacy ? `${durationText(s.lastAt - s.startedAt)} · ${LEGACY_MARK}` : durationText(s.lastAt - s.startedAt),
    at: s.state === 'deleted' ? (s.deletedAt ?? s.lastAt) : s.startedAt, badge: actionsText(s.actions),
    sig: `${s.failures ?? 0}|${s.lastShot ?? ''}`,
    ...(s.state === 'closed' && s.closedBy ? { closedNote: CLOSED_BY[s.closedBy] } : {}),
  }
}

/** Who closed a session and why, for its row in the closed view. */
/** The reasons of the closed view (CLOSE_REASON_TEXT): idle past the window and past the hour are both the lease running out. */
const CLOSED_BY: Record<NonNullable<ComputerSession['closedBy']>, string> = {
  agent: CLOSE_REASON_TEXT.done, idle: CLOSE_REASON_TEXT.expired, expired: CLOSE_REASON_TEXT.expired, ended: CLOSE_REASON_TEXT.gone, user: CLOSE_REASON_TEXT.user,
}

/** The sessions' lifecycle on the pipe, as the renderer asks it (a fake over a real ComputerSessions in the units). */
export interface ComputerResourceService {
  counts(): Promise<ResourceCounts>
  reserved(): Promise<ComputerSession[]>
  restore(id: string): Promise<boolean>
  empty(ids?: readonly string[]): Promise<string[]>
  release(slotId: string, ids: readonly string[]): Promise<number>
}

/** The mold's adapter over the sessions' lifecycle. */
export function computerAdapter(svc: ComputerResourceService, now: () => number = Date.now): ResourceAdapter {
  return {
    counts: (): Promise<PadCounts> => svc.counts(),
    async reserved() {
      const t = now()
      return (await svc.reserved()).filter(s => s.state === 'deleted').map(s => sessionRecord(s, t)).sort((a, b) => b.at - a.at)
    },
    restore: id => svc.restore(id),
    emptyReserved: async ids => (await svc.empty(ids)).length,
    release: (owner, ids) => svc.release(owner, ids),
  }
}

// ── The replay ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// A step is one action of the session, oldest first. The screen a step shows is the newest capture at or before it: an action
// without a capture of its own (a click, a key) shows the screen as the agent last saw it.

/** For each step, the step whose capture it shows (-1: no capture yet). One pass. */
export function framesOf(entries: readonly Pick<JournalEntry, 'shots'>[]): Int32Array<ArrayBuffer> {
  const out = new Int32Array(entries.length)
  let last = -1
  for (let i = 0; i < entries.length; i++) {
    const shots = entries[i]!.shots
    if (Array.isArray(shots) && shots.some(n => typeof n === 'string')) last = i
    out[i] = last
  }
  return out
}

/** The capture a step shows: the newest file name of the step it points at. */
export function frameName(entries: readonly Pick<JournalEntry, 'shots'>[], frames: Int32Array, step: number): string | undefined {
  const at = frames[step] ?? -1
  if (at < 0) return undefined
  const shots = (entries[at]!.shots ?? []).filter(n => typeof n === 'string')
  return shots.at(-1)
}

export const clampStep = (step: number, count: number): number => (count <= 0 ? 0 : Math.min(count - 1, Math.max(0, Math.floor(step))))

/** Where a key moves the replay: ←/→ one step, Home/End the ends, PageUp/PageDown ten; undefined: not a replay key. */
export function stepForKey(key: string, step: number, count: number): number | undefined {
  const to = key === 'ArrowLeft' ? step - 1 : key === 'ArrowRight' ? step + 1 : key === 'Home' ? 0 : key === 'End' ? count - 1
    : key === 'PageUp' ? step - 10 : key === 'PageDown' ? step + 10 : undefined
  return to === undefined ? undefined : clampStep(to, count)
}

/** The action list's scroll that keeps row `step` in view (the same scroll when it is already in view). Arithmetic only. */
export function scrollToShow(step: number, scrollTop: number, viewport: number, rowHeight: number): number {
  const top = step * rowHeight
  if (top < scrollTop) return top
  if (viewport > 0 && top + rowHeight > scrollTop + viewport) return top + rowHeight - viewport
  return scrollTop
}

/** The step's position line: '3 de 30'. */
export const positionText = (step: number, count: number): string => (count <= 0 ? '0 de 0' : `${step + 1} de ${count}`)
