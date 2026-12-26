// The issues that travel (#84) with the setting off, and turned on with secrets in the texts: what she hides is in no object of the
// repository. The homes and the person are issues-homes.ts's; every cycle is the real CLI's.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { before, describe, test } from 'node:test'
import { HIDDEN } from '../../app/shared/records/secret-rules.ts'
import { type IssuesHome, objectsOf, pathsOf, place, SLOW, until } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'

describe('off, and then on with secrets in the texts', () => {
  const { root, home } = place()
  /** Invented, and in no file as they are. No assertion compares a text that has one: a failure would print it. */
  const HIDE = ['gh', 'p_', 'Q7w2'.repeat(9)].join('')
  const ALLOW = ['gh', 'p_', 'Z9x4'.repeat(9)].join('')
  const has = (where: string | Buffer, what: string): boolean => where.includes(what)
  let remote: string
  let a: IssuesHome
  let b: IssuesHome
  let secret: string
  let allowed: string

  before(async () => {
    remote = bareRemote(root())
    a = home('a')
    b = home('b')
    await Promise.all([a.start(), b.start()])
    const made = await a.person('create', { title: 'Com segredo', description: `o acesso é ${HIDE} e pronto` })
    secret = made.summary.id
    const asked = await a.person('ask', { issue: secret, question: 'Qual o acesso?' })
    await a.person('resolve', { issue: secret, item: asked.items[0].id, answer: `é ${HIDE}` })
    await a.person('block', { issue: secret, item: asked.items[0].id, text: `# Acesso\n\n${HIDE}\n` })
    await a.person('attach', { issue: secret, name: 'acesso.md', content: Buffer.from(`use ${HIDE}`).toString('base64') })
    allowed = (await a.person('create', { title: 'Com exemplo', description: `um exemplo: ${ALLOW}` })).summary.id
    await b.person('create', { title: 'De B' })
  }, SLOW)

  test('off on both: a cycle takes no issue to the repository, and today\'s folder is the one in use', SLOW, async () => {
    assert.equal(has(JSON.stringify(await a.said(secret)), HIDE), true, 'it is in what she wrote')
    await a.connect(remote)
    await b.connect(remote)
    await a.person('create', { title: 'Depois do ciclo' })
    await a.sync()
    await b.sync()
    assert.deepEqual(pathsOf(remote).filter((p) => /issues|registros|numeros/.test(p)), [])
    assert.equal([HIDE, ALLOW, 'Com segredo', 'De B'].some((x) => has(objectsOf(remote), x)), false)
    assert.deepEqual([(await a.all()).map((s) => s.title).sort(), (await b.all()).map((s) => s.title)], [['Com exemplo', 'Com segredo', 'Depois do ciclo'], ['De B']])
    for (const [m, n] of [[a, 3], [b, 1]] as const) {
      const s = await m.person('migration')
      assert.deepEqual([s.record, s.on, existsSync(join(m.home, 'issues-local')), m.carried()], ['today', false, false, []])
      assert.equal(readdirSync(join(m.home, 'issues')).filter((x) => x.startsWith('i_')).length, n)
    }
  })

  test('on: nothing leaves before she answers and says go; what she hides is in no object of the repository; what she allows is', SLOW, async () => {
    a.travel(true)
    await a.stop()
    const original = a.original()
    await a.start()
    let s = await a.still()
    assert.deepEqual([s.record, s.stopped?.code, s.waiting > 0, s.waiting === s.findings.length], ['today', 'findings', true, true])
    assert.equal([HIDE, ALLOW].some((x) => has(JSON.stringify(s), x)), false, 'the answer says where, never what')
    const nothingLeft = async (when: string): Promise<void> => {
      await a.sync()
      assert.deepEqual([pathsOf(remote).filter((p) => p.includes('issues/')), a.carried()], [[], []], when)
      assert.equal([HIDE, ALLOW].some((x) => has(objectsOf(remote), x)), false, when)
    }
    await nothingLeft('before any answer')
    const of = (issue: string): string[] => s.findings.filter((f) => f.issue === issue).map((f) => f.id)
    assert.ok(of(secret).length >= 4 && of(allowed).length >= 1 && of(secret).length + of(allowed).length === s.findings.length, `${of(secret).length} and ${of(allowed).length} of ${s.findings.length}`)
    await a.person('migration-answer', { hide: of(secret) })
    await assert.rejects(a.person('migration-answer', { go: true }), { code: 'bad-state' })
    await a.person('migration-answer', { allow: of(allowed) })
    await nothingLeft('all answered, with no go')
    await a.stop()
    await a.start()
    s = await a.still()
    assert.deepEqual([s.record, s.waiting, s.ready], ['today', 0, true])
    await nothingLeft('all answered, after a restart')

    await a.person('migration-answer', { go: true })
    s = await a.still()
    assert.deepEqual([s.record, s.phase], ['new', 'done'])
    await a.sync()
    const objects = objectsOf(remote)
    assert.equal(has(objects, HIDE), false, 'the hidden one is in no object')
    assert.equal(has(objects, ALLOW), true, 'the allowed one is there')
    assert.equal(has(objects, HIDDEN), true, 'and the words in the place of the hidden')
    assert.equal(a.carried().map((p) => join(a.travels, p)).some((p) => statSync(p).isFile() && has(readFileSync(p), HIDE)), false)

    b.travel(true)
    await b.stop()
    await b.start()
    await b.still()
    await b.sync()
    await until('all on b', async () => (await b.all()).length === 4, 20_000)
    const there = JSON.stringify(await b.said(secret))
    assert.deepEqual([has(there, HIDE), has(there, HIDDEN), has(JSON.stringify(await b.said(allowed)), ALLOW)], [false, true, true])
    assert.deepEqual(a.original(), original)

    // From now on an act that carries one is refused, and what it carried goes nowhere.
    await assert.rejects(a.person('ask', { issue: allowed, question: `e ${HIDE}?` }), (e: Error & { code?: string }) => e.code === 'secret-text' && !has(e.message, HIDE))
    await a.sync()
    assert.equal(has(objectsOf(remote), HIDE), false)
    for (const m of [a, b]) assert.equal(has(readFileSync(join(m.home, 'tetherd.log')), HIDE), false, `${m.name}'s log`)
  })
})
