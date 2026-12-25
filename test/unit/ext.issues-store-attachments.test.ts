// The attachments of an issue and the blocks, on both records (issues-store-kits.ts): names, marks, blocks, what a deliverable points
// to, the refusals and the events. Where the bytes are kept has tests of each one's own.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { deliver, passCheck } from '../../extensions/issues/item-rules.ts'
import type { IssuesStore } from '../../extensions/issues/daemon/store.ts'
import { ANA, code, create, GUGA, KITS } from './issues-store-kits.ts'

const put = (s: IssuesStore, id: string, name: string, text = 'abc', mark?: string) => s.attach(id, ANA, { name, bytes: Buffer.from(text), ...(mark ? { mark } : {}) })
const names = async (s: IssuesStore, id: string) => (await s.attachments(id)).map((a) => a.name)

for (const kit of KITS) describe(kit.name, () => {
  test('attached from a file or from bytes: the original stays, a repeated name is numbered, one entry and one event each', async () => {
    const { s, events } = (await kit.home()).open()
    const { issue: { id } } = await create(s)
    const dir = await mkdtemp(join(tmpdir(), 'tether-issues-src-'))
    const src = join(dir, 'relatorio.txt')
    await writeFile(src, 'conteúdo')
    events.length = 0
    const a = await s.attach(id, ANA, { sourcePath: src })
    const b = await s.attach(id, GUGA, { sourcePath: src })
    const c = await put(s, id, 'outro.md', 'bytes', 'pronto')
    assert.deepEqual([a.name, b.name, c.name], ['relatorio.txt', 'relatorio (2).txt', 'outro.md'])
    assert.deepEqual([a, b, c].map((r) => r.entries.map((e) => [e.act, e.text])), [[['attach', 'anexou relatorio.txt']], [['attach', 'anexou relatorio (2).txt']], [['attach', 'anexou outro.md com a marca "pronto"']]])
    assert.deepEqual(events.map((e) => [e.rev, e.attachments, e.items, e.description]), Array(3).fill([1, true, undefined, undefined]))
    assert.deepEqual((await s.attachments(id)).map((x) => [x.name, x.size, x.by, x.byName, x.mark]), [['outro.md', 5, 'a1', 'Ana Júlia', 'pronto'], ['relatorio (2).txt', 9, 'user', 'Guga', undefined], ['relatorio.txt', 9, 'a1', 'Ana Júlia', undefined]])
    assert.equal(await readFile(src, 'utf8'), 'conteúdo')
    const path = await s.attachmentPath(id, 'relatorio.txt')
    assert.deepEqual([basename(path), await readFile(path, 'utf8')], ['relatorio.txt', 'conteúdo'])
    assert.equal((await fsIo.stat(await s.attachmentPath(id))).isDirectory, true)
    await fsIo.rm(dir)
  })

  test('refused in words, writing nothing: a name that does not serve, no source, no such attachment', async () => {
    const { s, events, writes } = (await kit.home()).open()
    const { issue: { id } } = await create(s)
    events.length = writes.length = 0
    await assert.rejects(put(s, id, '..'), code('bad-name'))
    await assert.rejects(s.attach(id, ANA, { sourcePath: join(tmpdir(), 'nao-existe-aqui.txt') }), code('no-source', /confira o caminho/))
    for (const name of ['../x', 'a/b.txt', '.by.json', '']) {
      await assert.rejects(s.detach(id, ANA, name), code('bad-name'), name)
      await assert.rejects(s.attachmentPath(id, name), code('bad-name'), name)
      await assert.rejects(s.markAttachment(id, ANA, name, 'x'), code('bad-name'), name)
    }
    await assert.rejects(s.detach(id, ANA, 'r.pdf'), code('no-attachment', /`read`/))
    await assert.rejects(s.actOnItems(id, ANA, (doc) => ({ doc, changed: [], removed: [], entries: [] }), 'r.pdf'), code('no-attachment', /anexe antes com `attach`/))
    await assert.rejects(s.attachments('i_zzzzzzz'), code('no-issue'))
    assert.deepEqual([events, writes], [[], []])
  })

  test('the mark is put, changed and taken out; the same one again is no act', async () => {
    const { s, events } = (await kit.home()).open()
    const { issue: { id } } = await create(s)
    await put(s, id, 'r.pdf')
    events.length = 0
    const mark = async (m: string) => (await s.markAttachment(id, GUGA, 'r.pdf', m)).entries.map((e) => e.text)
    assert.deepEqual([await mark('ok'), await mark('ok'), await mark('')], [['marcou o anexo r.pdf: "ok"'], [], ['tirou a marca do anexo r.pdf']])
    assert.equal(events.length, 2)
    const [a] = await s.attachments(id)
    assert.deepEqual([a!.mark, a!.by], [undefined, 'a1'], 'who attached it stays')
  })

  test('the block of an attachment: written, replaced, taken out; it goes with its file, and a new one of the name starts clean', async () => {
    const home = await kit.home()
    const { s, events } = home.open()
    const { issue: { id } } = await create(s)
    await put(s, id, 'r.pdf', 'abc', 'velho')
    const old = (await s.attachments(id))[0]!.id!
    events.length = 0
    const said = async (text: string, fileId?: string) => (await s.setBlock(id, ANA, 'file:r.pdf', text, fileId)).entries.map((e) => e.text)
    assert.deepEqual([await said('um', old), await said('dois!'), await said(''), await said('')], [['escreveu o bloco do anexo r.pdf (2 caracteres)'], ['trocou o bloco do anexo r.pdf (5 caracteres)'], ['tirou o bloco do anexo r.pdf'], []])
    assert.equal(events.length, 3)
    await said('fica com ele')
    assert.equal(await home.open({ hour: 9 }).s.readBlock(id, 'file:r.pdf'), 'fica com ele')
    await s.detach(id, ANA, 'r.pdf')
    assert.equal(await s.readBlock(id, 'file:r.pdf'), undefined)
    await assert.rejects(said('x'), code('no-attachment'))
    await assert.rejects(said('x', old), code('other-file', /nada foi gravado/))
    await put(s, id, 'r.pdf')
    const [a] = await s.attachments(id)
    assert.deepEqual([a!.mark, a!.block, a!.id === old, await s.readBlock(id, 'file:r.pdf')], [undefined, undefined, false, undefined])
    await assert.rejects(said('x', old), code('other-file'))
  })

  test('the block of an item: the flag and the text, after a restart too; taken out, neither', async () => {
    const home = await kit.home()
    const { s, events } = home.open()
    const { issue: { id } } = await create(s, 'blocos', { plan: 'um\ndois' })
    events.length = 0
    const w = await s.setBlock(id, ANA, 'p2', '# Desenho\r\n\r\ncorpo  \n')
    assert.deepEqual([w.changed.map((i) => [i.id, i.block]), events.length, events[0]!.items!.map((i) => i.id)], [[['p2', true]], 1, ['p2']])
    const b = home.open({ hour: 9 }).s
    assert.deepEqual([await b.readBlock(id, 'p2'), (await b.get(id)).doc.plan[1]!.block, await b.readBlock(id, 'p1')], ['# Desenho\r\n\r\ncorpo  \n', true, undefined])
    await b.setBlock(id, GUGA, 'p2', '')
    assert.deepEqual([await b.readBlock(id, 'p2'), (await b.get(id)).doc.plan[1]!.block], [undefined, undefined])
    await assert.rejects(b.setBlock(id, ANA, 'p9', 'x'), code('no-item'))
    await assert.rejects(b.readBlock(id, '../items'), code('no-item'))
  })

  test('detach takes the file off the deliverable that points to it, in one act, one entry and one event', async () => {
    const { s, events } = (await kit.home()).open()
    const { issue: { id }, doc } = await create(s, 'entrega', { deliverables: [{ text: 'a tela', passlist: ['abre'] }] })
    const d = doc.deliverables[0]!
    await put(s, id, 'r.pdf')
    await s.actOnItems(id, ANA, (x, stamp) => passCheck(x, { check: d.passlist[0]!.id }, stamp))
    const given = await s.actOnItems(id, ANA, (x, stamp, _i, _d, file) => deliver(x, { item: d.id, file: file! }, stamp), 'r.pdf')
    assert.deepEqual([given.doc.deliverables[0]!.file, given.summary.delivery], ['r.pdf', { id: d.id, text: 'a tela', file: 'r.pdf' }])
    events.length = 0
    const r = await s.detach(id, ANA, 'r.pdf')
    assert.deepEqual([r.entries.map((e) => [e.act, e.text]), r.doc.deliverables[0]!.file, r.doc.deliverables[0]!.state, r.doc.rev], [[['detach', 'tirou o anexo r.pdf']], undefined, 'delivered', given.doc.rev + 1])
    assert.deepEqual([events.length, events[0]!.attachments, events[0]!.items!.map((i) => i.id), await names(s, id)], [1, true, [d.id], []])
  })

  test('acts asked together on one name go one at a time', async () => {
    const { s } = (await kit.home()).open()
    const { issue: { id } } = await create(s)
    await Promise.all([put(s, id, 'r.pdf', 'um'), put(s, id, 'r.pdf', 'dois'), put(s, id, 'r.pdf', 'três')])
    assert.deepEqual(await names(s, id), ['r (2).pdf', 'r (3).pdf', 'r.pdf'])
    const old = (await s.attachments(id)).find((a) => a.name === 'r.pdf')!.id!
    const [, , late] = await Promise.allSettled([s.detach(id, ANA, 'r.pdf'), put(s, id, 'r.pdf'), s.setBlock(id, GUGA, 'file:r.pdf', 'velho', old)])
    assert.equal(late.status === 'rejected' && code('other-file')(late.reason), true)
  })
})
