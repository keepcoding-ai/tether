// node-pty 1.1 on Windows starts one worker_threads.Worker per terminal (lib/windowsConoutConnection.js) running
// lib/worker/conoutSocketWorker.js: it connects to the ConPTY output pipe and relays it to a local pipe server, so
// ClosePseudoConsole cannot deadlock the main thread. A whole V8 isolate with default limits costs ~19 MB private per
// terminal; most of it is the young generation reservation and the 4 MB stack. This wraps the Worker constructor
// read by node-pty (the CommonJS `worker_threads` exports object, looked up at each `new`) so that only that script
// gets lean resourceLimits; every other Worker is built with its arguments untouched.
// Measured (Node 24, 8 idle relay-shaped workers): defaults 19.5 MB each; young 2 / old 16 / stack 1 -> 12.6 MB;
// old 6 or below runs out of heap at startup, so 16 keeps more than 2x headroom for bursts of output.
import { createRequire } from 'node:module'

export const CONOUT_WORKER_LIMITS = Object.freeze({ maxYoungGenerationSizeMb: 2, maxOldGenerationSizeMb: 16, stackSizeMb: 1 })

const CONOUT_SCRIPT = /[\\/]node-pty[\\/]lib[\\/]worker[\\/]conoutSocketWorker\.js$/i
const INSTALLED = Symbol.for('tether.conoutWorkerLimits')

/** True when a Worker filename (string path, file: URL string or URL) is node-pty's conout relay script. */
export function isConoutWorkerScript(filename: unknown): boolean {
  let s: string
  if (filename instanceof URL) s = filename.pathname
  else if (typeof filename === 'string') s = filename
  else return false
  return CONOUT_SCRIPT.test(s)
}

type WorkerModule = { Worker: new (filename: unknown, options?: Record<string, unknown>) => object }

/**
 * Replaces `mod.Worker` (default: the process's `worker_threads`) with a subclass that adds CONOUT_WORKER_LIMITS to
 * the conout relay script and passes anything else through as given. Limits set explicitly by the caller win.
 * Idempotent. Returns false when it was already installed.
 */
export function installConoutWorkerLimits(mod: WorkerModule = createRequire(import.meta.url)('node:worker_threads') as WorkerModule): boolean {
  const current = mod.Worker as WorkerModule['Worker'] & { [INSTALLED]?: true }
  if (current[INSTALLED]) return false
  const Base = current
  class LimitedWorker extends Base {
    constructor(...args: [filename: unknown, options?: Record<string, unknown>]) {
      if (isConoutWorkerScript(args[0])) {
        const options = args[1] ?? {}
        const own = (options.resourceLimits ?? {}) as Record<string, unknown>
        super(args[0], { ...options, resourceLimits: { ...CONOUT_WORKER_LIMITS, ...own } })
      } else {
        super(...args)
      }
    }
  }
  Object.defineProperty(LimitedWorker, 'name', { value: 'Worker' })
  Object.defineProperty(LimitedWorker, INSTALLED, { value: true })
  mod.Worker = LimitedWorker
  return true
}
