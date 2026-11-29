// What the bench asks of the relay beyond its defaults, and what it can expect of one relay process. Pure: `run.ts`
// uses it to start its child, and the core tests use it to replay the shape of a ramp without the bench.
import { RELAY_LIMITS, type RelayLimits } from '../src/limits.ts'

/** New sockets the bench has in a handshake at once, at most. */
export const MAX_HANDSHAKES = 256

/**
 * Frames per second one relay process routed at about 0.6 of a core on the machine of the RR8 runs (250 × 20 at 1
 * frame per second per route and direction: ~9 600 frames/s, ~59 µs of relay CPU per frame, user and system). A load
 * that asks for well above it saturates the one thread: the routing queue grows without end, and the relay stops
 * answering the bench (the 500 × 20 run at 2 frames/s asked for ~40 000/s and died in its ramp).
 */
export const FRAMES_PER_SECOND_MEASURED = 16_000

/** Frames per second a load asks of the relay: every route, both directions. */
export function framesPerSecond(o: { houses: number; devices: number; rate: number }): number {
  return o.houses * o.devices * 2 * o.rate
}

/**
 * The limits the relay of the bench starts with, beyond the defaults: only what the shape of the load needs, so that
 * every other limit judges an honest load as it would in production. Each house comes from an address of its own and
 * the devices from one address per `--nat` of them (`X-Forwarded-For` from a trusted loopback), so the per-IP limits
 * only bite when `--nat` puts more devices behind one address than they allow, and the process-wide budgets only when
 * the bench holds more sockets, or opens them faster, than they allow. Passed to the child as `RELAY_LIMIT_*` in its
 * environment, through the same ranges the operator's variables go through; the report says which.
 */
export function benchLimits(o: { nat: number; ramp: number }, totalSockets: number): Partial<RelayLimits> {
  const l: Partial<RelayLimits> = {}
  const raise = (k: keyof RelayLimits, need: number): void => { if (need > RELAY_LIMITS[k]) l[k] = need }
  raise('maxConns', Math.ceil(totalSockets * 1.25))
  // Behind one NAT every device of it may be connected, and all of them may be handshaking at once.
  // The bench's clients are IPv4: their ceiling of connections is connsPerIp4.
  raise('connsPerIp4', o.nat)
  raise('pendingPerIp', o.nat)
  // Three verifications per socket an address may hold per minute, as the default is sized.
  raise('verifiesPerIpPerMinute', 3 * o.nat)
  // A key must not be allowed more than its /48 (the start checks it): the /48 ceilings follow, though the bench is IPv4.
  raise('pendingPer48', o.nat)
  raise('verifiesPer48PerMinute', 3 * o.nat)
  // The ramp and every reconnection go through `--ramp` new sockets a second, each one verification, at most
  // MAX_HANDSHAKES of them pending at once.
  raise('verifiesPerSecond', 2 * o.ramp)
  raise('maxPending', 2 * MAX_HANDSHAKES)
  return l
}
