// The pure helpers of the relay's entrance: CIDR, the X-Forwarded-For walk, the /64 key, the ban file, the limit variables.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clientAddr, clientKey, inCidr, ipKey, limitEnvName, parseBansText, parseCidr, parseCidrList, parseIp, parseLimitEnv,
  startupWarnings, wideKey, refusalPrefix, parsePrefixesText, inAnyCidr, MAX_DENY_PREFIXES,
} from '../src/net.ts'
import { assertLimitRelations, limitConflicts, LIMIT_RANGES, RELAY_LIMITS, WIRE_LIMITS } from '../src/limits.ts'

const text = (a: ReturnType<typeof parseIp>): string | undefined => (a ? `${a.v}:${Buffer.from(a.b).toString('hex')}` : undefined)

describe('parseIp', () => {
  test('IPv4, with and without a port', () => {
    assert.equal(text(parseIp('1.2.3.4')), '4:01020304')
    assert.equal(text(parseIp('  255.0.0.1  ')), '4:ff000001')
    assert.equal(text(parseIp('1.2.3.4:8080')), '4:01020304')
  })

  test('IPv6 in its forms, brackets, port and zone', () => {
    const loopback = `6:${'00'.repeat(15)}01`
    assert.equal(text(parseIp('::1')), loopback)
    assert.equal(text(parseIp('[::1]')), loopback)
    assert.equal(text(parseIp('[::1]:443')), loopback)
    assert.equal(text(parseIp('0:0:0:0:0:0:0:1')), loopback)
    assert.equal(text(parseIp('fe80::1%eth0')), `6:fe80${'00'.repeat(12)}0001`)
    assert.equal(text(parseIp('2001:DB8::ff')), `6:20010db8${'00'.repeat(10)}00ff`)
    assert.equal(text(parseIp('::')), `6:${'00'.repeat(16)}`)
    assert.equal(text(parseIp('1::')), `6:0001${'00'.repeat(14)}`)
    assert.equal(text(parseIp('1:2:3:4:5:6:7::')), `6:${[1, 2, 3, 4, 5, 6, 7, 0].map(n => n.toString(16).padStart(4, '0')).join('')}`)
  })

  test('::ffff:a.b.c.d is the IPv4 address, in dotted or hextet form', () => {
    assert.equal(text(parseIp('::ffff:10.1.2.3')), '4:0a010203')
    assert.equal(text(parseIp('::FFFF:0a01:0203')), '4:0a010203')
    assert.equal(text(parseIp('0:0:0:0:0:ffff:10.1.2.3')), '4:0a010203')
    assert.equal(text(parseIp('[::ffff:10.1.2.3]:80')), '4:0a010203')
    assert.equal(text(parseIp('::ffff:0:10.1.2.3'))?.startsWith('6:'), true, 'only the mapped prefix folds')
  })

  test('what is not an address', () => {
    for (const bad of [
      '', ' ', 'unknown', 'localhost', '1.2.3', '1.2.3.4.5', '256.0.0.1', '01.2.3.4', '1.2.3.-4', '1.2.3.4:', '1.2.3.4:port',
      '1.2.3.4%eth0', '::g', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1::2::3', ':::', '1:::2', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:',
      '12345::', '[::1', '[1.2.3.4]', '[::1]x', '::1.2.3', '::1.2.3.256', '%eth0', 'fe80::1%', '::1/64',
    ]) assert.equal(parseIp(bad), undefined, JSON.stringify(bad))
  })
})

describe('parseCidr and inCidr', () => {
  const inside = (cidr: string, ip: string): boolean => {
    const c = parseCidr(cidr)
    const a = parseIp(ip)
    assert.ok(c, `cidr ${cidr}`)
    assert.ok(a, `ip ${ip}`)
    return inCidr(a, c)
  }

  test('IPv4 prefixes, on and off a byte boundary', () => {
    assert.equal(inside('10.0.0.0/8', '10.255.255.255'), true)
    assert.equal(inside('10.0.0.0/8', '11.0.0.0'), false)
    assert.equal(inside('172.16.0.0/12', '172.31.255.1'), true)
    assert.equal(inside('172.16.0.0/12', '172.32.0.1'), false)
    assert.equal(inside('192.168.1.128/25', '192.168.1.200'), true)
    assert.equal(inside('192.168.1.128/25', '192.168.1.127'), false)
    assert.equal(inside('10.9.9.9/8', '10.1.1.1'), true, 'host bits of the network are ignored')
    assert.equal(inside('1.2.3.4', '1.2.3.4'), true, 'a bare address is a /32')
    assert.equal(inside('1.2.3.4', '1.2.3.5'), false)
    assert.equal(inside('0.0.0.0/0', '8.8.8.8'), true)
  })

  test('IPv6 prefixes, and the two families never meet', () => {
    assert.equal(inside('fd00::/8', 'fdff::1'), true)
    assert.equal(inside('fd00::/8', 'fe00::1'), false)
    assert.equal(inside('2001:db8::/33', '2001:db8:7fff::1'), true)
    assert.equal(inside('2001:db8::/33', '2001:db8:8000::1'), false)
    assert.equal(inside('::1', '::1'), true, 'a bare address is a /128')
    assert.equal(inside('::1', '::2'), false)
    assert.equal(inside('::/0', '2001:db8::1'), true)
    assert.equal(inside('::/0', '1.2.3.4'), false)
    assert.equal(inside('0.0.0.0/0', '::1'), false)
  })

  test('a mapped address meets an IPv4 network, and a mapped network is an IPv4 one', () => {
    assert.equal(inside('127.0.0.0/8', '::ffff:127.0.0.1'), true)
    assert.equal(inside('::ffff:10.0.0.0/104', '10.2.3.4'), true)
    assert.equal(inside('::ffff:10.0.0.0/104', '11.2.3.4'), false)
    assert.equal(inside('::ffff:10.0.0.1', '10.0.0.1'), true)
  })

  test('malformed CIDRs', () => {
    for (const bad of ['', '10.0.0.0/33', '10.0.0.0/', '10.0.0.0/-1', '10.0.0.0/8/8', 'fd00::/129', '10.0.0/8', 'a/8', '10.0.0.0/08x', '[::1]/128', '1.2.3.4:80/32', '::1%eth0/128'])
      assert.equal(parseCidr(bad), undefined, JSON.stringify(bad))
  })

  test('the --trust-proxy list: items trimmed, empty items skipped, a typo throws without printing the item', () => {
    assert.equal(parseCidrList(undefined).length, 0)
    assert.equal(parseCidrList('  ').length, 0)
    assert.equal(parseCidrList('10.0.0.0/8, fd00::/8 ,,127.0.0.1').length, 3)
    assert.throws(() => parseCidrList('10.0.0.0/8,10.0.0.0/99'), (e: Error) => /item 2/.test(e.message) && !e.message.includes('99'))
    assert.throws(() => parseCidrList(' , '), /nenhum endereço/)
  })
})

describe('clientAddr: the X-Forwarded-For walk', () => {
  const trusted = parseCidrList('127.0.0.1,10.0.0.0/8,fd00::/8')
  const who = (remote: string | undefined, xff: string | string[] | undefined, list = trusted): string => clientKey(remote, xff, list)

  test('with no trusted list, or a socket that is not a proxy, the header is ignored', () => {
    assert.equal(who('203.0.113.9', '198.51.100.1', []), '203.0.113.9')
    assert.equal(who('127.0.0.1', '198.51.100.1', []), '127.0.0.1')
    assert.equal(who('203.0.113.9', '198.51.100.1'), '203.0.113.9', 'a trusted list, but the socket is not in it')
    assert.equal(who('::ffff:203.0.113.9', '198.51.100.1'), '203.0.113.9')
  })

  test('a trusted socket: the client is the first address from the right that is not a proxy', () => {
    assert.equal(who('127.0.0.1', '198.51.100.1'), '198.51.100.1')
    assert.equal(who('::ffff:127.0.0.1', '198.51.100.1'), '198.51.100.1')
    assert.equal(who('127.0.0.1', '6.6.6.6, 198.51.100.1'), '198.51.100.1', 'what the client wrote on the left is never reached')
    assert.equal(who('127.0.0.1', '6.6.6.6, 198.51.100.1, 10.1.1.1'), '198.51.100.1', 'trusted hops on the right are skipped')
    assert.equal(who('127.0.0.1', '198.51.100.1,10.1.1.1,10.2.2.2'), '198.51.100.1')
    assert.equal(who('127.0.0.1', ['6.6.6.6', '198.51.100.1']), '198.51.100.1', 'repeated headers are one chain')
    assert.equal(who('127.0.0.1', '  198.51.100.1  '), '198.51.100.1')
  })

  test('a spoofed entry on the left never wins over the one the proxy appended', () => {
    assert.equal(who('127.0.0.1', '1.1.1.1, 2.2.2.2, 198.51.100.7'), '198.51.100.7')
    assert.equal(who('127.0.0.1', '10.0.0.5, 198.51.100.7'), '198.51.100.7', 'a forged internal address does not mask the real one')
  })

  test('absent, empty or malformed header falls back to the socket', () => {
    assert.equal(who('127.0.0.1', undefined), '127.0.0.1')
    assert.equal(who('127.0.0.1', ''), '127.0.0.1')
    assert.equal(who('127.0.0.1', '   '), '127.0.0.1')
    assert.equal(who('127.0.0.1', 'unknown'), '127.0.0.1')
    assert.equal(who('127.0.0.1', '198.51.100.1, nonsense'), '127.0.0.1')
    assert.equal(who('127.0.0.1', '198.51.100.1,'), '127.0.0.1')
    assert.equal(who('127.0.0.1', ',198.51.100.1'), '198.51.100.1', 'the rightmost is found before the malformed one')
    assert.equal(who('127.0.0.1', 'garbage, 10.1.1.1'), '127.0.0.1', 'a malformed entry met while still skipping proxies')
  })

  test('IPv6 clients are counted by their /64, behind a proxy and not', () => {
    assert.equal(who('127.0.0.1', '2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64')
    assert.equal(who('127.0.0.1', '2001:db8:1:2::1'), who('127.0.0.1', '2001:db8:1:2:ffff::9'))
    assert.notEqual(who('127.0.0.1', '2001:db8:1:2::1'), who('127.0.0.1', '2001:db8:1:3::1'))
    assert.equal(who('127.0.0.1', '[2001:db8:1:2::1]:55555'), '2001:db8:1:2::/64')
    assert.equal(who('2001:db8:1:2:1:2:3:4', undefined), '2001:db8:1:2::/64')
    assert.equal(who('fd00::1', '2001:db8::1'), '2001:db8:0:0::/64')
  })

  test('a chain of only proxies names its leftmost; a long tail of proxies falls back to the socket', () => {
    assert.equal(who('127.0.0.1', '10.0.0.1, 10.0.0.2'), '10.0.0.1')
    const long = new Array(100).fill('10.0.0.1').join(',')
    assert.equal(who('127.0.0.1', long), '127.0.0.1')
    assert.equal(who('127.0.0.1', `198.51.100.1,${long}`), '127.0.0.1', 'past the hop limit the walk gives up instead of reading further')
    assert.equal(who('127.0.0.1', `${new Array(60).fill('10.0.0.1').join(',')}`), '10.0.0.1')
  })

  test('no address on the socket', () => {
    assert.equal(clientAddr(undefined, '198.51.100.1', parseCidrList('127.0.0.1')), undefined)
    assert.equal(who(undefined, '198.51.100.1'), 'unknown')
    assert.equal(who('garbage', '198.51.100.1'), 'unknown')
  })

  test('ipKey', () => {
    assert.equal(ipKey(parseIp('1.2.3.4')), '1.2.3.4')
    assert.equal(ipKey(parseIp('2001:db8:aaaa:bbbb:1:2:3:4')), '2001:db8:aaaa:bbbb::/64')
    assert.equal(ipKey(parseIp('::1')), '0:0:0:0::/64')
    assert.equal(ipKey(undefined), 'unknown')
  })

  test('wideKey: the /48 of an IPv6 key; IPv4 and unknown have none', () => {
    assert.equal(wideKey(ipKey(parseIp('2001:db8:aaaa:bbbb:1:2:3:4'))), '2001:db8:aaaa::/48')
    assert.equal(wideKey(ipKey(parseIp('2001:db8:aaaa:cccc::9'))), '2001:db8:aaaa::/48', 'two /64s of one /48 share it')
    assert.equal(wideKey(ipKey(parseIp('::1'))), '0:0:0::/48')
    assert.equal(wideKey('1.2.3.4'), undefined)
    assert.equal(wideKey('unknown'), undefined)
  })
})

describe('parseBansText', () => {
  const A = 'a'.repeat(64)
  const B = '0123456789abcdef'.repeat(4)

  test('ids, comments, blank lines, CRLF and a BOM', () => {
    const r = parseBansText(`﻿# bans of the operator\r\n${A}\r\n\r\n   ${B}   # the second one\n   # indented comment\n`)
    assert.deepEqual(r, { ids: [A, B], skipped: 0 })
    assert.deepEqual(parseBansText(''), { ids: [], skipped: 0 })
  })

  test('an invalid line is skipped and counted', () => {
    const r = parseBansText([A, 'not-a-house', A.toUpperCase(), 'a'.repeat(63), 'a'.repeat(65), `${A} ${B}`, 'g'.repeat(64), B].join('\n'))
    assert.deepEqual(r, { ids: [A, B], skipped: 6 })
  })

  test('the same id twice comes twice: the core deduplicates', () => {
    assert.deepEqual(parseBansText(`${A}\n${A}`), { ids: [A, A], skipped: 0 })
  })
})

describe('refused prefixes (T8R-8)', () => {
  test('refusalPrefix: the /24 of an IPv4 key, the /48 of an IPv6 one; never the address', () => {
    assert.equal(refusalPrefix('198.51.100.7'), '198.51.100.0/24')
    assert.equal(refusalPrefix(ipKey(parseIp('2001:db8:aa:bb::1'))), '2001:db8:aa::/48')
    assert.equal(refusalPrefix('unknown'), 'unknown')
  })

  test('parsePrefixesText: CIDRs and bare addresses of both families, comments, blank lines; a bad line is skipped and counted, its text nowhere', () => {
    const p = parsePrefixesText('﻿# ataque de 29/11\r\n198.51.100.0/24\n2001:db8::/32  # um LIR\n\n203.0.113.9\nnão é prefixo\n10.0.0.0/99\n')
    assert.equal(p.cidrs.length, 3)
    assert.equal(p.skipped, 2)
    assert.equal(inAnyCidr(parseIp('198.51.100.200')!, p.cidrs), true)
    assert.equal(inAnyCidr(parseIp('2001:db8:ffff::1')!, p.cidrs), true)
    assert.equal(inAnyCidr(parseIp('203.0.113.9')!, p.cidrs), true)
    assert.equal(inAnyCidr(parseIp('203.0.113.10')!, p.cidrs), false)
  })

  test('the list keeps at most MAX_DENY_PREFIXES; the rest is skipped and counted', () => {
    const lines = Array.from({ length: MAX_DENY_PREFIXES + 3 }, (_, i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`)
    const p = parsePrefixesText(lines.join('\n'))
    assert.deepEqual([p.cidrs.length, p.skipped], [MAX_DENY_PREFIXES, 3])
  })
})

describe('startupWarnings', () => {
  test('a trusted proxy with no Origin list warns; either alone, or both, does not', () => {
    assert.deepEqual(startupWarnings({ trustProxy: ['127.0.0.1'] }), ['trust-proxy-without-origins'])
    assert.deepEqual(startupWarnings({ trustProxy: ['127.0.0.1'], origins: [] }), ['trust-proxy-without-origins'])
    assert.deepEqual(startupWarnings({ trustProxy: ['127.0.0.1'], origins: ['https://app.example'] }), [])
    assert.deepEqual(startupWarnings({ origins: ['https://app.example'] }), [])
    assert.deepEqual(startupWarnings({}), [], 'a relay hosted for oneself')
  })
})

describe('parseLimitEnv', () => {
  const keys = Object.keys(RELAY_LIMITS)
  const parse = (env: Record<string, string>): Partial<Record<string, number>> => parseLimitEnv(env, LIMIT_RANGES, WIRE_LIMITS)

  test('names', () => {
    assert.equal(limitEnvName('connsPerIp'), 'RELAY_LIMIT_CONNS_PER_IP')
    assert.equal(limitEnvName('maxOuter'), 'RELAY_LIMIT_MAX_OUTER')
    assert.equal(limitEnvName('verifiesPerIpPerMinute'), 'RELAY_LIMIT_VERIFIES_PER_IP_PER_MINUTE')
    assert.equal(new Set(keys.map(limitEnvName)).size, keys.length, 'every limit has its own variable')
  })

  test('every limit is either a constant of the wire or has a range holding its default', () => {
    const ranged = Object.keys(LIMIT_RANGES)
    assert.deepEqual([...ranged, ...WIRE_LIMITS].sort(), [...keys].sort())
    for (const [k, [min, max]] of Object.entries(LIMIT_RANGES)) {
      const v = RELAY_LIMITS[k as keyof typeof RELAY_LIMITS]
      assert.ok(min >= 1 && min <= v && v <= max, `${k}: ${v} in [${min}, ${max}]`)
    }
  })

  test('overrides only what is set, and ignores every other variable', () => {
    assert.deepEqual(parse({}), {})
    assert.deepEqual(parse({ PATH: '/bin', RELAY_PORT: '1', RELAY_LIMITS: 'x' }), {})
    assert.deepEqual(parse({ RELAY_LIMIT_CONNS_PER_IP: '50', RELAY_LIMIT_IDLE_MS: ' 120000 ' }), { connsPerIp: 50, idleMs: 120_000 })
    assert.deepEqual(parse({ RELAY_LIMIT_CONNS_PER_IP: '1000', RELAY_LIMIT_BUFFERED_SHED_PERCENT: '25' }), { connsPerIp: 1_000, bufferedShedPercent: 25 }, 'the ends of a range')
  })

  test('a value that is not a positive integer refuses, naming the variable and not the value', () => {
    for (const bad of ['', ' ', '0', '-1', '1.5', '1e3', '0x10', 'abc', '10 20', '+5', '9007199254740993']) {
      assert.throws(
        () => parse({ RELAY_LIMIT_CONNS_PER_IP: bad }),
        (e: Error) => e.message.includes('RELAY_LIMIT_CONNS_PER_IP') && (bad.trim() === '' || !e.message.includes(bad)),
        JSON.stringify(bad),
      )
    }
  })

  test('a value outside its range refuses, naming the variable and the range, not the value', () => {
    assert.throws(() => parse({ RELAY_LIMIT_CONNS_PER_IP: '5000' }), (e: Error) => /fora da faixa: RELAY_LIMIT_CONNS_PER_IP aceita de 1 a 1000/.test(e.message) && !e.message.includes('5000'))
    assert.throws(() => parse({ RELAY_LIMIT_ROUTE_QUEUE_BYTES: '1024' }), /RELAY_LIMIT_ROUTE_QUEUE_BYTES aceita de/, 'below one MAX_OUTER frame')
    assert.throws(() => parse({ RELAY_LIMIT_BUFFERED_SHED_PERCENT: '100' }), /fora da faixa/)
  })

  test('ranges that would turn a defence off are closed (T8R-7)', () => {
    for (const [name, bad] of [
      ['RELAY_LIMIT_PAIR_MISS_PER_IP', '21'], ['RELAY_LIMIT_PAIR_MISS_WINDOW_MS', '1000'], ['RELAY_LIMIT_BUFFERED_SHED_PERCENT', '1'],
      ['RELAY_LIMIT_BUFFERED_SHED_PERCENT', '99'], ['RELAY_LIMIT_MAX_BUFFERED_BYTES', String(64 * 1024 ** 3)],
      ['RELAY_LIMIT_HOUSE_BUFFERED_BYTES', String(1024 ** 3)], ['RELAY_LIMIT_VERIFIES_PER_SECOND', '1000000'], ['RELAY_LIMIT_BAN_MEMORY_MS', '1'],
    ] as const) assert.throws(() => parse({ [name]: bad }), /fora da faixa/, `${name}=${bad}`)
  })

  test('relations among limits: the defaults hold; a pair that does not refuses, naming both and no value', () => {
    assert.deepEqual(limitConflicts({ ...RELAY_LIMITS }), [])
    assert.doesNotThrow(() => assertLimitRelations({ ...RELAY_LIMITS }))
    const cases: [Partial<Record<keyof typeof RELAY_LIMITS, number>>, string, string][] = [
      [{ maxPending: 20_000 }, 'RELAY_LIMIT_MAX_PENDING', 'RELAY_LIMIT_MAX_CONNS'],
      [{ houseBufferedBytes: 512 * 1024 ** 2 }, 'RELAY_LIMIT_HOUSE_BUFFERED_BYTES', 'RELAY_LIMIT_MAX_BUFFERED_BYTES'],
      [{ verifiesPerIpPerMinute: 1_000 }, 'RELAY_LIMIT_VERIFIES_PER_IP_PER_MINUTE', 'RELAY_LIMIT_VERIFIES_PER48_PER_MINUTE'],
      [{ banBaseMs: 7_200_000 }, 'RELAY_LIMIT_BAN_BASE_MS', 'RELAY_LIMIT_BAN_MAX_MS'],
      [{ connsPerIp: 500 }, 'RELAY_LIMIT_CONNS_PER_IP', 'RELAY_LIMIT_CONNS_PER48'],
    ]
    for (const [over, a, b] of cases) {
      assert.throws(
        () => assertLimitRelations({ ...RELAY_LIMITS, ...over }),
        (e: Error) => e.message.includes(a) && e.message.includes(b) && !Object.values(over).some(v => e.message.includes(String(v))),
        a,
      )
    }
  })

  test('a constant of the wire cannot be set from the environment', () => {
    for (const k of WIRE_LIMITS) {
      const name = limitEnvName(k)
      assert.throws(() => parse({ [name]: '1' }), (e: Error) => e.message.includes(name) && /constante do fio/.test(e.message), name)
    }
    assert.deepEqual([...WIRE_LIMITS], ['maxPreAuth', 'maxOuter', 'authDeadlineMs', 'failDelayMs', 'routesPerHouse'])
  })

  test('an unknown name with the prefix refuses', () => {
    assert.throws(() => parse({ RELAY_LIMIT_CONNS_PER_IPP: '5' }), /RELAY_LIMIT_CONNS_PER_IPP/)
    assert.throws(() => parse({ RELAY_LIMIT_: '5' }), /RELAY_LIMIT_/)
    assert.throws(() => parse({ RELAY_LIMIT_CONNSPERIP: '5' }))
  })
})
