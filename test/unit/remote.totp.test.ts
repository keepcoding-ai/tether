// The code of an authenticator app, the pure half (src/remote/totp.ts, src/remote/ways.ts): the vectors of RFC 6238, the
// one step of tolerance, what a device sends in place of the code, the URI an app reads, and who gets which way at first.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { ascii, base32, equal, toHex } from '../../src/remote/bytes.ts'
import { assertionChallenge, isCodeProof, decodeReq, encodeReq, OP_CODES, OP_TABLE } from '../../src/remote/index.ts'
import { codeAnswer, codeProof, importTotpKey, matchTotp, otpauthUri, totpCode, totpStep, typedTotp, TOTP_TOLERANCE } from '../../src/remote/totp.ts'
import { chosenWays, defaultWays, waysOf } from '../../src/remote/ways.ts'

const RFC_SECRET = ascii('12345678901234567890')

describe('RFC 6238, SHA-1', () => {
  test('the vectors of appendix B, in their eight digits and in the six an app shows', async () => {
    const key = await importTotpKey(RFC_SECRET)
    for (const [s, code] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']] as const) {
      assert.equal(await totpCode(key, totpStep(s * 1000), 8), code, `T=${s}`)
      assert.equal(await totpCode(key, totpStep(s * 1000)), code.slice(2), `T=${s}, six digits`)
    }
  })

  test('the vectors of RFC 4226 (the counter alone)', async () => {
    const key = await importTotpKey(RFC_SECRET)
    const codes = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => totpCode(key, n)))
    assert.deepEqual(codes, ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'])
  })

  test('one step of the clock on each side and no more; the key cannot be taken out again', async () => {
    const key = await importTotpKey(RFC_SECRET)
    const now = 1_700_000_010_000
    const at = totpStep(now)
    assert.equal(TOTP_TOLERANCE, 1)
    for (const d of [-2, -1, 0, 1, 2]) {
      const got = await matchTotp(key, now, ascii(await totpCode(key, at + d)), ascii)
      assert.equal(got, Math.abs(d) <= 1 ? at + d : undefined, `${d} steps`)
    }
    assert.equal(await matchTotp(key, now, ascii('12345'), ascii), undefined, 'a shorter one')
    assert.equal(key.extractable, false)
    await assert.rejects(importTotpKey(new Uint8Array(4)))
  })

  test('the URI an app reads: the key in base32, and what Google Authenticator expects', () => {
    const u = new URL(otpauthUri(RFC_SECRET, 'casa: do Guga'))
    assert.deepEqual([u.protocol, u.host, decodeURIComponent(u.pathname)], ['otpauth:', 'totp', '/Tether:casa  do Guga'])
    assert.deepEqual(Object.fromEntries(u.searchParams), { secret: base32(RFC_SECRET).toUpperCase(), issuer: 'Tether', algorithm: 'SHA1', digits: '6', period: '30' })
  })

  test('what the person types', () => {
    assert.deepEqual(['123456', '123 456', ' 123-456 ', '12345', '1234567', '12345a', '١٢٣٤٥٦', 123456, undefined].map(typedTotp), ['123456', '123456', '123456', undefined, undefined, undefined, undefined, undefined, undefined])
  })
})

describe('what the device sends', () => {
  const session = new Uint8Array(16).fill(7)
  const act = (op: number, body: string, id = 1) => assertionChallenge(session, 1, { purpose: 'act', op, actId: new Uint8Array(16).fill(id), body: ascii(body) })

  test('the answer is of one challenge: another act, another body, another actId, another counter or session gives another', async () => {
    const a = await act(0x0601, '{"deviceId":"a"}')
    const all = [
      a, await act(0x0404, '{"deviceId":"a"}'), await act(0x0601, '{"deviceId":"b"}'), await act(0x0601, '{"deviceId":"a"}', 2),
      await assertionChallenge(session, 2, { purpose: 'unlock' }), await assertionChallenge(new Uint8Array(16).fill(8), 2, { purpose: 'unlock' }),
    ]
    assert.equal(new Set(await Promise.all(all.map(async (c) => toHex(await codeAnswer(c, '123456'))))).size, all.length)
    assert.notEqual(toHex(await codeAnswer(a, '123456')), toHex(await codeAnswer(a, '123457')))
  })

  test('the code itself is not in the request; the proof survives the envelope and is told from a WebAuthn one', async () => {
    const proof = await codeProof(3, await act(0x0601, '{}'), '908172')
    const content = encodeReq({ reqId: 1, op: 0x0601, actId: new Uint8Array(16), uvProof: proof, body: ascii('{}') })
    assert.equal(Buffer.from(content).includes('908172'), false)
    const back = decodeReq(content).uvProof!
    assert.ok(isCodeProof(back) && back.uvCtr === 3 && equal(back.signature, proof.signature))
    assert.equal(isCodeProof({ ...proof, authenticatorData: new Uint8Array(37) }), false)
    assert.equal(isCodeProof({ ...proof, signature: new Uint8Array(70) }), false)
  })
})

describe('the ways of a device', () => {
  test('a computer that typed the code gets both; a phone, a tablet that says it is a Mac by the QR, or a name that says nothing, its own lock', () => {
    const of = (name: string, access: 'code' | 'qr' = 'code') => defaultWays({ name, access })
    for (const os of ['Windows', 'Mac', 'Linux']) assert.deepEqual(of(`Navegador (${os})`), ['lock', 'code'])
    for (const os of ['Android', 'iPhone', 'iPad']) assert.deepEqual(of(`Navegador (${os})`), ['lock'])
    assert.deepEqual([of('Navegador (Mac)', 'qr'), of('Navegador'), of('Windows')], [['lock'], ['lock'], ['lock']])
  })

  test('a row of before keeps its own lock; a row that does not parse has none; a choice is taken whole or refused', () => {
    assert.deepEqual([waysOf(undefined), waysOf([]), waysOf(['code', 'x', 'lock']), waysOf('code'), waysOf(null)], [['lock'], [], ['lock', 'code'], [], []])
    assert.deepEqual([chosenWays([]), chosenWays(['code', 'lock', 'code']), chosenWays(['code', 'x']), chosenWays('code'), chosenWays(undefined)], [[], ['lock', 'code'], undefined, undefined, undefined])
  })

  test('no operation of the wire takes a way: the one line that speaks of them reads, with an empty body', () => {
    assert.deepEqual(OP_TABLE['uv.ways'], { scope: 'session', presence: 'none', mutates: false, gesture: false, body: [], pipe: [] })
    for (const n of Object.keys(OP_CODES)) {
      const body = (OP_TABLE[n as keyof typeof OP_TABLE] as { body?: readonly string[] }).body ?? []
      assert.ok(!body.some((k) => /way/i.test(k)), n)
      if (n !== 'uv.ways') assert.doesNotMatch(n, /way/i)
    }
  })
})
