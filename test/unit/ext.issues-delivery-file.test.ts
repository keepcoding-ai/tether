// The file a delivery points to (extensions/issues): an attachment of the issue to look at before approving, and the delivery that has
// waited for the person the longest, in the summary. Covered: delivered with a file (an item, a new one), changed, kept and taken out;
// a name that is not there, hostile ones and the disk's spelling; detach; the summary with one and two deliveries, approved, closed,
// for an agent; the index written before the field.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { ready } from './issues-pass-rig.ts'
import { IssueEvent, readArgs, type ArgsOf } from '../../extensions/issues/schema.ts'
import { openIssuesStore, todayOnly } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
const stores: Array<ops.IssuesCtx['store']> = []
after(async () => { for (const s of stores) await s.dispose(); await removeAll(homes) })

const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }
const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))

function ctxOf(home: string, reads: string[] = []): ops.IssuesCtx {
  let n = 0
  let tick = 0
  const store = openIssuesStore({
    io: { ...fsIo, tryReadText: (p: string) => { reads.push(p); return fsIo.tryReadText(p) } }, home,
    now: () => new Date(Date.UTC(2026, 11, 14, 8, tick++)), random: () => (n++).toString(36).padStart(7, '0'),
  })
  stores.push(store)
  return { store, slots: { get: () => undefined, list: () => [] }, channels: () => Promise.resolve(undefined), notifier: { tell: () => undefined } } as unknown as ops.IssuesCtx
}

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-delivery-file-'))
  homes.push(home)
  const ctx = ctxOf(home)
  const id = (await ops.createIssue(ctx, ANA, { title: 'Deploy', deliverables: [{ text: 'Relatório' }, { text: 'Planilha' }] })).summary.id
  const events: IssueEvent[] = []
  ctx.store.onChange((e) => events.push(IssueEvent.parse(e)))
  const put = (name: string) => ops.attachAny(ctx, ANA, { issue: id, name, content: Buffer.from('abc').toString('base64') })
  const passed = (item: string) => ready(ctx, ANA, id, item)
  const give = async (a: Omit<ArgsOf<'deliver'>, 'issue'>) => { await passed(a.item); return ops.deliverItem(ctx, ANA, { issue: id, ...a }) }
  /** A new deliverable, passed and ready to deliver; gives back its id. */
  const added = async (text: string): Promise<string> => {
    const item = (await ops.changeItems(ctx, ANA, { issue: id, add: { section: 'deliverables', text } })).items[0]!.id
    await passed(item)
    return item
  }
  const back = (item: string) => ops.returnItem(ctx, GUGA, { issue: id, item, note: 'refaça' })
  const rec = () => ctx.store.get(id)
  const one = async (item: string) => (await rec()).doc.deliverables.find((d) => d.id === item)!
  const delivery = async () => (await rec()).summary.delivery
  return { home, ctx, id, events, put, passed, added, give, back, rec, one, delivery }
}

describe('the file of a delivery', () => {
  test('delivered with a file, kept when delivered again, changed, and taken out with ""', async () => {
    const b = await bench()
    await b.put('relatorio.pdf'); await b.put('novo.pdf')
    await b.give({ item: 'd1', file: 'relatorio.pdf' })
    assert.equal((await b.one('d1')).file, 'relatorio.pdf')
    await b.back('d1'); await b.give({ item: 'd1' })
    assert.deepEqual([(await b.one('d1')).file, (await b.one('d1')).round], ['relatorio.pdf', 2])
    await b.back('d1'); await b.give({ item: 'd1', file: 'novo.pdf' })
    assert.equal((await b.one('d1')).file, 'novo.pdf')
    await b.back('d1'); await b.give({ item: 'd1', file: '' })
    assert.equal('file' in await b.one('d1'), false)
    assert.deepEqual(await b.delivery(), { id: 'd1', text: 'Relatório' })
  })

  test('a new one, added, passed and delivered, by the request and by the verb; "" is none', async () => {
    const b = await bench()
    await b.put('a.pdf')
    const request = new Map(ISSUE_REQUESTS).get('deliver')!
    await request(b.ctx, ANA, { issue: b.id, item: await b.added('Um'), file: 'a.pdf' })
    const verb = ISSUE_VERBS.find((v) => v.name === 'deliver')!
    await verb.run(b.ctx, ANA, readArgs('deliver', { issue: b.id, item: await b.added('Dois'), file: 'a.pdf' }) as never)
    await b.give({ item: await b.added('Três'), file: '' })
    assert.deepEqual((await b.rec()).doc.deliverables.slice(2).map((d) => [d.text, d.state, d.file]), [['Um', 'delivered', 'a.pdf'], ['Dois', 'delivered', 'a.pdf'], ['Três', 'delivered', undefined]])
  })

  test('a name that is not there, or hostile, refuses the whole delivery', async () => {
    const b = await bench()
    await b.passed('d1')
    const before = JSON.stringify((await b.rec()).doc)
    await assert.rejects(b.give({ item: 'd1', file: 'relatorio.pdf' }), code('no-attachment', /não há anexo com esse nome.*anexe antes com `attach`/))
    for (const file of ['../items.json', '..', 'C:\\x.pdf', '/etc/passwd', '.by.json', ' ', 'a\0.pdf']) await assert.rejects(b.give({ item: 'd1', file }), code('bad-name'), JSON.stringify(file))
    await assert.rejects(b.give({ item: 'd1', file: '__proto__' }), code('no-attachment'))
    assert.equal(JSON.stringify((await b.rec()).doc), before)
  })

  test('the spelling of the disk is the one kept', async () => {
    const b = await bench()
    await b.put('Relatorio.pdf')
    if (!(await fsIo.exists(join(b.home, 'issues', b.id, 'attachments', 'relatorio.PDF')))) return // a disk that tells the case
    await b.give({ item: 'd1', file: 'relatorio.PDF' })
    assert.equal((await b.one('d1')).file, 'Relatorio.pdf')
  })

  test('detach takes the file off every delivery that points to it, in one act and one entry', async () => {
    const b = await bench()
    await b.put('a.pdf'); await b.put('b.pdf')
    await b.give({ item: 'd1', file: 'a.pdf' }); await b.give({ item: 'd2', file: 'b.pdf' }); await b.give({ item: await b.added('Três'), file: 'a.pdf' })
    const { rev } = (await b.rec()).doc
    b.events.length = 0
    const r = await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'a.pdf' })
    assert.deepEqual(r.entries.map((e) => [e.act, e.text, e.item]), [['detach', 'tirou o anexo a.pdf', undefined]])
    const now = await b.rec()
    assert.deepEqual(now.doc.deliverables.map((d) => [d.state, d.file]), [['delivered', undefined], ['delivered', 'b.pdf'], ['delivered', undefined]])
    assert.deepEqual([now.doc.rev, now.summary.updated, now.summary.delivery], [rev + 1, now.doc.updated, { id: 'd1', text: 'Relatório' }])
    assert.equal(b.events.length, 1)
    assert.deepEqual([b.events[0]!.attachments, b.events[0]!.items?.length, b.events[0]!.summary?.delivery], [true, 2, { id: 'd1', text: 'Relatório' }])
    assert.deepEqual((await b.ctx.store.attachments(b.id)).map((a) => a.name), ['b.pdf'])
  })

  test('detach of one nobody points to, and of one that is not there, leaves the items alone', async () => {
    const b = await bench()
    await b.put('a.pdf'); await b.put('b.pdf'); await b.give({ item: 'd1', file: 'a.pdf' })
    const doc = JSON.stringify((await b.rec()).doc)
    const r = await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'b.pdf' })
    assert.deepEqual(r.entries.map((e) => e.text), ['tirou o anexo b.pdf'])
    await assert.rejects(ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'c.pdf' }), code('no-attachment'))
    assert.equal(JSON.stringify((await b.rec()).doc), doc)
  })

  test('read says the file on the line of the delivery', async () => {
    const b = await bench()
    await b.put('relatorio.pdf'); await b.give({ item: 'd1', file: 'relatorio.pdf' })
    const verb = ISSUE_VERBS.find((v) => v.name === 'read')!
    for (const more of [{}, { item: 'd1' }, { section: 'deliverables' }, { all: true }]) {
      const { text } = await verb.run(b.ctx, ANA, readArgs('read', { issue: b.id, ...more }) as never)
      assert.match(text, /d1 \[.*\] Relatório · ver relatorio\.pdf\n/, JSON.stringify(more))
    }
  })
})

describe('the delivery in the summary', () => {
  test('the one that waits the longest, whatever the order of the list; approved it gives way, and none is left', async () => {
    const b = await bench()
    await b.put('p.xlsx')
    assert.equal(await b.delivery(), undefined)
    await b.give({ item: 'd2', file: 'p.xlsx' })
    const oldest = { id: 'd2', text: 'Planilha', file: 'p.xlsx' }
    assert.deepEqual(await b.delivery(), oldest)
    await b.give({ item: 'd1' })
    assert.deepEqual(await b.delivery(), oldest)
    assert.deepEqual(b.events.at(-1)!.summary!.delivery, oldest, 'the event')
    assert.deepEqual((await b.ctx.store.list()).issues[0]!.delivery, oldest, 'the list')
    await ops.approveItems(b.ctx, GUGA, { issue: b.id, items: ['d2'] })
    assert.deepEqual(await b.delivery(), { id: 'd1', text: 'Relatório' })
    await ops.approveItems(b.ctx, GUGA, { issue: b.id, items: ['d1'] })
    assert.equal(await b.delivery(), undefined)
  })

  test('none on an issue for an agent, nor on a closed one; reopened, it is back', async () => {
    const b = await bench()
    await b.give({ item: 'd1' })
    await ops.close(b.ctx, ANA, { issue: b.id })
    assert.equal(await b.delivery(), undefined)
    await ops.reopen(b.ctx, ANA, { issue: b.id })
    assert.equal((await b.delivery())?.id, 'd1')
    const r = await b.ctx.store.actOnIssue(b.id, ANA, ({ issue }, stamp) => ({ issue: { ...issue, to: 'a2', toName: 'bia' }, entries: [{ at: stamp.at, by: stamp.by, byName: stamp.byName, act: 'to', text: 'passou' }] }))
    assert.deepEqual([r.summary.delivered, r.summary.delivery], [1, undefined])
  })

  test('an index written before the field (shape 3) has its issues, open and closed, read again once', todayOnly, async () => {
    const b = await bench()
    await b.give({ item: 'd1' })
    const closed = (await ops.createIssue(b.ctx, ANA, { title: 'Outra' })).summary.id
    await ops.close(b.ctx, ANA, { issue: closed })
    await b.ctx.store.dispose()
    for (const name of ['index.json', 'closed.json']) {
      const path = join(b.home, 'issues', name)
      const file = JSON.parse(await readFile(path, 'utf8')) as { issues: Record<string, unknown>[] }
      assert.equal(file.issues.length, 1)
      for (const e of file.issues) { delete e.delivery; e.shape = 3 }
      await writeFile(path, JSON.stringify(file))
    }
    const boot = async (): Promise<number> => {
      const reads: string[] = []
      const { store } = ctxOf(b.home, reads)
      assert.deepEqual((await store.list()).issues.map((s) => s.delivery), [{ id: 'd1', text: 'Relatório' }])
      await store.dispose()
      return reads.filter((p) => p.endsWith('items.json')).length
    }
    assert.deepEqual([await boot(), await boot()], [2, 0])
  })
})
