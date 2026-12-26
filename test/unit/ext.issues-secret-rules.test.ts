import test from 'node:test'
import assert from 'node:assert/strict'
import { HIDDEN, hideSecrets, KIND_WORDS, secretsIn, type SecretKind } from '../../app/shared/records/secret-rules.ts'

// Every sample is built from pieces at run time and is plainly false.
const x = (n: number, c = 'x') => c.repeat(n)
const fake = 'Falsa' + '123' + '!x'
const pem = (label: string, end = true) => ['-----BEGIN ' + label + '-----', x(64, 'A'), x(20, 'B') + '==', ...(end ? ['-----END ' + label + '-----'] : [])].join('\n')

/** The pieces found, as `kind:text`. */
const found = (text: string) => secretsIn(text).map(f => `${f.kind}:${text.slice(f.start, f.end)}`)

test('private keys: the whole block, also cut short or written on one line', () => {
  for (const label of ['PRIVATE' + ' KEY', 'RSA PRIVATE' + ' KEY', 'OPENSSH PRIVATE' + ' KEY', 'PGP PRIVATE' + ' KEY BLOCK']) {
    const key = pem(label)
    assert.deepEqual(found(`antes\n${key}\ndepois`), [`chave-privada:${key}`])
    const cut = pem(label, false)
    assert.deepEqual(found(`${cut}\nesse foi o fim`), [`chave-privada:${cut}`])
    const flat = key.replaceAll('\n', '\\n')
    assert.deepEqual(found(`"${flat}"`), [`chave-privada:${flat}`])
  }
})

test('tokens of known services and JWT', () => {
  const samples = [
    'gh' + 'p_' + x(36), 'github' + '_pat_' + x(40), 'gl' + 'pat-' + x(20), 'sk' + '-ant-api03-' + x(40), 'sk' + '-' + x(40),
    'sk' + '_live_' + x(24), 'xo' + 'xb-' + x(30, '1'), 'AK' + 'IA' + x(16, 'X'), 'AI' + 'za' + x(35), 'np' + 'm_' + x(36),
    'h' + 'f_' + x(34), '1'.repeat(9) + ':AA' + x(33), ['ey' + 'J' + x(20), 'ey' + 'J' + x(20), x(30)].join('.'),
  ]
  for (const s of samples) {
    assert.deepEqual(found(`use ${s} aqui.`), [`token:${s}`], s.slice(0, 6))
    assert.deepEqual(found(`token=${s}`), [`token:${s}`], s.slice(0, 6))
  }
})

test('a password inside an address: only the password', () => {
  const url = (pass: string) => 'postgres' + '://ana:' + pass + '@' + 'localhost:5432/base'
  assert.deepEqual(found(url(fake)), [`senha-em-endereco:${fake}`])
  for (const pass of ['${SENHA}', '<senha>', x(8, '*'), 'password']) assert.deepEqual(found(url(pass)), [], pass)
})

test('a password written out is found and is not sure', () => {
  for (const text of [`senha=${fake}`, `password: ${fake}`, `DB_PASSWORD="${fake}"`, `"api_key": "${fake}"`, `**Senha:** ${fake}`, `clientSecret = '${fake}'`, `token=${fake}.`]) {
    assert.deepEqual(found(text), [`senha-escrita:${fake}`], text)
    assert.equal(secretsIn(text)[0]!.sure, false)
  }
})

test('prose, references, hashes and links pass', () => {
  const uuid = ['1'.repeat(8), '2222', '3333', '4444', '5'.repeat(12)].join('-')
  for (const text of [
    'a senha é trocada toda semana', 'token=<seu token>', 'password: ********', 'token: ${TOKEN}', 'senha=$SENHA_DO_BANCO',
    'apiKey: process.env.API_KEY_2', 'const token = req.headers2.token', 'password: string', 'token: userToken', 'senha: obrigatória',
    'secret: getSecret("a1")', 'token_expires: 2026-12-26', 'PWD=/home/ana/x1', 'author: ana123456', uuid, 'commit ' + 'a1b2c3d4'.repeat(5),
    'https://github.com/dono/repo/issues/84#issuecomment-123456', 'sha256:' + 'ab12'.repeat(16),
    'data:image/png;base64,iVBORw0KGgo' + 'AB+/cd90'.repeat(500) + '==', 'task-' + x(30, '1'), 'sk-learn-pipeline-for-text-classification',
    'o cabeçalho -----BEGIN PRIVATE' + ' KEY----- abre o arquivo', 'https://localhost:3000/a@b', 'mailto:ana@exemplo.com',
  ]) assert.deepEqual(found(text), [], text.slice(0, 60))
})

test('hiding replaces each finding and leaves nothing to find', () => {
  const token = 'gh' + 'p_' + x(36)
  const text = `um ${token} e senha=${fake} fim`
  const hidden = hideSecrets(text, secretsIn(text))
  assert.equal(hidden, `um ${HIDDEN} e senha=${HIDDEN} fim`)
  assert.deepEqual(secretsIn(hidden), [])
  assert.equal(hideSecrets(text, secretsIn(text).filter(f => f.sure)), `um ${HIDDEN} e senha=${fake} fim`)
})

test('what is put in the place of a secret is never found, wherever it stands', () => {
  for (const before of ['senha=', 'senha: ', 'password="', '{"token":"', 'https://u:', 'Bearer ', "secret = '"]) for (const end of ['', ' fim', '"', "'", '@h.com/x']) assert.deepEqual(secretsIn(before + HIDDEN + end), [], before)
})

test('a finding never carries the text, and every kind has words', () => {
  assert.deepEqual(Object.keys(secretsIn(`senha=${fake}`)[0]!).sort(), ['end', 'kind', 'start', 'sure'])
  for (const kind of ['chave-privada', 'token', 'senha-em-endereco', 'senha-escrita'] satisfies SecretKind[]) assert.match(KIND_WORDS[kind], /^parece /)
})

// The cost has to follow the size: four times the text is about 4 times the time, and 16 when a rule is quadratic. A busy machine slows
// both sizes, so what is compared is the best of each, and times under the floor say nothing. The limit is only for what never ends.
const [SMALL, LARGE, MOST_GROWTH, FLOOR_MS, LIMIT_MS] = [250_000, 1_000_000, 8, 50, 3000]

test('hostile text costs in proportion to its size, up to 1 MB', () => {
  const units = [
    'a', 'a.', 'a-', 'sk-', 'eyJ' + x(9) + '.', '1', ' ', '\n', 'token=', 'senha: ', 'password="', 'x://a:', '://', 'a@',
    '-----BEGIN PRIVATE' + ' KEY-----\n', '-----BEGIN PRIVATE' + ' KEY', '-----BEGIN ', 'uma frase comum sobre a senha. ', 'AB+/cd90',
  ]
  for (const unit of units) {
    const [small, large] = [SMALL, LARGE].map((size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)) as [string, string]
    const time = (text: string): number => { const t = performance.now(); secretsIn(text); return performance.now() - t }
    let [a, b] = [Infinity, Infinity]
    const fine = (): boolean => b < FLOOR_MS || (b < LIMIT_MS && b / a < MOST_GROWTH)
    for (let i = 0; i < 5 && !fine() && !(b >= LIMIT_MS && b < Infinity); i++) {
      a = Math.min(a, time(small))
      assert.ok(a < LIMIT_MS, `${JSON.stringify(unit)}: ${Math.round(a)} ms for ${SMALL} characters`) // the large one could take minutes
      b = Math.min(b, time(large))
    }
    assert.ok(fine(), `${JSON.stringify(unit)}: ${Math.round(a)} ms for ${SMALL} characters, ${Math.round(b)} ms for ${LARGE} (${(b / a).toFixed(1)} times)`)
  }
})
