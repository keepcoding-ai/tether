// Redaction of the fault registry's free text. Every secret here is invented and assembled at run time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redactText } from '../../src/core/faults-redact.ts'
import { faultLine } from '../../src/core/faults.ts'
import { faultReport } from '../../app/shared/fault-report.ts'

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

const ESC = String.fromCharCode(27)
// A 40-character key shape with slashes, invented and assembled so no scanner reads it as one.
const AWS = ['qT7mZx2/Lp9', 'Vb4Nc+Rk8Wd', '1Hs6Yf/Jg3Ae', '5Uo0Bi'].join('')
const V = 'Zq7fakeVALUE'

const hides = (input: string, ...leaks: string[]): void => {
  const out = redactText(input)
  assert.ok(out.includes('[redacted]'), `${input} -> ${out}`)
  for (const leak of leaks.length ? leaks : [V]) assert.ok(!out.includes(leak), `${input} -> ${out}`)
}

test('a harmless name does not swallow the assignment after it', () => {
  hides(`Error: token=${V}`)
  hides(`env: API_KEY=${V}`)
  hides(`https://h/x?api_key=${V}`)
  hides(`msg: "secret=${V}"`)
  hides(`TokenError: password=${V}`)
  assert.equal(redactText(`Error: token=${V}`), 'Error: token=[redacted]')
})

test('terminal colours do not hide a value', () => {
  hides(`API_KEY=${ESC}[32m${V}${ESC}[39m`)
  hides(`${ESC}[1mpassword${ESC}[0m: ${V}`)
  hides(`API_KEY=\\u001b[32m${V}\\u001b[39m`)
  assert.equal(redactText(`${ESC}[31mfailed${ESC}[0m`), 'failed')
})

test('escaped quotes, command lines, query codes and provider shapes', () => {
  hides(`{\\"password\\":\\"${V}\\"}`)
  hides(`{\\"password\\":\\"ab\\\\\\"${V}\\"}`)
  hides(`curl -u admin:${V} https://h/x`)
  hides(['curl', '--user', `"admin:two ${V}"`, 'h'].join(' '))
  hides(`curl --user=admin:${V}`)
  hides(`Command failed: mysql -h db -u root -p${V} app`)
  hides(`mysqldump.exe -p'${V}' app`)
  hides(`GET /cb?code=${V}&state=1`)
  hides(`refused ya29.${V}-more`, V, 'ya29.')
  hides(`rejected ${AWS} by sts`, AWS.slice(0, 11), AWS.slice(-12))
  assert.equal(redactText(`Server=db;Password=Ab,Cd(${V});Timeout=3`), 'Server=db;Password=[redacted];Timeout=3')
  assert.equal(redactText('login(password=abc,def) failed'), 'login(password=[redacted]) failed')
})

test('network shares, encoded paths and names with a space', () => {
  const cases: [string, string][] = [
    ['open \\\\wsl$\\Ubuntu\\home\\maria\\a.ts', 'open ~\\a.ts'],
    ['open \\\\wsl.localhost\\Ubuntu\\home\\maria', 'open ~'],
    ['open //wsl.localhost/Ubuntu/home/maria/a', 'open ~/a'],
    ['open \\\\fs01\\homes\\maria\\x', 'open ~\\x'],
    ['{"p":"\\\\\\\\fs01\\\\homes\\\\maria"}', '{"p":"~"}'],
    ['u=c%3A%5CUsers%5Cmaria%5Cproj', 'u=~%5Cproj'],
    ['u=%2Fhome%2Fmaria%2Fproj', 'u=~%2Fproj'],
    ['cannot open C:\\Users\\Maria Silva', 'cannot open ~'],
    ['cannot open C:\\Users\\Maria da Silva (denied)', 'cannot open ~ (denied)'],
    ['C:\\Users\\Maria Error: denied', '~ Error: denied'],
  ]
  for (const [input, want] of cases) assert.equal(redactText(input), want, input)
})

test('the added rules leave ordinary error text readable', () => {
  for (const s of [
    'Error: ENOENT: no such file or directory, open D:\\app\\config.json',
    "{ errno: -4058, code: 'ENOENT', syscall: 'open' }",
    'code: ENOENT',
    'Process exited with code 1 (exit code: 137)',
    'error code=ERR_MODULE_NOT_FOUND',
    '    at async Server.handle (file:///D:/app/dist/server.mjs:120:17)',
    '    at Object.<anonymous> (node:internal/modules/cjs/loader:1554:14)',
    'Cannot find module src/components/AccountSettings/Panel2View', // secret-guard:allow (invented test fixture)
    'open src/features/Billing2/InvoiceTable/RowItem failed', // secret-guard:allow (invented test fixture)
    'docker run -u 1000:1000 image',
    'git push -u origin main',
    'gcc -pthread -pedantic main.c',
    'serve -p3000 failed',
    'at query (D:\\app\\mysql.ts:12:3)',
    'GET /items?page=2&code=404',
    'open \\\\fs01\\share\\reports\\q3.csv',
    'open D:\\\\proj\\\\src\\\\users\\\\list.ts',
    'GET https://example.com/home/settings',
    'msg: "connection reset" status: 502',
  ]) assert.equal(redactText(s), s)
})

test('a long chain of assignments is scanned in linear time', () => {
  const start = performance.now()
  redactText('a='.repeat(50_000))
  assert.ok(performance.now() - start < 2000)
})

test('a secret split by a character the report drops is still masked there', () => {
  const token = `ghp_${FAKE}`
  const cut = (mark: string): string => `${token.slice(0, 9)}${mark}${token.slice(9)}`
  const up = String.raw`\u001B`
  const cases = [
    `password=\uFEFF${V}`,
    `run --token \uFEFF${V}`,
    `pass\u200Bword=${V}`,
    `refused ${cut('\u200B')}`,
    `refused ${cut('\u00AD')}`,
    `API_K\u0000EY=${V}`,
    `API_KEY=${up}[32m${V}${up}[39m`,
    [`curl`, `-uadmin:${V}`, `https://h/x`].join(' '),
    [`curl.exe -s`, `-u"admin:two ${V}"`, `h`].join(' '),
  ]
  for (const input of cases) {
    const line = faultLine({ kind: 'error', source: 'daemon', message: input, stack: input }, 0)
    const report = faultReport({ ...line, count: line.n, first: line.ts, last: line.ts })
    assert.ok(report.includes('[removido]'), `${input} -> ${report}`)
    for (const leak of [V, FAKE, FAKE.slice(6)]) assert.ok(!report.includes(leak), `${input} -> ${report}`)
  }
  assert.equal(redactText('jest -update:snapshots'), 'jest -update:snapshots')
  assert.equal(redactText(['curl', '-u1000:1000 h'].join(' ')), ['curl', '-u1000:1000 h'].join(' '))
})
