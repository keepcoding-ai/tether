// What the record of the issues that travels keeps and how (extensions/issues/daemon/synced/): what each act writes, an issue with no
// number, parts that are broken or of a newer tether, the attachments, the activity and what this machine keeps to itself.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { closeIssue, setChannel, setIssue } from '../../extensions/issues/rules.ts'
import { ANA, askIn, code, create, GUGA, openOn, type OpenOptions } from './issues-store-kits.ts'
import { machine, type Machine } from './synced-machine.ts'
import { memoryMachine, type MemoryMachine } from './synced-memory.ts'

const LINES = 'atividade/machine-a.jsonl'
/** Over the real disk, or in memory where the test looks at no file. */
function bench<M extends Machine | MemoryMachine>(m: M) {
  const numbers = { last: 0 }
  return { m, numbers, open: (o: OpenOptions & Partial<Parameters<typeof openOn>[2]> = {}) => openOn(m, numbers, o), at: (id: string, inside: string) => join(m.home, 'sync', 'extensions', 'issues', 'registros', id, inside) }
}
const change = async (path: string, by: (x: Record<string, unknown>) => Record<string, unknown>) => writeFile(path, JSON.stringify(by(JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>)))

describe('what an act writes', () => {
  test('only the parts it changes, and one line of activity', async () => {
    const { s, writes } = bench(memoryMachine('machine-a')).open()
    const { issue: { id } } = await create(s, 'custo', { plan: Array.from({ length: 40 }, (_, i) => `passo ${i}`).join('\n') })
    const cost = async (run: () => Promise<unknown>): Promise<string[]> => { writes.length = 0; await run(); return [...writes] }
    const item = (args: Parameters<typeof applyItem>[1]) => () => s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, args, stamp))
    assert.deepEqual(await cost(item({ ids: ['p30'], move: { before: 'p2' } })), ['partes/p30.json', LINES], 'a move is the step moved, and no other')
    assert.deepEqual(await cost(item({ ids: ['p7'], text: 'outro' })), ['partes/p7.json', LINES])
    assert.deepEqual(await cost(item({ ids: ['p7'], state: 'doing' })), ['partes/p7.json', 'partes/estado.json', LINES], 'the first one dates the start')
    assert.deepEqual(await cost(item({ ids: ['p7'], state: 'done' })), ['partes/p7.json', LINES])
    assert.deepEqual(await cost(() => askIn(s, id, 'qual?')), ['partes/q41.json', LINES])
    assert.deepEqual(await cost(() => s.actOnIssue(id, ANA, ({ issue }, stamp) => setIssue(issue, { title: 'Outro' }, stamp))), ['registro.json', LINES])
    assert.deepEqual(await cost(() => s.actOnIssue(id, GUGA, ({ issue }, stamp) => closeIssue(issue, undefined, stamp))), ['partes/estado.json', LINES])
    assert.deepEqual(await cost(() => s.setBlock(id, ANA, 'p9', 'corpo')), ['blocos/p9.json', 'partes/p9.json', LINES])
    const files = await cost(() => s.attach(id, ANA, { name: 'r.pdf', bytes: Buffer.from('abc') }))
    assert.deepEqual([files.length, files[0]!.startsWith('anexos/'), files[1]!.startsWith('partes/f-'), files[2]], [3, true, true, LINES])
    assert.deepEqual(await cost(() => s.markAttachment(id, ANA, 'r.pdf', 'ok')), [files[1], LINES])
  })
})

describe('an issue with no number', () => {
  test('works everywhere, takes one when there is one for the next, and two of them are not the same', async () => {
    const b = bench(memoryMachine('machine-a'))
    const a = b.open({ numbers: { next: () => undefined } })
    const { issue, summary } = await create(a.s, 'sem número', { plan: 'um' })
    const { issue: { id: other } } = await create(a.s, 'outra sem')
    assert.deepEqual([issue.number, summary.number, a.s.numberOf(issue.id), a.s.idOfNumber(0), a.s.numberOf('i_zzzzzzz')], [0, 0, 0, undefined, undefined])
    await askIn(a.s, issue.id, 'segue?')
    await a.s.actOnItems(issue.id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p1'], state: 'blocked', hold: { reason: 'depende', plan: 'sigo', wait: { issue: other }, review: '1d' } }, stamp))
    await a.s.setBlock(issue.id, ANA, 'p1', 'corpo')
    await a.s.attach(issue.id, ANA, { name: 'r.txt', bytes: Buffer.from('x') })
    assert.deepEqual([(await a.s.list({ text: 'número' })).total, (await a.s.list({ text: '#0' })).total, (await a.s.list({ text: '0' })).total], [1, 0, 0])
    const known = await a.s.get(issue.id)
    const again = b.open({ hour: 9, seed: 50 })
    assert.deepEqual(await again.s.get(issue.id), known)
    assert.deepEqual(again.s.problems(), [])
    assert.deepEqual([(await create(again.s, 'com número')).issue.number, again.s.broken()], [1, []])
  })

  test('a birth that is refused takes no number', async () => {
    const b = bench(memoryMachine('machine-a'))
    const { s } = b.open()
    await assert.rejects(create(s, 'x', { plan: '   fora' }), code('bad-line'))
    assert.equal(b.numbers.last, 0)
  })
})

describe('parts that cannot be taken whole', () => {
  test('a broken one is told by its name, hides nothing else, is never written over, and does no harm to an act on the others', async () => {
    const b = bench(machine('machine-a'))
    const { s, logs } = b.open()
    const { issue: { id } } = await create(s, 'partida', { plan: 'um\ndois\ntrês' })
    const path = b.at(id, 'partes/p2.json')
    await writeFile(path, '{ quebrado')
    await s.arrived([`registros/${id}/partes/p2.json`])
    assert.deepEqual(s.problems().map((p) => [p.id, p.path]), [[id, 'partes/p2.json']])
    assert.ok(logs.some((l) => l.includes('p2')))
    assert.deepEqual((await s.get(id)).doc.plan.map((p) => p.id).filter((p) => p !== 'p2'), ['p1', 'p3'])
    await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p3'], text: 'três, mudado' }, stamp))
    await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p2'], text: 'por cima' }, stamp)).catch(() => undefined)
    const born = await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { add: { section: 'plan', text: 'quatro' } }, stamp))
    assert.equal(born.changed[0]!.id, 'p4', 'its id is not given to another')
    assert.equal(await readFile(path, 'utf8'), '{ quebrado')
    assert.deepEqual([(await s.list()).total, s.broken()], [1, []])
  })

  test('one of a newer tether shows as a problem and stays as it came; mended, it is back', async () => {
    const b = bench(machine('machine-a'))
    const { s } = b.open()
    const { issue: { id } } = await create(s, 'nova', { plan: 'um\ndois' })
    const path = b.at(id, 'partes/p2.json')
    const text = await readFile(path, 'utf8')
    await change(path, (x) => ({ ...x, v: 99 }))
    const newer = await readFile(path, 'utf8')
    await s.arrived()
    assert.deepEqual(s.problems().map((p) => p.path), ['partes/p2.json'])
    await s.actOnItems(id, ANA, (doc, stamp) => applyItem(doc, { ids: ['p2'], text: 'por cima' }, stamp)).catch(() => undefined)
    assert.equal(await readFile(path, 'utf8'), newer)
    await writeFile(path, text)
    await s.arrived()
    assert.deepEqual([s.problems(), (await s.get(id)).doc.plan.map((p) => p.text)], [[], ['um', 'dois']])
  })

  test('a folder with no record is not shown, and its id is not given to a new issue', async () => {
    const b = bench(machine('machine-a'))
    await mkdir(b.at('i_0000000', 'partes'), { recursive: true })
    await writeFile(b.at('i_0000000', 'partes/p1.json'), '{}')
    const { s } = b.open()
    assert.equal((await s.list()).total, 0)
    assert.notEqual((await create(s)).issue.id, 'i_0000000')
  })
})

describe('the attachments', () => {
  test('two of one name are told apart; the copy to open has the name given; one written on is kept aside, and none is lost', async () => {
    const b = bench(machine('machine-a'))
    const { s } = b.open()
    const { issue: { id } } = await create(s)
    const put = (text: string) => s.attach(id, ANA, { name: 'Relatório final.pdf', bytes: Buffer.from(text) })
    assert.deepEqual([(await put('um')).name, (await put('dois')).name], ['Relatório final.pdf', 'Relatório final (2).pdf'])
    const path = await s.attachmentPath(id, 'Relatório final.pdf')
    assert.ok(path.startsWith(join(b.m.home, 'issues-local')) && path.endsWith('Relatório final.pdf'))
    assert.equal(await readFile(path, 'utf8'), 'um')
    await writeFile(path, 'um, anotado')
    const fresh = await s.attachmentPath(id, 'Relatório final.pdf')
    assert.equal(await readFile(fresh, 'utf8'), 'um')
    assert.equal(await readFile(join(await s.attachmentPath(id), '.removed', 'Relatório final.pdf'), 'utf8'), 'um, anotado')
    assert.deepEqual((await readdir(await s.attachmentPath(id))).filter((f) => !f.startsWith('.')).sort(), ['Relatório final (2).pdf', 'Relatório final.pdf'])
    await s.detach(id, ANA, 'Relatório final.pdf')
    assert.equal((await b.m.synced.list(`registros/${id}/anexos`)).length, 2, 'the bytes stay in the folder')
    await assert.rejects(s.attachmentPath(id, 'Relatório final.pdf'), code('no-attachment'))
    assert.equal((await put('três')).name, 'Relatório final.pdf')
    assert.equal(await readFile(await s.attachmentPath(id, 'Relatório final.pdf'), 'utf8'), 'três')
  })

  test('one too big to travel stays whole here, and the other machine is told where it is', async () => {
    const b = bench(machine('machine-a'))
    const synced = b.m.restart()
    const small = { ...synced, write: async (path: string, data: string | Uint8Array, o: never) => { if (path.includes('/anexos/')) throw Object.assign(new Error('grande'), { code: 'too-big' }); return synced.write(path, data, o) } }
    const { s } = b.open({ synced: small as typeof synced })
    const { issue: { id } } = await create(s)
    await s.attach(id, ANA, { name: 'filme.mp4', bytes: Buffer.from('enorme') })
    assert.equal(await readFile(await s.attachmentPath(id, 'filme.mp4'), 'utf8'), 'enorme')
    const mb = machine('machine-b')
    await mb.arrive(b.m)
    const there = openOn(mb, { last: 100 }, { hour: 11, seed: 300 })
    assert.deepEqual((await there.s.attachments(id)).map((a) => [a.name, a.size]), [['filme.mp4', 6]])
    await assert.rejects(there.s.attachmentPath(id, 'filme.mp4'), code('no-attachment', /grande demais para viajar/))
  })

  test('bytes that did not arrive yet are said to be missing, not that there is no attachment', async () => {
    const b = bench(machine('machine-a'))
    const { s } = b.open()
    const { issue: { id } } = await create(s)
    await s.attach(id, ANA, { name: 'r.pdf', bytes: Buffer.from('abc') })
    const mb = machine('machine-b')
    await mb.arrive(b.m, (await b.m.synced.list()).map((f) => f.path).filter((p) => !p.includes('/anexos/')))
    await assert.rejects(openOn(mb, { last: 9 }).s.attachmentPath(id, 'r.pdf'), code('no-attachment', /ainda não chegou/))
  })
})

describe('the activity', () => {
  test('one file for each machine, read as one, the newest first, page by page; a line that cannot be read is skipped', async () => {
    const b = bench(machine('machine-a'))
    const { s } = b.open()
    const { issue: { id } } = await create(s, 'linhas')
    const mb = machine('machine-b')
    await mb.arrive(b.m)
    const there = openOn(mb, { last: 9 }, { hour: 8, seed: 300 })
    await askIn(there.s, id, 'de lá?')
    await askIn(s, id, 'de cá?')
    await askIn(s, id, 'de cá, depois?')
    await b.m.arrive(mb, [`registros/${id}/atividade/machine-b.jsonl`])
    const file = b.at(id, LINES)
    await writeFile(file, `${await readFile(file, 'utf8')}{ pela metade\n`)
    const all = await s.activity(id)
    assert.equal(all.length, 4)
    assert.deepEqual(all.map((e) => e.at), all.map((e) => e.at).sort().reverse())
    const first = await s.activity(id, { limit: 2 })
    assert.deepEqual([...first, ...await s.activity(id, { limit: 2, before: first.at(-1)!.n })], all)
  })
})

describe('what this machine keeps to itself', () => {
  test('lost or broken, the issues are whole all the same, and rev does not go back', async () => {
    const b = bench(machine('machine-a'))
    const a = b.open()
    const { issue: { id } } = await create(a.s, 'local', { plan: 'um' })
    await askIn(a.s, id, 'e?')
    const { doc } = await a.s.get(id)
    const file = join(b.m.home, 'issues-local', 'issues', `${id}.json`)
    await writeFile(file, 'lixo')
    const c = b.open({ hour: 9, seed: 50 })
    const now = await c.s.get(id)
    assert.deepEqual([now.doc.plan, now.doc.questions], [doc.plan, doc.questions])
    assert.ok(now.doc.rev > doc.rev)
    assert.equal(c.logs.length, 1)
    assert.ok((await readdir(join(b.m.home, 'issues-local', 'issues'))).some((f) => f.includes('ilegivel')), 'what could not be read is kept')
    await askIn(c.s, id, 'segue?')
  })

  test('the name of the channel goes with the issue; without one, only its id', async () => {
    const b = bench(machine('machine-a'))
    const { s } = b.open({ names: { channel: (c) => (c === 'c_1' ? '#loja' : undefined) } })
    const { issue: { id } } = await create(s)
    await s.actOnIssue(id, ANA, ({ issue }, stamp) => setChannel(issue, 'c_1', (c) => c, stamp))
    assert.match(await readFile(b.at(id, 'partes/lugar.json'), 'utf8'), /#loja/)
    assert.deepEqual([s.issuesOfChannel('c_1'), (await s.get(id)).issue.channel], [[id], 'c_1'])
  })

  test('a question that holds a step waits for this very issue\'s own', async () => {
    const { s } = bench(memoryMachine('machine-a')).open()
    const { issue: { id } } = await create(s, 'espera', { plan: 'um' })
    const r = await s.actOnItems(id, ANA, (doc, stamp) => askQuestion(doc, { question: 'qual?', holds: 'p1' }, stamp, id))
    assert.equal(r.doc.plan[0]!.hold!.wait.question, r.doc.questions[0]!.id)
  })
})
