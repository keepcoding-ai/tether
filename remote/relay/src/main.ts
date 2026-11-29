// Entry of the relay: `node remote/relay/src/main.ts serve [--port N] [--host H] [--aud A] [--origins a,b]
// [--trust-proxy CIDR,CIDR] [--bans FILE] [--deny-prefixes FILE]`. Each flag falls back to an environment variable
// (RELAY_DENY_PREFIXES for the last; RELAY_PORT, RELAY_HOST,
// RELAY_AUD, RELAY_ORIGINS, RELAY_TRUST_PROXY, RELAY_BANS). Every operational limit can be raised or lowered with
// `RELAY_LIMIT_<NAME>` (RELAY_LIMIT_CONNS_PER_IP), a positive integer inside its range (`LIMIT_RANGES`); a value out of
// it, an unknown name or a constant of the wire (`WIRE_LIMITS`) refuses to start.
// RELAY_STATS_MS is the period of the `relay.stats` log line (60000; 0 turns it off). Logs are one JSON object per line
// on stdout, and none carries an address, a houseId, a ticket or a proof; refusals and limits come folded, one line a
// second per kind with its count `n` (logs.ts). SIGHUP reloads the ban file; SIGINT and
// SIGTERM close every socket and empty the maps before exiting.
import { isValidAudBytes } from '../../../src/remote/index.ts'
import { assertLimitRelations, LIMIT_RANGES, RELAY_LIMITS, WIRE_LIMITS, type RelayLimits } from './limits.ts'
import { foldedLog } from './logs.ts'
import { parseLimitEnv, startupWarnings } from './net.ts'
import { startRelay } from './shell.ts'

/** Prefixes with the most refusals written in each `relay.stats`. */
const STATS_TOP_PREFIXES = 5

function flag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`)
  if (i < 0) return undefined
  const value = args[i + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} pede um valor`)
  return value
}

function log(event: string, fields: Record<string, string | number> = {}): void {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), event, ...fields })}\n`)
}

function statsPeriod(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 60_000
  if (!/^[0-9]+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw))) throw new Error('RELAY_STATS_MS pede um inteiro, em milissegundos (0 desliga)')
  return Number(raw)
}

async function serve(args: readonly string[]): Promise<void> {
  const port = Number(flag(args, 'port') ?? process.env.RELAY_PORT ?? 8787)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('porta inválida')
  const host = flag(args, 'host') ?? process.env.RELAY_HOST ?? 'localhost'
  const aud = flag(args, 'aud') ?? process.env.RELAY_AUD
  if (aud !== undefined && !isValidAudBytes(new TextEncoder().encode(aud))) throw new Error('aud inválido: 1 a 253 bytes ASCII visíveis, sem maiúsculas')
  const originsRaw = flag(args, 'origins') ?? process.env.RELAY_ORIGINS
  const origins = originsRaw ? originsRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined
  const trustRaw = flag(args, 'trust-proxy') ?? process.env.RELAY_TRUST_PROXY
  const trustProxy = trustRaw?.trim() ? trustRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined
  // A switch, with no value: behind a proxy with no --origins the start refuses unless it is given (O-4).
  const allowAnyOrigin = args.includes('--allow-any-origin') || process.env.RELAY_ALLOW_ANY_ORIGIN === '1'
  const bansFile = flag(args, 'bans') ?? (process.env.RELAY_BANS?.trim() || undefined)
  const denyPrefixesFile = flag(args, 'deny-prefixes') ?? (process.env.RELAY_DENY_PREFIXES?.trim() || undefined)
  const limits: Partial<RelayLimits> = parseLimitEnv(process.env, LIMIT_RANGES, WIRE_LIMITS)
  assertLimitRelations({ ...RELAY_LIMITS, ...limits })
  const everyMs = statsPeriod(process.env.RELAY_STATS_MS)

  // Refusals and limits leave folded, one line a second per kind: a flood of strangers must not fill the disk (T8-8).
  const relayLog = foldedLog(log)
  const relay = await startRelay({ port, host, aud, origins, limits, trustProxy, allowAnyOrigin, bansFile, denyPrefixesFile, log: relayLog.log })
  log('relay.listening', {
    port: relay.port, aud: relay.aud, origins: origins ? origins.length : 'any', proxies: trustProxy ? trustProxy.length : 0,
    bans: bansFile ? 'file' : 'none', denyPrefixes: denyPrefixesFile ? 'file' : 'none',
  })
  // Only what was overridden: the defaults are in the code, what differs is what the operator must be able to audit.
  if (Object.keys(limits).length > 0) log('relay.limits', limits as Record<string, number>)
  for (const reason of startupWarnings({ trustProxy, origins })) {
    log('relay.warning', { reason, detail: 'com --trust-proxy e sem --origins, qualquer página da internet abre /v1/device pelo navegador de quem a visita' })
  }

  const timer = everyMs > 0
    ? setInterval(() => {
      const { rss, heapUsed } = process.memoryUsage()
      // The /24s and /48s with the most refusals in the period: blocks and counts only, never beside a houseId (M-10).
      log('relay.stats', { ...relay.stats(), refusedTop: relay.core.takeRefusedPrefixes(STATS_TOP_PREFIXES), rss, heapUsed })
    }, everyMs)
    : undefined
  timer?.unref()

  // Only with a ban file: a SIGHUP handler would otherwise keep the process alive through a closed terminal. On Windows
  // there is no SIGHUP to deliver, and registering one is harmless; the handler never throws.
  if (bansFile || denyPrefixesFile) {
    try {
      process.on('SIGHUP', () => {
        try { relay.reloadBans() } catch { log('bans.reload-failed', { reason: 'error' }) }
        try { relay.reloadPrefixes() } catch { log('prefixes.reload-failed', { reason: 'error' }) }
      })
    } catch { /* the platform has no SIGHUP */ }
  }

  let stopping = false
  const stop = (signal: string): void => {
    if (stopping) return
    stopping = true
    if (timer) clearInterval(timer)
    void relay.close().then(() => {
      relayLog.stop()
      const s = relay.stats()
      log('relay.stopped', { signal, peers: s.peers, houses: s.houses, routes: s.routes, listens: s.listens, ips: s.ips })
      process.exit(0)
    })
  }
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('SIGTERM', () => stop('SIGTERM'))
}

const [command, ...rest] = process.argv.slice(2)
if (command === 'serve') {
  serve(rest).catch(e => { log('relay.failed', { error: e instanceof Error ? e.message : String(e) }); process.exit(1) })
} else {
  process.stderr.write('uso: node remote/relay/src/main.ts serve [--port N] [--host H] [--aud A] [--origins a,b] [--trust-proxy CIDR,CIDR] [--allow-any-origin] [--bans FILE] [--deny-prefixes FILE]\n')
  process.exit(2)
}
