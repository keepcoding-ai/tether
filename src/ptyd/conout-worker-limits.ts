// node-pty 1.1 on Windows starts one worker_threads.Worker per terminal (lib/windowsConoutConnection.js) running
// lib/worker/conoutSocketWorker.js: it connects to the ConPTY output pipe and relays it to a local pipe server, so
// ClosePseudoConsole cannot deadlock the main thread. A whole V8 isolate per terminal cost ~12 MB private even with lean
// limits. This wraps the Worker constructor read by node-pty (the CommonJS `worker_threads` exports object, looked up at
// each `new`) so that the conout script gets a ConoutSession of the process's one shared hub (./conout-hub.ts) instead
// of its own isolate; every other Worker is built by the original constructor with its arguments untouched.
// node-pty touches only `on('message')` and `terminate()` of that Worker, src/daemon/pty.ts adds `on('error')`; the
// contract test (test/unit/ptyd.conout-contract.test.ts) fails if node-pty starts using anything else.
import { createRequire } from 'node:module'
import { ConoutHub, type ConoutSession, type HubWorkerCtor } from './conout-hub.ts'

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

/** The conout pipe name node-pty passes as `workerData.conoutPipeName`, when present. */
function conoutPipeName(options: unknown): string | undefined {
  const data = (options as { workerData?: { conoutPipeName?: unknown } } | undefined)?.workerData
  return typeof data?.conoutPipeName === 'string' ? data.conoutPipeName : undefined
}

/**
 * Replaces `mod.Worker` (default: the process's `worker_threads`) with a Proxy of it: `new` on node-pty's conout script
 * returns a session of one shared hub; anything else is `Reflect.construct` on the original. Idempotent: returns
 * undefined when it was already installed, else the hub (created now, its thread only on the first terminal).
 * `makeHub` is for tests.
 */
export function installConoutWorkerLimits(
  mod: WorkerModule = createRequire(import.meta.url)('node:worker_threads') as WorkerModule,
  makeHub: (Base: HubWorkerCtor) => ConoutHub = (Base) => new ConoutHub(Base),
): ConoutHub | undefined {
  const Base = mod.Worker as WorkerModule['Worker'] & { [INSTALLED]?: true }
  if (Base[INSTALLED]) return undefined
  const hub = makeHub(Base as unknown as HubWorkerCtor)
  const Shared = new Proxy(Base, {
    construct(target, args: unknown[], newTarget): object {
      const pipe = isConoutWorkerScript(args[0]) ? conoutPipeName(args[1]) : undefined
      if (pipe !== undefined) return hub.open(pipe) satisfies ConoutSession
      return Reflect.construct(target, args, newTarget === Shared ? target : newTarget) as object
    },
    // The mark lives on the proxy only: the original constructor stays untouched.
    get(target, prop, receiver): unknown {
      return prop === INSTALLED ? true : Reflect.get(target, prop, receiver)
    },
  })
  mod.Worker = Shared
  return hub
}
