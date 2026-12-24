// The account at an organization, the pure side (src/agents/hands-account.ts): the address, the remembered file, the arguments,
// and what is read of the texts `hands agents`, `hands login` and `hands logout` write (soul-cli 0.2.9).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { accountArgs, accountFileText, failureOf, handsOrigin, loginEnd, logoutEnd, parseAccountFile, parseHandsAgents, plainLines, readLogin, safeDetail, type HandsProblem } from '../../src/agents/hands-account.ts'

const ORG = 'https://agentes.exemplo.com'
const LOGIN = `using ${ORG}
asking this host for a login code…

your code
  KTRP-4821

open ${ORG}/device?user_code=KTRP-4821
(tried to open your browser too)
an administrator can also approve this from the host machine with supervisor device approve KTRP-4821 --sub <your e-mail> --house <house id>

waiting for approval (the code is valid for 10 minutes)…
`
const kind = (p: HandsProblem | 'out' | 'kept' | undefined): string | undefined => (typeof p === 'object' ? p.kind : p)

describe('the address', () => {
  test('becomes the origin; https, or http on this machine only', () => {
    for (const [typed, origin] of [
      [' https://Agentes.Exemplo.com/app/x?y=1#z ', ORG], ['agentes.exemplo.com', ORG], ['https://a.com:8443/', 'https://a.com:8443'],
      ['http://localhost:8521/api', 'http://localhost:8521'], ['http://127.0.0.1:8521', 'http://127.0.0.1:8521'], ['localhost:8521', 'http://localhost:8521'],
    ]) assert.equal(handsOrigin(typed), origin, typed)
  })
  test('anything else is refused', () => {
    for (const typed of ['', '  ', 'http://agentes.exemplo.com', 'http://localhost.evil.com', 'http://127.0.0.2', 'ftp://a.com', 'file:///c:/x', 'javascript:alert(1)', 'https://eu:senha@a.com', 'https://a.com/a b', 'a.com\n--x', undefined, 7, {}]) {
      const r = handsOrigin(typed)
      assert.equal(r, undefined, String(typed))
    }
  })
  test('the file holds the address alone, and a bad one reads as none', () => {
    assert.deepEqual(JSON.parse(accountFileText(ORG)), { v: 1, address: ORG })
    assert.equal(parseAccountFile(accountFileText(ORG)), ORG)
    for (const bad of [undefined, '', '{', 'null', '[]', '{"address":7}', '{"address":"http://fora.com"}']) assert.equal(parseAccountFile(bad), undefined, String(bad))
  })
  test('goes as one argument right after -H', () => {
    assert.deepEqual(accountArgs('agents', ORG), ['agents', '-H', ORG, '--json'])
    assert.deepEqual(accountArgs('login', ORG), ['login', '-H', ORG])
    assert.deepEqual(accountArgs('logout', ORG), ['logout', '-H', ORG])
  })
})

describe('reading the sign-in', () => {
  const login = { code: 'KTRP-4821', url: `${ORG}/device?user_code=KTRP-4821`, browserOpened: true, validForMs: 600_000 }
  test('the code, the address and the validity', () => assert.deepEqual(readLogin(LOGIN), { step: 'code', login }))
  test('with colours and CRLF it reads the same', () => {
    const coloured = LOGIN.split('\n').map((l) => (l ? `\x1b[90m${l}\x1b[39m` : l)).join('\r\n').replace('KTRP-4821\x1b', '\x1b[1m\x1b[95mKTRP-4821\x1b[39m\x1b[22m\x1b')
    assert.deepEqual(readLogin(coloured), { step: 'code', login })
  })
  test('the bare address, a browser that was not opened, seconds', () => {
    const text = LOGIN.replace('?user_code=KTRP-4821\n', ' and enter it\n').replace('(tried to open your browser too)\n', '').replace('10 minutes', '45 seconds')
    assert.deepEqual(readLogin(text), { step: 'code', login: { ...login, url: `${ORG}/device`, browserOpened: false, validForMs: 45_000 } })
  })
  test('cut anywhere before the end of its last line, it is still asking', () => {
    for (let i = 0; i < LOGIN.length; i++) assert.deepEqual(readLogin(LOGIN.slice(0, i)), { step: 'asking' }, `cut at ${i}`)
  })
  test('waiting with no code or no address it knows is unreadable', () => {
    for (const text of [LOGIN.replace('your code', 'the code'), LOGIN.replace('  KTRP-4821', '  <b>oi</b>'), LOGIN.replace('open https', 'visit https'), 'waiting for approval…\n']) assert.deepEqual(readLogin(text), { step: 'unreadable' })
  })
  test('how it ends', () => {
    const ends: [number | null, string, string | undefined][] = [
      [0, `${LOGIN}signed in as eu@exemplo.com · house 0b1c — the key is stored in C:\\x\\hands\\data\n`, undefined],
      [0, 'now using house 0b1c at https://a.com\n', undefined],
      [0, 'something else\n', 'not-understood'],
      [1, `${LOGIN}hands: the login was denied\n`, 'denied'],
      [1, `hands: the sign-in at ${ORG} expired — run hands login -H ${ORG} again\n`, 'code-expired'],
      [1, 'hands: the key this host issued is not for house 0b1c as a@b.c — nothing was stored\nit was approved by d@e.f; to accept a key for that person, run hands login\n', 'other-person'],
      [1, `hands: no Supervisor found for "${ORG}"; tried: ${ORG}/api/v1\n`, 'unreachable'],
      [1, "hands: couldn't reach the host to start the login — fetch failed\n", 'unreachable'],
      [1, 'hands: the host refused to start the login (HTTP 503)\n', 'unreachable'],
      [1, 'hands: the host refused to start the login (HTTP 400: nope)\n', 'not-understood'],
      [2, 'error: missing -H <url>\n', 'not-understood'],
    ]
    for (const [code, text, expected] of ends) assert.equal(kind(loginEnd(code, text)), expected, text)
  })
})

describe('reading the failures', () => {
  test('of the list', () => {
    const cases: [string, string][] = [
      [`hands: no access key for ${ORG} — no hosts.json entry in C:\\Users\\x\\.tether\\hands\\data`, 'no-account'],
      [`hands: the access key for ${ORG} is waiting to be revoked (a logout could not reach the host) — run hands logout -H ${ORG} again`, 'no-account'],
      [`hands: the access key for ${ORG} is bound to this device's key, which is missing from C:\\x — run hands login`, 'expired'],
      ['\x1b[31mhands: key_expired\x1b[39m', 'expired'], ['hands: key_revoked', 'expired'], ['hands: unauthorized', 'expired'], ['hands: dpop_required', 'expired'], ['hands: the host answered 401', 'expired'],
      ['hands: fetch failed', 'unreachable'], ['hands: Unable to connect. Is the computer able to access the url?', 'unreachable'], ['hands: The operation timed out.', 'unreachable'], ['hands: The operation was aborted due to timeout', 'unreachable'],
      ['hands: the host answered 502', 'unreachable'], ['hands: houses_unavailable', 'unreachable'], ['hands: dpop_replay_unavailable', 'unreachable'],
      ['hands: the host answered 404', 'not-understood'], ['', 'not-understood'],
    ]
    for (const [text, expected] of cases) assert.equal(failureOf(`${text}\n`).kind, expected, text)
  })
  test('the words of an address or a folder decide nothing', () => {
    assert.equal(failureOf('hands: odd thing at https://timeout.unauthorized.com/key_expired in C:\\no\\timeout\\unauthorized\n').kind, 'not-understood')
  })
  test('of the sign-out', () => {
    assert.equal(logoutEnd(0, ''), 'out')
    assert.equal(logoutEnd(1, `hands: no access key held for ${ORG}\n`), 'out')
    assert.equal(logoutEnd(1, 'hands: 1 key(s) are STILL VALID on the server (key ids: k1) — the host did not answer (fetch failed); they are kept here\n'), 'kept')
    assert.equal(kind(logoutEnd(1, 'hands: C:\\x\\hosts.json could not be read: any key it holds was NOT revoked\n')), 'not-understood')
  })
})

describe('the list', () => {
  test('id and name, nothing else; no name shows the id; repeated and id-less rows out', () => {
    const rows = [{ id: 'sara', kind: 'agent', persona_name: 'Sara', persona_avatar: 'data:x', current: true }, { id: 'bento' }, { persona_name: 'sem id' }, { id: 'sara' }, { id: 'sara_l', kind: 'staffer', persona_name: ' L\u202eia ' }]
    assert.deepEqual(parseHandsAgents(JSON.stringify(rows)), [{ id: 'sara', name: 'Sara' }, { id: 'bento', name: 'bento' }, { id: 'sara_l', name: 'Lia' }])
  })
  test('empty is a list; another format is not', () => {
    assert.deepEqual(parseHandsAgents('[]\n'), [])
    for (const bad of ['', 'x', '{}', 'null', '[1]', '[{"name":"x"}]']) assert.equal(parseHandsAgents(bad), undefined, bad)
  })
})

test('what goes to the log: one short line, nothing of a key, a person or a code', () => {
  const s = safeDetail(`\x1b[31mhands: odd sup_abc123DEF for eu@exemplo.com code KTRP-4821\nat ${ORG}/device?user_code=KTRP-4821\x1b[39m ${'x '.repeat(400)}`)
  assert.ok(s.startsWith('hands: odd'), s)
  for (const leak of ['sup_', 'abc123', 'eu@', 'KTRP', '4821', '\x1b', '\n']) assert.ok(!s.includes(leak), `${leak} in ${s}`)
  assert.ok(s.length <= 300)
  assert.deepEqual(plainLines('\x1b]0;t\x07a\r\nb\u202e'), ['a', 'b'])
})
