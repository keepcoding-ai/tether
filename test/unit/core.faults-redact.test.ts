// Redaction of the fault registry's free text. Every secret here is invented and assembled at run time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redactText } from '../../src/core/faults-redact.ts'

const FAKE = 'FAKEfake0123456789'
const pem = (edge: string, label: string): string => `${'-'.repeat(5)}${edge} ${label}PRIVATE KEY${'-'.repeat(5)}`

test('tokens, keys and passwords never survive', () => {
  const cases = [
    `401 for sk-${'ant-api03-'}${FAKE}`,
    `stripe sk_live_${FAKE}`,
    `github ghp_${FAKE} and github_pat_${FAKE}`,
    `gitlab glpat-${FAKE}`,
    `slack xoxb-${FAKE}`,
    `aws AKIA${'FAKE'.repeat(4)}`,
    `google AIza${FAKE}${FAKE}`,
    `jwt eyJ${FAKE}.eyJ${FAKE}.${FAKE}`,
    `Authorization: Bearer ${FAKE}`,
    `{"authorization":"Basic ${FAKE}"}`,
    `sent Bearer ${FAKE} upstream`,
    `Cookie: sid=${FAKE}; theme=dark`,
    `token=${FAKE}`,
    `password: ${FAKE}`,
    `API_KEY = "${FAKE} with spaces"`,
    `{"clientSecret":"${FAKE}"}`,
    `run --password ${FAKE} now`,
    `GET /x?access_token=${FAKE}&page=2`,
    `postgres://admin:${FAKE}@db.local:5432/app`,
    `https://${FAKE}@github.com/a/b.git`,
    `${pem('BEGIN', 'RSA ')}\n${FAKE}\n${pem('END', 'RSA ')}`,
    `cut ${pem('BEGIN', '')}\n${FAKE}`,
    `opaque value q7Zp2Lm9Xc4Vb8Nk1Rt6Yw3Hs5Jd0Fg-aQeUiOo rejected`, // secret-guard:allow (invented test fixture)
  ]
  for (const input of cases) {
    const out = redactText(input)
    assert.ok(out.includes('[redacted]'), `${input} -> ${out}`)
    assert.ok(!out.includes(FAKE) && !out.includes('q7Zp2Lm9'), `${input} -> ${out}`)
  }
})

test('exact secrets are removed; short ones are not searched for', () => {
  assert.equal(redactText('a hunter2hunter2 b', { secrets: ['hunter2hunter2'] }), 'a [redacted] b')
  assert.equal(redactText('a short b', { secrets: ['short'] }), 'a short b')
})

test('the user home folder becomes ~ in every spelling', () => {
  const cases: [string, string][] = [
    ['at C:\\Users\\fulano\\proj\\a.ts:1:2', 'at ~\\proj\\a.ts:1:2'],
    ['at file:///C:/Users/fulano/proj/a.ts:1:2', 'at file:///~/proj/a.ts:1:2'],
    ['{"p":"C:\\\\Users\\\\fulano\\\\x"}', '{"p":"~\\\\x"}'],
    ['open C:\\Users\\Fulano de Tal\\x failed', 'open ~\\x failed'],
    ['open /home/fulano/x', 'open ~/x'],
    ['open /Users/fulano', 'open ~'],
    ['open /c/Users/fulano/x', 'open ~/x'],
    ['open /mnt/c/Users/fulano/x', 'open ~/x'],
    ['open c:\\users\\fulano\\x', 'open ~\\x'],
    ['dir C--Users-fulano-proj', 'dir ~-proj'],
  ]
  for (const [input, want] of cases) assert.equal(redactText(input), want, input)
  assert.equal(redactText('open D:\\people\\Ana Maria\\x', { home: 'D:\\people\\Ana Maria' }), 'open ~\\x')
})

test('ordinary text, error names and source positions stay', () => {
  for (const s of [
    'TokenError: unexpected end of input',
    '    at login (D:\\app\\src\\auth.ts:12:3)',
    'ENOENT: no such file, open D:\\data\\notes.md',
    'commit 7096cbf76a1b2c3d4e5f60718293a4b5c6d7e8f9 failed', // secret-guard:allow (invented test fixture)
    'GET http://localhost:3000/api/items 500',
    'GET /api/users/42 and /api/home/settings',
  ]) assert.equal(redactText(s), s)
})
