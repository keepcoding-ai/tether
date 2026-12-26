// What another machine did, told here, and a machine that comes last (#84). Homes, agents and person as in issues.two-homes.test.ts,
// with nothing of its own on b. The steps go in order, over the same homes.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'
import { fillEveryKind, type IssuesHome, place, sameOn, sharedAll, SLOW, until, type Json } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'

describe('what arrives from another machine', () => {
  const { root, home } = place()
  let remote: string
  let a: IssuesHome
  let b: IssuesHome
  let ana: string
  let bia: string
  let big: string

  const both = async (): Promise<void> => { await a.sync(); await b.sync(); await a.sync() }
  const byTitle = async (m: IssuesHome, title: string): Promise<Json> => until(`"${title}" on ${m.name}`, async () => (await m.all()).find((s) => s.title === title), 20_000)

  before(async () => {
    remote = bareRemote(root())
    a = home('a')
    b = home('b', true)
    await Promise.all([a.start(), b.start()])
    ;[{ ana, big }, bia] = await Promise.all([fillEveryKind(a, root()), b.agent('bia')])
    a.travel(true)
    await a.stop()
    await a.start()
    assert.equal((await a.still()).record, 'new')
    await a.wake(ana)
    await a.connect(remote)
    await b.connect(remote)
    await sameOn(a, b, 'b to have what a has')
  }, SLOW)

  test('an issue opened on b arrives on a; approving on b tells its owner on a, once, through another cycle and a restart', SLOW, async () => {
    const made = await b.verb(bia, 'create', { title: 'Nova, de B', plan: 'Um\n  Dois', deliverables: [{ text: 'Peça', passlist: ['serve'] }] })
    const d2 = (await a.person('read', { issue: big })).deliverables[1].id
    const told = (): string[] => a.notices(ana).filter((n) => n.includes(d2) && n.includes('aprovou "Relatório"'))
    assert.deepEqual(told(), [])
    await b.person('approve', { issue: big, items: [d2] })
    await b.sync()
    await a.sync()
    const here = await byTitle(a, 'Nova, de B')
    assert.deepEqual([here.id, here.number, here.ownerName], [made.issue, made.number, 'bia'])
    await until('ana to be told', () => told().length > 0)
    await a.stop()
    await a.start()
    await a.still()
    await a.wake(ana)
    await both()
    await sameOn(a, b, 'all of it on both')
    assert.equal(told().length, 1, told().join('\n---\n'))
    assert.equal((await a.person('read', { issue: big })).deliverables[1].state, 'approved')
  })

  test('a new machine, with nothing, connects and gets everything', SLOW, async () => {
    const c = home('c')
    c.settings({})
    await c.connect(remote)
    assert.deepEqual([c.setting()['extensions.issues.travel'], c.setting()['extensions.enabled']], [true, ['issues']], 'the setting came too')
    await c.start()
    assert.equal((await c.still()).record, 'new')
    const [now, there] = [await a.whole(), await c.whole()]
    assert.equal(Object.keys(there).length, 6)
    assert.deepEqual(sharedAll(there), sharedAll(now))
    assert.deepEqual([(await c.sync()).conflicts, (await c.person('workflow', { op: 'list' })).data], [[], (await a.person('workflow', { op: 'list' })).data])
  })
})
