// How tether-ptyd says goodbye, and how the next boot learns whether the last one did. The JS side can see a clean exit, a
// signal and an uncaught error; a native crash (node-pty / conpty) passes through none of them. So the host keeps a beat
// file (<home>/tether-ptyd.beat.json): rewritten every few seconds while it runs, and a last time from the `exit` event
// with state "exit". The next boot reads it: state "exit" says how the previous left; state "running" says it vanished
// without a goodbye (native fault, kill -9, power). Pure functions here; the only sync fs is the final write in `exit`.
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Beat {
  pid: number
  version: string
  startedAt: number
  t: number
  state: 'running' | 'exit'
  /** Why it left, when state is "exit": the last reason the host logged, else "no reason logged". */
  reason?: string
  code?: number
}

export function beatPath(home: string): string {
  return join(home, 'tether-ptyd.beat.json')
}

export function buildBeat(b: Beat): string {
  return JSON.stringify(b)
}

export function parseBeat(text: string | undefined): Beat | undefined {
  if (!text) return undefined
  try {
    const o = JSON.parse(text) as Partial<Beat>
    if (typeof o.pid !== 'number' || typeof o.t !== 'number' || (o.state !== 'running' && o.state !== 'exit')) return undefined
    return o as Beat
  } catch { return undefined }
}

/** One log line about the previous instance, from its beat file (undefined = none, a first boot). */
export function judgePrevious(text: string | undefined, now: number): string {
  const b = parseBeat(text)
  if (!b) return 'previous instance: no beat file (first boot, or it never beat)'
  const ago = `${Math.max(0, Math.round((now - b.t) / 1000))}s ago`
  const up = b.startedAt ? `, up ${Math.max(0, Math.round((b.t - b.startedAt) / 1000))}s` : ''
  if (b.state === 'exit') return `previous instance pid ${b.pid} (v${b.version}) left: ${b.reason ?? 'no reason logged'}, code ${b.code ?? '?'} (${ago}${up})`
  return `previous instance pid ${b.pid} (v${b.version}) died WITHOUT GOODBYE: last beat ${ago}${up} (no exit event: native fault, hard kill or power loss)`
}

/** The line the `exit` event logs. */
export function exitLine(code: number, reason: string | undefined): string {
  return `process exit: code ${code}, ${reason ?? 'no reason logged'}`
}

export interface ExitTrace {
  /** Remembers why the host is leaving; the first reason is the cause, later ones are echoes. */
  note(reason: string): void
  /** The `exit` listener body. Synchronous: the process is going down. */
  onExit(code: number): void
}

/** Sync writes only at death: the `exit` event allows nothing async. Never throws. */
export function makeExitTrace(o: { logPath: string; beatFile: string; pid: number; version: string; startedAt: number; now?: () => number }): ExitTrace {
  const now = o.now ?? Date.now
  let reason: string | undefined
  let done = false
  return {
    note(r) { reason ??= r },
    onExit(code) {
      if (done) return
      done = true
      try {
        appendFileSync(o.logPath, `${new Date(now()).toISOString()} [${o.pid}] ${exitLine(code, reason)}\n`)
        writeFileSync(o.beatFile, buildBeat({ pid: o.pid, version: o.version, startedAt: o.startedAt, t: now(), state: 'exit', code, ...(reason ? { reason } : {}) }))
      } catch { /* disk gone: nothing left to do */ }
    },
  }
}
