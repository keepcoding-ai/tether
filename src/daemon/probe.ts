// The probe terminal of the update's health proof (update/health.ts): a shell that lives only to write a marker and have
// it read back. It is no slot: nothing is stored, broadcast or listed. cmd / sh, whatever the person's shell is: what is
// proved is the pty path, and neither keeps a history of the line.
import { randomBytes } from 'node:crypto'
import { withColorSupport } from '../agents/termenv.ts'
import type { LaunchPlan } from '../agents/types.ts'
import type { PtyExit, PtyHandle } from './pty.ts'

export const PROBE_TIMEOUT_MS = 15_000
/** Its name in the terminal-pane host; no slot id looks like it. */
export const PROBE_NAME = 'tether-probe'
/** Only the tail of the output is searched. */
const TAIL = 4096

export type ProbeSpawn = (plan: LaunchPlan, onData: (data: string) => void, onExit: (exit: PtyExit) => void) => Promise<PtyHandle>

/** The shell, the line typed into it and the text its OUTPUT holds (the echo of the typed line does not). */
export function probeShell(cwd: string, platform: NodeJS.Platform = process.platform): { plan: LaunchPlan; input: string; marker: string } {
  const id = randomBytes(6).toString('hex')
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  const win = platform === 'win32'
  if (!win) env.HISTFILE = '/dev/null'
  return {
    plan: { command: win ? process.env.ComSpec || 'cmd.exe' : '/bin/sh', args: win ? ['/d', '/q'] : [], cwd, env: withColorSupport(env) },
    input: win ? `echo tether^-probe-${id}\r` : `echo tether''-probe-${id}\n`,
    marker: `tether-probe-${id}`,
  }
}

/** Resolves once the marker was read back; rejects when the shell ends first or nothing comes in time. Always kills it. */
export async function runProbe(spawn: ProbeSpawn, cwd: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<void> {
  const { plan, input, marker } = probeShell(cwd)
  let out = ''
  let seen!: () => void
  let failed!: (e: Error) => void
  const read = new Promise<void>((resolve, reject) => { seen = resolve; failed = reject })
  const timer = setTimeout(() => failed(new Error(`o terminal de prova não respondeu em ${timeoutMs} ms`)), timeoutMs)
  let handle: PtyHandle | undefined
  const opening = spawn(plan, (data) => {
    out = (out + data).slice(-TAIL)
    if (out.includes(marker)) seen()
  }, () => failed(new Error('o terminal de prova terminou antes de responder')))
  try {
    await Promise.race([read, opening.then((h) => { handle = h; h.write(input); return read })])
  } finally {
    clearTimeout(timer)
    if (handle) await handle.kill()
    else void opening.then((h) => h.kill(), () => {}) // it opened too late, or not at all
  }
}
