// A secret in a note or in a board (#84) never leaves the machine, and holds back nothing else. The secrets are invented and made of
// pieces here; no assertion says a text that has one.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { objectsOf, SLOW } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'
import { carry, things, type ThingsHome } from './things-homes.ts'

const TOKEN = ['gh', 'p_', 'Q7w2'.repeat(9)].join('')
const PASS = ['Zk4', 'vN9', 'tR2', 'xB7'].join('')
const IN_BOARD = ['gh', 'p_', 'M3x8'.repeat(9)].join('')
const IN_KEY = 'conteúdo do arquivo de chave'

describe('an invented secret', () => {
  const { root, home } = things()
  let remote: string
  let a: ThingsHome
  let b: ThingsHome
  const sent = (text: string): boolean => objectsOf(remote).includes(text)

  before(async () => {
    remote = bareRemote(root())
    ;[a, b] = [home('a'), home('b')]
    a.put('certa.md', `antes\n${TOKEN}\ndepois\n`)
    a.put('duvidosa.md', `${['sen', 'ha'].join('')} = ${PASS}\n`)
    a.put('id_rsa', IN_KEY)
    for (let i = 0; i < 3; i++) a.put(`limpa ${i}.md`, `limpa ${i}\n`)
    await Promise.all([a.start(), b.start()])
    await a.board('create', { name: 'Com segredo', filter: { text: IN_BOARD } })
    await a.board('create', { name: 'Limpo', filter: { text: 'cabo' } })
  }, SLOW)

  test('it is in no object of the remote, she is asked, and the others went', SLOW, async () => {
    const { notes, boards } = await a.settle()
    assert.deepEqual(notes.held.map((h) => [h.name, h.findings.every((f) => f.sure)]).sort(), [['certa.md', true], ['duvidosa.md', false], ['id_rsa', true]])
    assert.deepEqual(boards.held.map((h) => h.name), ['Com segredo'])
    for (const secret of [TOKEN, PASS, IN_BOARD]) assert.equal(JSON.stringify([notes, boards]).includes(secret), false, 'the state never says it')
    await a.connect(remote)
    await b.connect(remote)
    await b.settle()
    assert.deepEqual(Object.keys(b.here()), ['limpa 0.md', 'limpa 1.md', 'limpa 2.md'])
    assert.deepEqual((await b.boards()).map((x) => x.name), ['Limpo'])
    assert.equal(sent('limpa 1'), true, 'the search finds what went')
    assert.deepEqual([TOKEN, PASS, IN_BOARD, IN_KEY].map(sent), [false, false, false, false])
  })

  test('taken out of the text, the note goes, and the remote still never had it; the doubtful one goes only once she says so', SLOW, async () => {
    const sure = (await a.note('travel')).held.find((h) => h.name === 'certa.md')!
    await assert.rejects(a.note('travel-held', { id: sure.id, say: 'carry' }), { code: 'sure' })
    a.put('certa.md', 'antes\ndepois\n')
    const doubtful = (await a.note('travel')).held.find((h) => h.name === 'duvidosa.md')!
    await a.note('travel-held', { id: doubtful.id, say: 'carry' })
    await carry(a, b)
    assert.deepEqual(Object.keys(b.here()), ['certa.md', 'duvidosa.md', 'limpa 0.md', 'limpa 1.md', 'limpa 2.md'])
    assert.deepEqual([TOKEN, IN_BOARD, IN_KEY].map(sent), [false, false, false])
    assert.equal(sent(PASS), true)
  })
})
