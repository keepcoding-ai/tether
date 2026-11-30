// The efforts' record (extensions/efforts/daemon/store.ts) over the real `api.io` (fsIo) in a temporary home.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openEffortsStore, type ChangeEvent, type EffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { EffortError, type Author } from '../../extensions/efforts/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const GUGA: Author = { id: 'user', name: 'Guga' }
const ANA: Author = { id: 'a1b2c3d4', name: 'claude · ana' }

async function newHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'tether-efforts-store-'))
  homes.push(home)
  return home
}
function open(home: string): EffortsStore {
  let tick = 0
  let n = 0
  return openEffortsStore({
    io: fsIo, home,
    now: () => new Date(Date.UTC(2026, 10, 29, 12, 0, tick++)),
    random: () => (n++).toString(36).padEnd(8, 'q'),
  })
}
const create = (s: EffortsStore, title = 'Efeito', extra: object = {}) => s.create({ title, owner: ANA.id, ownerName: ANA.name, ...extra }, GUGA)
const code = (c: string) => (e: unknown): boolean => e instanceof EffortError && e.code === c

describe('create, read and list', () => {
  test('a new effort is queued, has an e_ id, a folder and one `created` entry', async () => {
    const home = await newHome()
    const s = open(home)
    const e = await create(s, '  Montar\n a bancada ', { labels: ['l_1', 'l_1'], next: 'ler o desenho', request: 'faz isso\nagora', requestFrom: 'c_xyi75ch#310', body: '# nota\n' })
    assert.match(e.id, /^e_[a-z0-9]{7}$/)
    assert.equal(e.title, 'Montar a bancada')
    assert.equal(e.status, 'queued')
    assert.deepEqual(e.labels, ['l_1'])
    const got = await s.get(e.id)
    assert.deepEqual(got, { effort: e, body: '# nota\n', decisions: [], checklist: { agent: [], user: [] }, checklistCount: { agent: { done: 0, total: 0 }, user: { done: 0, total: 0 } } })
    const act = await s.activity(e.id)
    assert.equal(act.length, 1)
    assert.deepEqual([act[0]!.kind, act[0]!.field, act[0]!.by, act[0]!.byName], ['change', 'created', 'user', 'Guga'])
    const disk = JSON.parse(await fsIo.readText(join(home, 'efforts', 'index.json')))
    assert.equal(disk.version, 1)
    assert.equal(disk.efforts[0].id, e.id)
    assert.ok(!JSON.stringify(disk).includes(home.replace(/\\/g, '\\\\')), 'no absolute path in the index')
    await assert.rejects(s.create({ title: ' \n ', owner: '', ownerName: '' }, GUGA), code('bad-title'))
  })

  test('list: newest update first, filters, any-of labels, limit and cursor', async () => {
    const s = open(await newHome())
    const a = await create(s, 'A', { labels: ['l_x'], desk: 'desk_1' })
    const b = await create(s, 'B', { labels: ['l_y'] })
    const c = await create(s, 'C', { labels: ['l_x', 'l_y'], desk: 'desk_1' })
    await s.update(a.id, { status: 'doing' }, ANA)
    assert.deepEqual((await s.list()).efforts.map((x) => x.title), ['A', 'C', 'B'])
    assert.deepEqual((await s.list({ status: 'doing' })).efforts.map((x) => x.title), ['A'])
    assert.deepEqual((await s.list({ desk: 'desk_1' })).efforts.map((x) => x.title), ['A', 'C'])
    assert.deepEqual((await s.list({ owner: 'nobody' })).efforts, [])
    assert.deepEqual((await s.list({ labels: ['l_y', 'l_zzz'] })).efforts.map((x) => x.title), ['C', 'B'])
    const p1 = await s.list({ limit: 2 })
    assert.deepEqual(p1.efforts.map((x) => x.title), ['A', 'C'])
    assert.ok(p1.next)
    const p2 = await s.list({ limit: 2, cursor: p1.next })
    assert.deepEqual(p2.efforts.map((x) => x.title), ['B'])
    assert.equal(p2.next, undefined)
    assert.equal((await s.list({ limit: 99999 })).efforts.length, 3)
    assert.ok(c.id && b.id)
  })

  test('get of an unknown or unsafe id is undefined', async () => {
    const s = open(await newHome())
    assert.equal(await s.get('e_nope123'), undefined)
    assert.equal(await s.get('../x'), undefined)
  })
})

describe('update', () => {
  test('writes one `change` per changed field with from and to; nothing for an unchanged one', async () => {
    const s = open(await newHome())
    const e = await create(s, 'Antes')
    const r = await s.update(e.id, { title: 'Depois', status: 'doing', now: 'lendo', labels: ['l_a', 'l_b'], link: 'https://x.test/1', title2: undefined } as never, ANA).catch((x: unknown) => x)
    assert.ok(r instanceof EffortError && r.code === 'bad-patch')
    const ok = await s.update(e.id, { title: 'Depois', status: 'doing', now: 'lendo', labels: ['l_a', 'l_b'], link: 'https://x.test/1' }, ANA)
    assert.deepEqual(ok.changes.map((c) => [c.field, c.from, c.to]), [
      ['title', 'Antes', 'Depois'], ['status', 'queued', 'doing'], ['now', undefined, 'lendo'], ['link', undefined, 'https://x.test/1'], ['labels', undefined, 'l_a,l_b'],
    ])
    assert.equal(ok.effort.updatedBy, ANA.id)
    const noop = await s.update(e.id, { title: 'Depois', status: 'doing' }, ANA)
    assert.deepEqual(noop.changes, [])
    assert.equal(noop.effort.updated, ok.effort.updated)
    const cleared = await s.update(e.id, { now: null, labels: null, link: null }, GUGA)
    assert.equal(cleared.effort.now, undefined)
    assert.deepEqual(cleared.effort.labels, [])
    const log = await s.activity(e.id)
    assert.equal(log.length, 1 + 5 + 3)
    assert.equal(log[0]!.n > log[1]!.n, true, 'newest first')
    assert.deepEqual((await s.activity(e.id, { limit: 2 })).length, 2)
    assert.deepEqual((await s.activity(e.id, { before: log[3]!.n })).map((x) => x.n), log.slice(4).map((x) => x.n))
    const sum = (await s.list()).efforts[0]!
    assert.deepEqual([sum.status, sum.now, sum.labels, sum.updatedBy], ['doing', undefined, [], 'user'])
  })

  test('bad status, empty title, unknown effort carry a code', async () => {
    const s = open(await newHome())
    const e = await create(s)
    await assert.rejects(s.update(e.id, { status: 'finished' }, GUGA), code('bad-status'))
    await assert.rejects(s.update(e.id, { status: null }, GUGA), code('bad-status'))
    await assert.rejects(s.update(e.id, { title: '  ' }, GUGA), code('bad-title'))
    await assert.rejects(s.update('e_nope123', { title: 'x' }, GUGA), code('no-effort'))
    assert.equal((await s.get(e.id))!.effort.status, 'queued')
  })

  test('writeBody replaces the body and records only `body`', async () => {
    const s = open(await newHome())
    const e = await create(s)
    await s.writeBody(e.id, 'um\ndois\n', ANA)
    await s.writeBody(e.id, 'um\ndois\n', ANA)
    assert.equal((await s.get(e.id))!.body, 'um\ndois\n')
    const log = (await s.activity(e.id)).filter((x) => x.field === 'body')
    assert.equal(log.length, 1)
    assert.deepEqual([log[0]!.from, log[0]!.to], [undefined, undefined])
  })

  test('concurrent writes to one effort are serialized: no change is lost', async () => {
    const s = open(await newHome())
    const e = await create(s)
    await Promise.all([
      s.update(e.id, { now: 'um' }, ANA), s.update(e.id, { next: 'dois' }, GUGA), s.writeBody(e.id, 'corpo', ANA),
      s.ask(e.id, { question: 'q?' }, ANA), s.note(e.id, 'oi', GUGA),
    ])
    const g = (await s.get(e.id))!
    assert.deepEqual([g.effort.now, g.effort.next, g.body, g.decisions.length], ['um', 'dois', 'corpo', 1])
    assert.equal((await s.activity(e.id)).length, 1 + 1 + 1 + 1 + 1 + 1)
  })
})

describe('decisions and notes', () => {
  test('ask opens d1, d2; answer by text or by choice; no second answer; status untouched', async () => {
    const s = open(await newHome())
    const e = await create(s)
    const d1 = await s.ask(e.id, { question: ' Qual caminho? ', options: ['A', ' B ', ''] }, ANA)
    const d2 = await s.ask(e.id, { question: 'Posso apagar?' }, ANA)
    assert.deepEqual([d1.id, d2.id, d1.options], ['d1', 'd2', ['A', 'B']])
    assert.equal((await s.list()).efforts[0]!.openDecisions, 2)
    assert.deepEqual((await s.list()).efforts[0]!.question, { id: 'd1', text: 'Qual caminho?', askedByName: ANA.name })
    const a1= await s.answer(e.id, 'd1', { choice: 1 }, GUGA)
    assert.deepEqual([a1.answer, a1.choice, a1.answeredBy, a1.answeredByName], ['B', 1, 'user', 'Guga'])
    assert.ok(a1.answeredAt)
    assert.equal((await s.list()).efforts[0]!.question?.id, 'd2')
    await assert.rejects(s.answer(e.id, 'd1', { answer: 'outra' }, GUGA), code('already-answered'))
    await assert.rejects(s.answer(e.id, 'd9', { answer: 'x' }, GUGA), code('no-decision'))
    await assert.rejects(s.answer(e.id, 'd2', {}, GUGA), code('bad-answer'))
    await assert.rejects(s.answer(e.id, 'd1', { choice: 7 }, GUGA).catch((x: unknown) => { throw x }), (x) => x instanceof EffortError)
    const a2 = await s.answer(e.id, 'd2', { answer: 'pode', choice: undefined }, GUGA)
    assert.equal(a2.answer, 'pode')
    assert.equal((await s.list()).efforts[0]!.openDecisions, 0)
    assert.equal((await s.list()).efforts[0]!.question, undefined)
    const g= (await s.get(e.id))!
    assert.equal(g.effort.status, 'queued')
    assert.equal(g.decisions.length, 2)
    await assert.rejects(s.ask(e.id, { question: ' ' }, ANA), code('bad-question'))
  })

  test('a note is a free-text entry by who wrote it', async () => {
    const s = open(await newHome())
    const e = await create(s)
    const n = await s.note(e.id, ' passei por aqui ', ANA)
    assert.deepEqual([n.kind, n.text, n.by, n.byName], ['note', 'passei por aqui', ANA.id, ANA.name])
    const [first] = await s.activity(e.id)
    assert.deepEqual([first!.kind, first!.text], ['note', 'passei por aqui'])
    await assert.rejects(s.note(e.id, '  ', ANA), code('bad-text'))
  })
})

describe('labels', () => {
  test('create, edit, refuse bad input, and remove from every effort with an entry in each', async () => {
    const s = open(await newHome())
    assert.deepEqual(await s.labels(), [])
    const l = await s.saveLabel({ text: ' Urgente ', icon: '!', fg: '#FFFFFF', bg: '#CC0000', pinned: true }, GUGA)
    assert.match(l.id, /^l_[a-z0-9]{6}$/)
    assert.deepEqual([l.text, l.fg, l.pinned], ['Urgente', '#ffffff', true])
    const m = await s.saveLabel({ text: 'Outra', fg: '#000000', bg: '#ffffff' }, GUGA)
    const edited = await s.saveLabel({ id: l.id, text: 'Urgentíssimo', fg: '#ffffff', bg: '#aa0000' }, GUGA)
    assert.deepEqual([edited.id, edited.text, edited.pinned], [l.id, 'Urgentíssimo', undefined])
    await assert.rejects(s.saveLabel({ text: '', fg: '#000000', bg: '#ffffff' }, GUGA), code('bad-text'))
    await assert.rejects(s.saveLabel({ text: 'x', fg: 'red', bg: '#ffffff' }, GUGA), code('bad-color'))
    await assert.rejects(s.saveLabel({ id: 'l_zzzzzz', text: 'x', fg: '#000000', bg: '#ffffff' }, GUGA), code('no-label'))
    const e1 = await create(s, 'um', { labels: [l.id, m.id] })
    const e2 = await create(s, 'dois', { labels: [l.id] })
    const e3 = await create(s, 'tres', { labels: [m.id] })
    const events: ChangeEvent[] = []
    s.onChange((e) => events.push(e))
    await s.removeLabel(l.id, ANA)
    assert.deepEqual((await s.labels()).map((x) => x.id), [m.id])
    assert.deepEqual((await s.get(e1.id))!.effort.labels, [m.id])
    assert.deepEqual((await s.get(e2.id))!.effort.labels, [])
    assert.deepEqual((await s.get(e3.id))!.effort.labels, [m.id])
    const last = (await s.activity(e2.id))[0]!
    assert.deepEqual([last.field, last.from, last.to, last.by], ['labels', l.id, undefined, ANA.id])
    assert.equal((await s.activity(e3.id)).length, 1)
    assert.ok(events.some((e) => e.kind === 'labels'))
    assert.equal(events.filter((e) => e.kind === 'effort').length, 2)
    await assert.rejects(s.removeLabel(l.id, ANA), code('no-label'))
  })

  test('labels persist across a reopen', async () => {
    const home = await newHome()
    const l = await open(home).saveLabel({ text: 'Fica', fg: '#000000', bg: '#ffffff' }, GUGA)
    assert.deepEqual((await open(home).labels()).map((x) => x.id), [l.id])
  })
})

describe('attachments', () => {
  async function source(home: string, name: string, text = 'conteudo'): Promise<string> {
    const dir = join(home, 'outside')
    await mkdir(dir, { recursive: true })
    const p = join(dir, name)
    await writeFile(p, text)
    return p
  }

  test('attach copies without overwriting; rename; detach moves to .removed and nothing is deleted', async () => {
    const home = await newHome()
    const s = open(home)
    const e = await create(s)
    const src = await source(home, 'plano.pdf')
    assert.deepEqual(await s.attach(e.id, src, undefined, ANA), { name: 'plano.pdf' })
    assert.deepEqual(await s.attach(e.id, src, undefined, ANA), { name: 'plano (2).pdf' })
    assert.deepEqual(await s.attach(e.id, src, { name: 'outro/nome.pdf' }, ANA), { name: 'nome.pdf' })
    assert.deepEqual((await s.attachments(e.id)).map((a) => [a.name, a.size]), [['nome.pdf', 8], ['plano (2).pdf', 8], ['plano.pdf', 8]])
    assert.equal((await s.list()).efforts[0]!.attachments, 3)
    await assert.rejects(s.attach(e.id, join(home, 'nao-existe.txt'), undefined, ANA), code('no-source'))
    await assert.rejects(s.attach(e.id, home, undefined, ANA), code('no-source'))

    assert.deepEqual(await s.renameAttachment(e.id, 'nome.pdf', 'final.pdf', ANA), { name: 'final.pdf' })
    await assert.rejects(s.renameAttachment(e.id, 'final.pdf', 'plano.pdf', ANA), code('name-taken'))
    await assert.rejects(s.renameAttachment(e.id, 'ghost.pdf', 'x.pdf', ANA), code('no-attachment'))

    await s.detach(e.id, 'plano.pdf', ANA)
    await s.attach(e.id, await source(home, 'plano.pdf', 'novo'), undefined, ANA)
    await s.detach(e.id, 'plano.pdf', ANA)
    const removed = (await fsIo.readdir(join(home, 'efforts', e.id, 'attachments', '.removed'))).map((x) => x.name).sort()
    assert.deepEqual(removed, ['plano (2).pdf', 'plano.pdf'])
    assert.equal(await fsIo.readText(join(home, 'efforts', e.id, 'attachments', '.removed', 'plano (2).pdf')), 'novo')
    await assert.rejects(s.detach(e.id, 'plano.pdf', ANA), code('no-attachment'))
    assert.deepEqual((await s.attachments(e.id)).map((a) => a.name), ['final.pdf', 'plano (2).pdf'])
    assert.equal((await s.list()).efforts[0]!.attachments, 2)
    const log = (await s.activity(e.id)).filter((x) => x.field === 'attachments').reverse()
    assert.deepEqual(log.map((x) => [x.from, x.to]), [
      [undefined, 'plano.pdf'], [undefined, 'plano (2).pdf'], [undefined, 'nome.pdf'], ['nome.pdf', 'final.pdf'],
      ['plano.pdf', undefined], [undefined, 'plano.pdf'], ['plano.pdf', undefined],
    ])
  })

  test('no attachments folder yet is an empty list', async () => {
    const s = open(await newHome())
    assert.deepEqual(await s.attachments((await create(s)).id), [])
  })
})

describe('index and hand edits', () => {
  test('a missing index is rebuilt from the folders, with the counts', async () => {
    const home = await newHome()
    const s = open(home)
    const a = await create(s, 'A')
    const b = await create(s, 'B', { labels: ['l_x'] })
    await s.ask(b.id, { question: 'q' }, ANA)
    await s.attach(b.id, await (async () => { const p = join(home, 'f.txt'); await writeFile(p, 'x'); return p })(), undefined, ANA)
    const before = (await s.list()).efforts
    await fsIo.rm(join(home, 'efforts', 'index.json'))
    const again = open(home)
    assert.deepEqual((await again.list()).efforts, before)
    assert.ok(await fsIo.exists(join(home, 'efforts', 'index.json')), 'the rebuilt index is written back')
    assert.ok(a.id)
  })

  test('a corrupted index is rebuilt too; a stray folder or file is ignored', async () => {
    const home = await newHome()
    const e = await create(open(home), 'Sobrevive')
    await fsIo.writeTextAtomic(join(home, 'efforts', 'index.json'), '{ not json')
    await mkdir(join(home, 'efforts', 'sem-effort-md'), { recursive: true })
    await writeFile(join(home, 'efforts', 'labels.json'), '{"version":1,"labels":[]}')
    const s = open(home)
    assert.deepEqual((await s.list()).efforts.map((x) => x.id), [e.id])
  })

  test('a hand edit of EFFORT.md is seen by the next read and updates the index; unknown keys and the body survive a write', async () => {
    const home = await newHome()
    const s = open(home)
    const e = await create(s, 'Original', { body: 'corpo\n' })
    const path = join(home, 'efforts', e.id, 'EFFORT.md')
    const text = await fsIo.readText(path)
    await fsIo.writeTextAtomic(path, text.replace('title: "Original"', 'title: Editado à mão').replace('status: "queued"', 'status: review').replace('\n---\ncorpo', '\nmeu_campo: "fica"\n---\ncorpo'))
    const events: ChangeEvent[] = []
    s.onChange((x) => events.push(x))
    const g = (await s.get(e.id))!
    assert.deepEqual([g.effort.title, g.effort.status, g.effort.extra], ['Editado à mão', 'review', { meu_campo: 'fica' }])
    assert.deepEqual([(await s.list()).efforts[0]!.title, (await s.list({ status: 'review' })).efforts.length], ['Editado à mão', 1])
    assert.equal(events.length, 1)
    await s.update(e.id, { now: 'depois' }, ANA)
    const after = await fsIo.readText(path)
    assert.match(after, /meu_campo: "fica"/)
    assert.ok(after.endsWith('---\ncorpo\n'))
    assert.equal((await s.get(e.id))!.effort.title, 'Editado à mão')
  })

  test('a folder removed from disk drops out on the next get', async () => {
    const home = await newHome()
    const s = open(home)
    const e = await create(s)
    await fsIo.rm(join(home, 'efforts', e.id))
    assert.equal(await s.get(e.id), undefined)
    assert.deepEqual((await s.list()).efforts, [])
  })

  test('reindex picks up a folder made by hand', async () => {
    const home = await newHome()
    const s = open(home)
    await create(s)
    await mkdir(join(home, 'efforts', 'e_hand001'), { recursive: true })
    await fsIo.writeTextAtomic(join(home, 'efforts', 'e_hand001', 'EFFORT.md'), '---\ntitle: Na mão\nstatus: doing\n---\n')
    await s.reindex()
    assert.deepEqual((await s.list()).efforts.map((x) => x.id).sort(), [(await s.list()).efforts.find((x) => x.id !== 'e_hand001')!.id, 'e_hand001'].sort())
  })
})

describe('onChange', () => {
  test('every write announces the effort with its summary; unsubscribing stops it', async () => {
    const s = open(await newHome())
    const seen: ChangeEvent[] = []
    const off = s.onChange((e) => seen.push(e))
    const e = await create(s)
    await s.update(e.id, { status: 'doing' }, ANA)
    assert.deepEqual(seen.map((x) => x.kind), ['effort', 'effort'])
    assert.equal((seen[1] as { summary: { status: string } }).summary.status, 'doing')
    off()
    await s.note(e.id, 'x', ANA)
    assert.equal(seen.length, 2)
    s.onChange(() => { throw new Error('listener bug') })
    await s.note(e.id, 'y', ANA)
  })
})
