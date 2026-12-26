// The issues that exist carried to the folder that travels (#84): all of it, the same, with the original never touched.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { HIDDEN } from '../../extensions/issues/secret-rules.ts'
import { assertSame, fillHome, folderOf, IDS, migrate, newStore, oldStore, printOf, reading } from './issues-migrate-rig.ts'
import { ANA, GUGA } from './issues-store-kits.ts'
import { machine } from './synced-machine.ts'

const CARRIED = [IDS.full, IDS.bare, IDS.marked, IDS.files, IDS.closed, IDS.old, IDS.hiber]
const secret = 'sk' + '-ant-api03-' + 'x'.repeat(40)

test('every kind of thing is carried and reads the same; the original is as it was; a second start does nothing', async () => {
  const m = machine('machine-a')
  await fillHome(m.home)
  const before = await printOf(join(m.home, 'issues'))
  const phases: string[] = []
  const r = await migrate(m, { onProgress: ({ phase, done, total }) => { assert.ok(done <= total); if (phases.at(-1) !== phase) phases.push(phase) } })
  assert.equal(r.stopped, undefined)
  assert.deepEqual([r.use, r.phase, r.findings], ['new', 'done', []])
  assert.deepEqual(r.counts!.new, r.counts!.old)
  assert.equal(r.counts!.old.issues, CARRIED.length)
  assert.equal(r.counts!.old.lines > 3000, true)
  assert.deepEqual(phases.slice(0, 5), ['build', 'compare', 'scan', 'carry', 'records'])
  const said = r.left.map((l) => [l.issue ?? '', l.name ?? '', l.reason].join('|'))
  assert.deepEqual(said.sort(), ['|leia.txt|unknown', `${IDS.broken}||broken`, `${IDS.half}||broken`, `${IDS.files}|blocks/.removed/p1.md|old-block`].sort())
  assert.equal(r.unread, 2)
  assert.equal(await printOf(join(m.home, 'issues')), before)

  const [old, now] = [await reading(m.home), await newStore(m)]
  await assertSame(old, now, CARRIED)
  assert.deepEqual(now.problems(), [])
  const listed = async (s: typeof old) => (await s.list({ closed: true, limit: 200 })).issues.map((i) => i.id).sort()
  assert.deepEqual(await listed(now), await listed(old))
  assert.equal((await now.list({ limit: 1 })).broken, 0)
  // The desk by its name, and what was taken away still there, marked.
  assert.match(await m.synced.readText(`registros/${IDS.files}/partes/lugar.json`), /"deskName": "Obra"/)
  assert.equal(JSON.parse(await m.synced.readText(`registros/${IDS.files}/blocos/p2.json`)).removed.byName, ANA.name)
  for (const [path, text] of await folderOf(m)) if (path.endsWith('.json')) assert.doesNotMatch(Buffer.from(text, 'base64').toString(), /"(?:where|undo|desk)":/, path)
  await now.dispose()

  const there = await folderOf(m)
  assert.deepEqual([(await migrate(m)).late, await folderOf(m)], [undefined, there])
  // The numbers go on from the last, the one of the folder that does not open included.
  assert.deepEqual([...there.keys()].filter((p) => p.startsWith('numeros/')), ['numeros/0001.json', 'numeros/0002.json', 'numeros/0003.json'])
  assert.equal(JSON.parse(await readFile(join(m.home, 'issues-local', 'numeros.json'), 'utf8')).last, 205)
})

test('no synced folder: nothing is done; no old record: the new one is used from the start', async () => {
  const m = machine('machine-a')
  assert.deepEqual([(await migrate(m, { synced: undefined })).use, (await migrate(m, { synced: undefined })).stopped?.code], ['old', 'no-synced'])
  const r = await migrate(m)
  assert.deepEqual([r.use, r.phase, r.counts!.old.issues], ['new', 'done', 0])
})

test('what is too big stays on this machine, opens here, and is named', async () => {
  const m = machine('machine-a')
  await fillHome(m.home)
  const s = await oldStore(m.home, { seed: 500 })
  await s.attach(IDS.files, ANA, { name: 'video.bin', bytes: Buffer.alloc(900_000, 1) })
  await s.dispose()
  const r = await migrate(m, { max: 800_000 })
  assert.equal(r.use, 'new')
  assert.deepEqual(r.left.filter((l) => l.reason === 'too-big'), [{ issue: IDS.files, name: 'video.bin', reason: 'too-big' }])
  assert.ok(![...(await folderOf(m)).keys()].some((p) => p.endsWith('video.bin')))
  await assertSame(await reading(m.home), await newStore(m), [IDS.files])
})

test('a secret stops all of it before anything is carried, told with no word of it; her answers are kept and each is done', async () => {
  const m = machine('machine-a')
  await fillHome(m.home)
  const s = await oldStore(m.home, { seed: 500 })
  await s.actOnIssue(IDS.files, GUGA, (cur, stamp) => ({ issue: { ...cur.issue, updated: stamp.at }, description: `use ${secret} aqui\n`, entries: [{ at: stamp.at, by: 'user', byName: 'Guga', act: 'edit', text: `pôs ${secret}` }] }) as never)
  await s.attach(IDS.files, ANA, { name: 'conf.txt', bytes: Buffer.from(`a\n${secret}\nb`) })
  await s.attach(IDS.files, ANA, { name: 'chave.pem', bytes: Buffer.from('conteúdo') })
  await s.dispose()
  const before = await printOf(join(m.home, 'issues'))
  const logs: string[] = []
  const log = (x: string): void => { logs.push(x) }
  const r = await migrate(m, { log })
  assert.deepEqual([r.use, r.phase, r.stopped?.code], ['old', 'scan', 'findings'])
  assert.deepEqual([...(await folderOf(m)).keys()], [])
  assert.doesNotMatch(JSON.stringify([r, logs]), new RegExp('xxxxxx'))
  const at = (f: (typeof r.findings)[number]) => `${f.where.field.replace(/\d+/, 'N')}|${f.kind}|${f.file ?? ''}`
  assert.deepEqual(r.findings.map(at).sort(), ['arquivo|token|conf.txt', 'atividade[N].text|token|', 'descricao.after|token|', 'name|nome-de-segredo|'])
  const id = (start: string) => r.findings.find((f) => at(f).startsWith(start))!.id
  // Three answered, one to go: still nothing.
  const some = await migrate(m, { log, answers: { allow: [id('atividade')], hide: [id('descricao'), id('name')] } })
  assert.deepEqual([some.use, some.findings.map((f) => f.id)], ['old', [id('arquivo')]])
  const done = await migrate(m, { log, answers: { hide: [id('arquivo')] } })
  assert.deepEqual([done.stopped, done.use], [undefined, 'new'])
  assert.equal(done.left.filter((l) => l.reason === 'hidden').length, 3)
  assert.equal(await printOf(join(m.home, 'issues')), before)
  const now = await newStore(m)
  assert.equal((await now.get(IDS.files)).description, `use ${HIDDEN} aqui\n`)
  assert.equal(await readFile(await now.attachmentPath(IDS.files, 'conf.txt'), 'utf8'), `a\n${HIDDEN}\nb`)
  assert.equal(await readFile(await now.attachmentPath(IDS.files, HIDDEN), 'utf8'), 'conteúdo')
  const texts = [...await folderOf(m)].filter(([, t]) => Buffer.from(t, 'base64').includes(secret)).map(([p]) => p)
  assert.deepEqual(texts, [`registros/${IDS.files}/atividade/machine-a.jsonl`])
  await now.dispose()
  // An older tether writes there later: what she hid is no change, and is not asked again.
  const older = await oldStore(m.home, { seed: 900, hour: 20 })
  await older.actOnItems(IDS.files, ANA, (doc) => ({ doc: { ...doc, questions: doc.questions.map((q) => ({ ...q, text: 'Pode mesmo?' })) }, entries: [], changed: [], removed: [] }) as never)
  await older.dispose()
  const again = await migrate(m)
  assert.deepEqual([again.findings, again.late], [[], { entered: [], changed: [IDS.files], choices: 0 }])
  const last = await newStore(m)
  assert.deepEqual((await last.get(IDS.files)).doc.questions.map((q) => q.text), ['Pode mesmo?'])
  await last.dispose()
  // On another machine the hidden attachment says why it is not there.
  const b = machine('machine-b')
  await b.arrive(m)
  const far = await newStore(b)
  await assert.rejects(far.attachmentPath(IDS.files, HIDDEN), { message: 'este anexo está guardado só na outra máquina, porque parecia ter um segredo' })
  await far.dispose()
})

test('a text that changed after her answer is asked again', async () => {
  const m = machine('machine-a')
  const write = async (text: string): Promise<void> => {
    const path = join(m.home, 'issues', IDS.bare, 'ISSUE.md')
    await writeFile(path, (await readFile(path, 'utf8')).replace(/x$|sem fim de linha.*$/s, `sem fim de linha ${text}x`))
  }
  await fillHome(m.home)
  await write(secret)
  const [f] = (await migrate(m)).findings
  await write(`${secret}1`)
  const r = await migrate(m, { answers: { allow: [f!.id] } })
  assert.deepEqual([r.use, r.findings.length], ['old', 1])
  assert.notEqual(r.findings[0]!.id, f!.id)
})
