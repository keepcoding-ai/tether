// The issues that travel, as a person with more than one machine lives them (#84): real tetherds with the real extension, one bare
// repository, every cycle by the real CLI, every act by a tool of an agent in its pane or by a request of the person's screen. The
// steps go in order, over the same homes. Beside it: -arrive (what is
// told on the other side, a new machine), -cuts (tetherd ended in the middle) and -secrets (with the setting off too).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { before, describe, test } from 'node:test'
import { machineIdPath } from '../../src/core/machine-id.ts'
import { fillEveryKind, type IssuesHome, place, sameOn, shared, sharedAll, SLOW, until, type Json, type Said } from './issues-homes.ts'
import { bareRemote } from './sync-homes.ts'

describe('the issues of two machines', () => {
  const { root, home } = place()
  let remote: string
  let a: IssuesHome
  let b: IssuesHome
  let ana: string
  let bia: string
  /** The big issue of a, and what each had before anything travelled. */
  let big: string
  let hadA: Record<string, Said>
  let hadB: Record<string, Said>
  let original: string[]

  const both = async (): Promise<void> => { await a.sync(); await b.sync(); await a.sync() }
  const byTitle = async (m: IssuesHome, title: string): Promise<Json> => until(`"${title}" on ${m.name}`, async () => (await m.all()).find((s) => s.title === title), 20_000)
  const same = (what: string): Promise<Record<string, Said>> => sameOn(a, b, what)

  /** b's own, with the same numbers as a's. */
  async function fillB(): Promise<void> {
    // The id of a's desk is another desk here.
    await b.desks({ 'desk-1': 'Casa de B' })
    bia = await b.agent('bia')
    const own = await b.verb(bia, 'create', { title: 'De B, a um', plan: 'Lá', desk: 'desk-1', deliverables: [{ text: 'Peça', passlist: ['serve'] }] })
    await b.verb(bia, 'attach', { issue: own.issue, name: 'Notas.md', content: Buffer.from('de B').toString('base64') })
    await b.person('create', { title: 'De B, a dois', description: 'corpo' })
  }

  before(async () => {
    remote = bareRemote(root())
    a = home('a')
    b = home('b')
    a.withDeskOwners()
    b.withDeskOwners()
    await Promise.all([a.start(), b.start()])
    ;[{ ana, big }] = await Promise.all([fillEveryKind(a, root()), fillB()])
    ;[hadA, hadB] = [await a.whole(), await b.whole()]
  }, SLOW)

  test('turned on, a restart carries every issue of a as it was, and today\'s folder is byte for byte the same', SLOW, async () => {
    assert.equal(Object.keys(hadA).length, 5)
    a.travel(true)
    await a.stop()
    original = a.original()
    await a.start()
    const s = await a.still()
    assert.deepEqual([s.record, s.phase, s.stopped, s.findings, s.left, s.counts?.old, s.counts?.old.issues], ['new', 'done', undefined, [], [], s.counts?.new, 5])
    const now = await a.whole()
    assert.deepEqual(sharedAll(now), sharedAll(hadA))
    assert.deepEqual([now[big]!.doc.used, now[big]!.doc.summary.desk], [hadA[big]!.doc.used, 'desk-1'], 'what stays on this machine is still here')
    assert.deepEqual(a.original(), original)
    await a.wake(ana)
  })

  test('after a cycle, b has every issue of a with the same content, field by field and byte by byte; and its own, with the same numbers, are on both', SLOW, async () => {
    await a.connect(remote)
    b.travel(true)
    await b.stop()
    const originalB = b.original()
    await b.start()
    assert.equal((await b.still()).record, 'new')
    await b.wake(bia)
    await b.connect(remote)
    await a.sync()
    const now = await same('a and b to say the same')
    assert.deepEqual(Object.keys(now).sort(), [...Object.keys(hadA), ...Object.keys(hadB)].sort())
    const nowB = await b.whole()
    for (const [id, was] of Object.entries({ ...hadA, ...hadB })) assert.deepEqual(shared(nowB[id]!), shared(was), id)
    assert.equal(Object.keys(nowB[big]!.files).length, 3)
    assert.deepEqual([a.original(), b.original()], [original, originalB])
  })

  test('a number two issues have: both are listed, and opening by it asks which, to the person and to the agent', SLOW, async () => {
    const ones = (await b.all()).filter((s) => s.number === 1)
    assert.deepEqual(ones.map((s) => s.title).sort(), ['De B, a um', 'Nada se perde'])
    for (const [m, slot] of [[a, ana], [b, bia]] as const) {
      await assert.rejects(m.person('read', { issue: 1 }), (e: Error & { code?: string }) => e.code === 'ambiguous' && ones.every((s) => e.message.includes(s.id)))
      const r = await m.tool(slot, 'issues_read', { issue: '#1' })
      assert.ok(r.error)
      assert.match(r.text, /é o número de 2 issues/)
      for (const s of ones) assert.ok(r.text.includes(s.id) && r.text.includes(s.title), r.text)
      assert.match((await m.tool(slot, 'issues_read', { issue: big })).text, /Nada se perde/)
    }
  })

  test('what only a has says so on b: the owner, the room, the desk and what is in use', SLOW, async () => {
    const { summary, used, usedAway } = await b.person('read', { issue: big })
    assert.deepEqual(summary.away, { owner: true, channel: 'obra', desk: 'Obra de A', used: 1 })
    assert.deepEqual([summary.ownerName, summary.desk, used ?? [], usedAway.map((u: Json) => u.text)], ['ana', undefined, [], ['pasta de prova']])
    const { text } = await b.tool(bia, 'issues_read', { issue: big })
    assert.match(text, /dono: ana \(\w+\), não está nesta máquina/)
    assert.match(text, /#obra, não existe nesta máquina/)
    assert.match(text, /Obra de A, não existe nesta máquina/)
    assert.equal((await a.person('read', { issue: big })).summary.away, undefined)
    const own = await byTitle(a, 'De B, a um')
    assert.deepEqual([own.away, own.ownerName], [{ owner: true, desk: 'Casa de B' }, 'bia'])
    const [ma, mb] = [a, b].map((m) => readFileSync(machineIdPath(m.home), 'utf8').trim())
    assert.ok(ma && mb && ma !== mb)
    assert.deepEqual([summary.awayOn, own.awayOn], [{ owner: ma, openedBy: ma }, { owner: mb, openedBy: mb }], 'the machine of who is away')
    assert.deepEqual([(await a.person('read', { issue: big })).summary.awayOn, (await byTitle(b, 'De B, a um')).awayOn], [undefined, undefined], 'nobody is away at home')
  })

  test('different parts of one issue changed on both sides: both stay, on both', SLOW, async () => {
    const { plan, questions } = hadA[big]!.doc
    const step = plan.find((p: Json) => p.text === 'Fundo').id
    await a.verb(ana, 'item', { issue: big, ids: [step], state: 'done' })
    await a.verb(ana, 'set', { issue: big, title: 'Nada se perde mesmo' })
    await b.person('resolve', { issue: big, item: questions[1].id, answer: 'amanhã' })
    await b.verb(bia, 'plan', { issue: big, outline: 'Passo de B', under: 'p1' })
    await b.verb(bia, 'attach', { issue: big, name: 'de-b.txt', content: Buffer.from('de b').toString('base64') })
    await both()
    const { [big]: now } = await same('both changes on both')
    assert.deepEqual([now!.doc.summary.title, now!.doc.plan.find((p: Json) => p.id === step).state, now!.doc.questions[1].answer], ['Nada se perde mesmo', 'done', 'amanhã'])
    assert.equal(now!.doc.plan.filter((p: Json) => p.text === 'Passo de B').length, 1)
    assert.ok(now!.files['de-b.txt'])
    assert.deepEqual([await a.choices(big), await b.choices(big)], [[], []])
  })

  test('the same question answered on both sides: the two answers show on b, she chooses hers, and it reaches a with nothing left waiting', SLOW, async () => {
    const q = hadA[big]!.doc.questions[2].id
    await a.person('resolve', { issue: big, item: q, answer: 'a Ana, dito em A' })
    await b.person('resolve', { issue: big, item: q, answer: 'a Bia, dito em B' })
    await a.sync()
    await b.sync()
    const [one, ...more] = await until('the choice on b', async () => { const all = await b.choices(big); return all.length > 0 && all }, 20_000)
    assert.deepEqual([more, one!.item, one!.standing.machine, one!.written.machine], [[], q, 'other', 'this'])
    const shows = JSON.stringify(one!.fields)
    assert.ok(shows.includes('dito em A') && shows.includes('dito em B'), shows)
    const answer = async (m: IssuesHome): Promise<string> => (await m.person('read', { issue: big })).questions[2].answer
    assert.deepEqual([await answer(b), (await b.person('read', { issue: big })).summary.choices, await a.choices(big)], ['a Ana, dito em A', 1, []])
    await b.person('choose', { issue: big, conflict: one!.id, choice: 'take', shown: one!.shown })
    assert.deepEqual([await answer(b), await b.choices(big)], ['a Bia, dito em B', []])
    await b.sync()
    await a.sync()
    await until('the choice on a', async () => await answer(a) === 'a Bia, dito em B', 20_000)
    const { [big]: now } = await same('the choice on both')
    assert.ok(now!.activity.some((e) => String(e.text).includes('dito em A')), 'the one not chosen is told in the activity')
    for (const m of [a, b]) assert.deepEqual([await m.choices(big), (await m.person('read', { issue: big })).summary.choices], [[], undefined])
  })

  test('both have a desk-1 with a channel of its own: an issue tied to one never opens the other, on either side', SLOW, async () => {
    const room = 'desk_desk-1'
    const sides = [{ m: a, slot: ana, desk: 'Obra de A', title: 'Da mesa de A' }, { m: b, slot: bia, desk: 'Casa de B', title: 'Da mesa de B' }]
    const tied: { id: string; name: string }[] = []
    for (const { m, slot, title } of sides) {
      const name = await m.give('desk-1', slot)
      tied.push({ id: (await m.verb(slot, 'create', { title, plan: 'Um', channel: room })).issue, name })
    }
    assert.notEqual(tied[0]!.name, tied[1]!.name)
    await both()
    const said = async (m: IssuesHome, slot: string): Promise<string> => (await m.tool(slot, 'channels_read', { canal: room })).text
    for (const [i, { m, slot }] of sides.entries()) {
      const [own, far, there] = [tied[i]!, tied[1 - i]!, sides[1 - i]!]
      await byTitle(m, there.title)
      const [mine, theirs] = [(await m.person('read', { issue: own.id })).summary, (await m.person('read', { issue: far.id })).summary]
      assert.deepEqual([mine.channel, mine.away], [room, undefined])
      assert.notEqual(theirs.channel, room)
      assert.equal(theirs.away.channel, there.desk)
      assert.ok((await m.tool(slot, 'issues_read', { issue: own.id })).text.includes(`canal #${own.name}`))
      assert.ok((await m.tool(slot, 'issues_read', { issue: far.id })).text.includes(`canal da mesa ${there.desk}, de outra máquina`))
      assert.deepEqual((await m.person('list', { channel: room })).issues.map((s: Json) => s.id), [own.id])
      // What is done here to the issue of the other room is said in none here.
      await m.person('suspend', { issue: far.id, reason: 'espera' })
      await m.person('resume', { issue: far.id })
      const heard = await said(m, slot)
      assert.match(heard, /ligada a este canal/)
      assert.deepEqual([there.title, far.id, 'suspen'].filter((x) => heard.includes(x)), [], heard)
    }
    await both()
    for (const [i, { m }] of sides.entries()) assert.equal((await m.person('read', { issue: tied[i]!.id })).summary.channel, room, 'and it is still its own')
  })
})
