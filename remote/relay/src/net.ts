// Pure helpers of the relay's entrance: who the client is behind a proxy, which key the core counts it under, and the
// two small file/environment formats the operator hands the process. No sockets, no filesystem, no clock: everything
// here is a function of its arguments, so the edge cases are tested without a server.

/** An address in network order: 4 bytes for IPv4, 16 for IPv6. */
export interface Addr { readonly v: 4 | 6; readonly b: Uint8Array }

/** A trusted network: the first `bits` bits of `b` (`b` has the family's length). */
export interface Cidr { readonly v: 4 | 6; readonly b: Uint8Array; readonly bits: number }

/** How many entries of `X-Forwarded-For` are looked at, counted from the right. Real chains have one to three. */
const MAX_HOPS = 64

const DEC_OCTET = /^(0|[1-9][0-9]{0,2})$/
const HEXTET = /^[0-9a-fA-F]{1,4}$/
const PORT_SUFFIX = /^:[0-9]{1,5}$/

function parseV4(s: string): Uint8Array | undefined {
  const parts = s.split('.')
  if (parts.length !== 4) return undefined
  const out = new Uint8Array(4)
  for (let i = 0; i < 4; i++) {
    if (!DEC_OCTET.test(parts[i]!)) return undefined
    const n = Number(parts[i])
    if (n > 255) return undefined
    out[i] = n
  }
  return out
}

function parseV6(input: string): Uint8Array | undefined {
  let s = input
  if (s.includes('.')) {
    // A dotted IPv4 tail (`::ffff:1.2.3.4`) stands for the last two hextets.
    const cut = s.lastIndexOf(':')
    const v4 = parseV4(s.slice(cut + 1))
    if (!v4) return undefined
    const hex = (hi: number, lo: number): string => ((hi << 8) | lo).toString(16)
    s = `${s.slice(0, cut + 1)}${hex(v4[0]!, v4[1]!)}:${hex(v4[2]!, v4[3]!)}`
  }
  const gap = s.indexOf('::')
  if (gap !== s.lastIndexOf('::')) return undefined
  let groups: string[]
  if (gap >= 0) {
    const left = s.slice(0, gap)
    const right = s.slice(gap + 2)
    const l = left === '' ? [] : left.split(':')
    const r = right === '' ? [] : right.split(':')
    if (l.length + r.length > 7) return undefined
    groups = [...l, ...new Array<string>(8 - l.length - r.length).fill('0'), ...r]
  } else {
    groups = s.split(':')
  }
  if (groups.length !== 8) return undefined
  const out = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    if (!HEXTET.test(groups[i]!)) return undefined
    const n = parseInt(groups[i]!, 16)
    out[2 * i] = n >> 8
    out[2 * i + 1] = n & 0xff
  }
  return out
}

/** A bare address: no brackets, no port, no zone. */
function parseBare(s: string): Addr | undefined {
  if (s.includes(':')) { const b = parseV6(s); return b && { v: 6, b } }
  const b = parseV4(s)
  return b && { v: 4, b }
}

/** `::ffff:a.b.c.d` is the IPv4 address `a.b.c.d`; every other address stays as it is. */
function unmap(a: Addr): Addr {
  if (a.v !== 6) return a
  for (let i = 0; i < 10; i++) if (a.b[i] !== 0) return a
  if (a.b[10] !== 0xff || a.b[11] !== 0xff) return a
  return { v: 4, b: a.b.slice(12) }
}

/**
 * Parses what a socket or a proxy header may hold: `1.2.3.4`, `1.2.3.4:5678`, `::1`, `[::1]`, `[::1]:5678`,
 * `fe80::1%eth0`, `::ffff:1.2.3.4`. Returns the address with the IPv4-mapped form already folded into IPv4, or
 * undefined when `input` is not an address.
 */
export function parseIp(input: string): Addr | undefined {
  let s = input.trim()
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end < 0) return undefined
    const rest = s.slice(end + 1)
    if (rest !== '' && !PORT_SUFFIX.test(rest)) return undefined
    s = s.slice(1, end)
    if (!s.includes(':')) return undefined
  } else if (s.includes('.') && !s.includes(']')) {
    // `1.2.3.4:5678`: the only place a single colon may sit next to a dotted address.
    const colon = s.indexOf(':')
    if (colon > 0 && s.indexOf(':', colon + 1) < 0 && PORT_SUFFIX.test(s.slice(colon))) s = s.slice(0, colon)
  }
  const zone = s.indexOf('%')
  if (zone >= 0) {
    if (zone === 0 || zone === s.length - 1 || !s.includes(':')) return undefined
    s = s.slice(0, zone)
  }
  const a = parseBare(s)
  return a && unmap(a)
}

/** `10.0.0.0/8`, `fd00::/8`, or a bare address (a host: /32 or /128). Throws nothing; undefined when malformed. */
export function parseCidr(input: string): Cidr | undefined {
  const s = input.trim()
  const slash = s.indexOf('/')
  const host = slash < 0 ? s : s.slice(0, slash)
  const a = parseBare(host)
  if (!a) return undefined
  let bits = a.v === 4 ? 32 : 128
  if (slash >= 0) {
    const raw = s.slice(slash + 1)
    if (!/^[0-9]{1,3}$/.test(raw)) return undefined
    bits = Number(raw)
    if (bits > (a.v === 4 ? 32 : 128)) return undefined
  }
  // A network inside `::ffff:0:0/96` is the IPv4 network of the same hosts, as `parseIp` folds the addresses.
  if (a.v === 6 && bits >= 96) {
    const u = unmap(a)
    if (u.v === 4) return { v: 4, b: u.b, bits: bits - 96 }
  }
  return { v: a.v, b: a.b, bits }
}

/**
 * The `--trust-proxy` list: comma-separated CIDRs. An empty text is no list. A malformed entry throws, with its
 * position and never its text, so the process refuses to start on a typo instead of trusting less (or more) than meant.
 */
export function parseCidrList(raw: string | undefined): Cidr[] {
  if (raw === undefined || raw.trim() === '') return []
  const out: Cidr[] = []
  const items = raw.split(',')
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!.trim()
    if (item === '') continue
    const c = parseCidr(item)
    if (!c) throw new Error(`proxy confiável inválido: item ${i + 1} da lista não é um endereço ou CIDR`)
    out.push(c)
  }
  if (out.length === 0) throw new Error('proxy confiável inválido: a lista não tem nenhum endereço')
  return out
}

export function inCidr(a: Addr, c: Cidr): boolean {
  if (a.v !== c.v) return false
  const whole = c.bits >> 3
  for (let i = 0; i < whole; i++) if (a.b[i] !== c.b[i]) return false
  const rest = c.bits & 7
  if (rest === 0) return true
  const mask = (0xff << (8 - rest)) & 0xff
  return (a.b[whole]! & mask) === (c.b[whole]! & mask)
}

function inAny(a: Addr, list: readonly Cidr[]): boolean {
  for (const c of list) if (inCidr(a, c)) return true
  return false
}

/**
 * Who the client is. The socket's own address, unless it belongs to a trusted proxy: then the `X-Forwarded-For` chain,
 * read from the right (the proxy appends the peer it saw), up to the first address that is not itself a trusted proxy.
 * A missing, empty or malformed chain falls back to the socket's address; so does one longer than `MAX_HOPS` with
 * only proxies in its tail. A chain made only of trusted addresses names its leftmost one. With no trusted list the
 * header is never read. Undefined when the socket has no parseable address.
 */
export function clientAddr(remote: string | undefined, xff: string | readonly string[] | undefined, trusted: readonly Cidr[]): Addr | undefined {
  const peer = remote === undefined ? undefined : parseIp(remote)
  if (!peer) return undefined
  if (trusted.length === 0 || !inAny(peer, trusted)) return peer
  const raw = typeof xff === 'string' ? xff : xff?.join(',')
  if (raw === undefined || raw.trim() === '') return peer
  const tokens = raw.split(',')
  const stop = Math.max(0, tokens.length - MAX_HOPS)
  let leftmost: Addr | undefined
  for (let i = tokens.length - 1; i >= stop; i--) {
    const a = parseIp(tokens[i]!)
    if (!a) return peer
    if (!inAny(a, trusted)) return a
    leftmost = a
  }
  return stop === 0 ? leftmost : peer
}

/**
 * The key the core counts connections under: the whole address for IPv4, the /64 for IPv6 (one subscriber holds a
 * whole /64, so counting its addresses one by one would let it fill the table). `unknown` when there is no address.
 */
export function ipKey(a: Addr | undefined): string {
  if (!a) return 'unknown'
  if (a.v === 4) return a.b.join('.')
  const g = (i: number): string => ((a.b[2 * i]! << 8) | a.b[2 * i + 1]!).toString(16)
  return `${g(0)}:${g(1)}:${g(2)}:${g(3)}::/64`
}

/**
 * The second level of an IPv6 key: the /48 around a /64 key of `ipKey` (one tunnel broker hands out a whole /48, 65 536
 * /64s, for free). Undefined for an IPv4 key and for `unknown`: those have one level only.
 */
export function wideKey(key: string): string | undefined {
  if (!key.endsWith('::/64')) return undefined
  const g = key.split(':')
  if (g.length !== 6) return undefined
  return `${g[0]}:${g[1]}:${g[2]}::/48`
}

/**
 * The prefix a refusal is counted under for the operator (T8R-8): the /24 of an IPv4 key, the /48 of an IPv6 one. A
 * block, never an address; and never written beside a houseId.
 */
export function refusalPrefix(key: string): string {
  if (isV4Key(key)) return `${key.slice(0, key.lastIndexOf('.'))}.0/24`
  return wideKey(key) ?? 'unknown'
}

export interface PrefixesText { cidrs: Cidr[]; skipped: number }

/** Entries of the prefix file the relay keeps; each upgrade is checked against all of them. */
export const MAX_DENY_PREFIXES = 10_000

/**
 * The operator's file of refused prefixes: one CIDR (or bare address) per line, IPv4 or IPv6; `#` starts a comment;
 * empty lines are ignored. A line that is not one, or one past MAX_DENY_PREFIXES, is skipped and counted; its text goes
 * nowhere.
 */
export function parsePrefixesText(text: string): PrefixesText {
  const cidrs: Cidr[] = []
  let skipped = 0
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const hash = line.indexOf('#')
    const body = (hash < 0 ? line : line.slice(0, hash)).trim()
    if (body === '') continue
    const c = parseCidr(body)
    if (c && cidrs.length < MAX_DENY_PREFIXES) cidrs.push(c)
    else skipped++
  }
  return { cidrs, skipped }
}

/** Whether `a` is inside any of `list`. */
export function inAnyCidr(a: Addr, list: readonly Cidr[]): boolean {
  return inAny(a, list)
}

/** Whether `key` (of `ipKey`) is an IPv4 address: the shared resource of a NAT, with ceilings of its own. */
export function isV4Key(key: string): boolean {
  return /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(key)
}

/** The key of a client: `clientAddr` and `ipKey` together, which is all the shell needs. */
export function clientKey(remote: string | undefined, xff: string | readonly string[] | undefined, trusted: readonly Cidr[]): string {
  return ipKey(clientAddr(remote, xff, trusted))
}

export interface BansText { ids: string[]; skipped: number }

const HOUSE_ID_LINE = /^[0-9a-f]{64}$/

/**
 * The operator's ban file: one houseId (64 lowercase hex digits) per line; `#` starts a comment (a whole line or the
 * end of one); empty lines are ignored. A line that is neither is skipped and counted, and its text goes nowhere.
 */
export function parseBansText(text: string): BansText {
  const ids: string[] = []
  let skipped = 0
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const hash = line.indexOf('#')
    const body = (hash < 0 ? line : line.slice(0, hash)).trim()
    if (body === '') continue
    if (HOUSE_ID_LINE.test(body)) ids.push(body)
    else skipped++
  }
  return { ids, skipped }
}

/**
 * What the start must warn about, as `relay.warning` reasons; it never refuses. A trusted proxy means a relay published
 * to the internet, and there no Origin list leaves the device leg open to any web page: it would use its visitors'
 * browsers, and their IPs' budgets, to open `/v1/device`. A relay hosted only for oneself, with no proxy, is not warned.
 */
export function startupWarnings(o: { trustProxy?: readonly string[]; origins?: readonly string[] }): string[] {
  const out: string[] = []
  if ((o.trustProxy?.length ?? 0) > 0 && (o.origins?.length ?? 0) === 0) out.push('trust-proxy-without-origins')
  return out
}

/** `connsPerIp` -> `RELAY_LIMIT_CONNS_PER_IP`. */
export function limitEnvName(key: string): string {
  return `RELAY_LIMIT_${key.replace(/[A-Z]/g, c => `_${c}`).toUpperCase()}`
}

const LIMIT_PREFIX = 'RELAY_LIMIT_'

/**
 * Limits overridden through the environment, keyed by the limit's own name: only those of `ranges`, each a positive
 * integer inside its [min, max]. Anything else throws: a value outside its range, a constant of the wire (`fixed`),
 * and any `RELAY_LIMIT_*` variable that names no limit. A typo must stop the process, not leave a limit at a value the
 * operator believes they changed. The message names the variable and the range, never the value.
 */
export function parseLimitEnv<K extends string>(
  env: Readonly<Record<string, string | undefined>>,
  ranges: Readonly<Record<K, readonly [number, number]>>,
  fixed: readonly string[] = [],
): Partial<Record<K, number>> {
  const keys = Object.keys(ranges) as K[]
  const byName = new Map<string, K>(keys.map(k => [limitEnvName(k), k]))
  const wire = new Set(fixed.map(limitEnvName))
  const out: Partial<Record<K, number>> = {}
  for (const name of Object.keys(env)) {
    if (!name.startsWith(LIMIT_PREFIX)) continue
    if (wire.has(name)) throw new Error(`limite fixo: ${name} é uma constante do fio (spec 0.2) e não muda por variável`)
    const key = byName.get(name)
    if (key === undefined) throw new Error(`limite desconhecido: ${name}`)
    const raw = env[name]
    if (raw === undefined) continue
    const n = Number(raw.trim())
    if (!/^[1-9][0-9]*$/.test(raw.trim()) || !Number.isSafeInteger(n)) throw new Error(`limite inválido: ${name} pede um inteiro positivo`)
    const [min, max] = ranges[key]
    if (n < min || n > max) throw new Error(`limite fora da faixa: ${name} aceita de ${min} a ${max}`)
    out[key] = n
  }
  return out
}
