// The relay under load, in a process of its own so that the memory the bench measures is the relay's alone. Started
// by `run.ts` with `--expose-gc` and an IPC channel; argv[2] is a JSON with the proxies to trust, and the limits come
// from `RELAY_LIMIT_*` in its environment, read as `main.ts` reads them (ranges, no constant of the wire). Over IPC it answers `sample` (two full GCs, then `process.memoryUsage()`, `stats()` and the count of each
// log event), `snapshot` (a V8 heap snapshot to the path given) and `stop` (closes the relay and exits). It exits too when the channel goes, so it never outlives the bench.
import { getHeapSpaceStatistics, writeHeapSnapshot } from 'node:v8'
import { startRelay } from '../src/shell.ts'
import { assertLimitRelations, LIMIT_RANGES, RELAY_LIMITS, WIRE_LIMITS } from '../src/limits.ts'
import { parseLimitEnv } from '../src/net.ts'

interface ChildConfig { trustProxy?: string[] }

type Request = { id: number; type: 'sample' } | { id: number; type: 'stop' } | { id: number; type: 'snapshot'; path: string }

const gc = (globalThis as { gc?: () => void }).gc
if (!gc || !process.send) {
  process.stderr.write('relay-child: precisa de --expose-gc e de um canal IPC (rode pelo run.ts)\n')
  process.exit(2)
}

const config = JSON.parse(process.argv[2] ?? '{}') as ChildConfig
const limits = parseLimitEnv(process.env, LIMIT_RANGES, WIRE_LIMITS)
assertLimitRelations({ ...RELAY_LIMITS, ...limits })
/** Count of each log event: the names are a fixed set in the core, so the map stays small. */
const counts: Record<string, number> = {}
const relay = await startRelay({
  port: 0,
  host: 'localhost',
  limits,
  trustProxy: config.trustProxy,
  // The bench's clients send no Origin; behind its loopback proxy the start would refuse without this (O-4).
  allowAnyOrigin: true,
  log: event => { counts[event] = (counts[event] ?? 0) + 1 },
})

const reply = (m: unknown): void => { process.send?.(m) }

let stopping = false
async function stop(id?: number): Promise<void> {
  if (stopping) return
  stopping = true
  await relay.close()
  if (id === undefined || !process.connected) process.exit(0)
  process.send?.({ id, type: 'stopped' }, () => process.exit(0))
}

process.on('message', (m: Request) => {
  if (m.type === 'sample') {
    const t0 = performance.now()
    gc()
    gc()
    const gcMs = performance.now() - t0
    // Per V8 space: code and feedback grow while the JIT warms up, which is not a leak of the relay's own state.
    const spaces = Object.fromEntries(getHeapSpaceStatistics().map(s => [s.space_name, s.space_used_size]))
    reply({ id: m.id, type: 'sample', gcMs, memory: process.memoryUsage(), spaces, cpu: process.cpuUsage(), stats: relay.stats(), counts: { ...counts } })
  } else if (m.type === 'snapshot') {
    // The bench picks the path (next to its report, never inside the repository); writing it runs a full GC first.
    const t0 = performance.now()
    gc()
    const file = writeHeapSnapshot(m.path)
    reply({ id: m.id, type: 'snapshot', file, ms: performance.now() - t0 })
  } else if (m.type === 'stop') {
    void stop(m.id)
  }
})
// The bench went away (crashed or was killed): the relay goes with it.
process.on('disconnect', () => { void stop() })

reply({ type: 'ready', port: relay.port, aud: relay.aud, pid: process.pid })
