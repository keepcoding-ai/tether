// What an agent writes about an attachment (extensions/issues): its markdown block, by the key `file:<name>`, and its short mark.
// Covered: written, replaced, read and taken out; names that come from outside; detach taking both along, and a new file of the same
// name starting clean; a file put there by hand; a .by.json of before the marks; the two verbs; the person's channel staying quiet.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attachmentItem } from '../../app/shared/tether-url.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { IssueAttachment, readArgs, type IssueEvent } from '../../extensions/issues/schema.ts'
import { openIssuesStore, partOf, pathsOf, todayOnly, TRAVELS } from './issues-record.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
const stores: Array<ops.IssuesCtx['store']> = []
after(async () => { for (const s of stores) await s.dispose(); await removeAll(homes) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }
const B64 = Buffer.from('abc').toString('base64')

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-attach-block-'))
  homes.push(home)
  let n = 0
  const readdirs: string[] = []
  const exists: string[] = []
  const io = {
    ...fsIo,
    readdir: (p: string) => { readdirs.push(p); return fsIo.readdir(p) },
    exists: (p: string) => { exists.push(p); return fsIo.exists(p) },
  }
  const said: string[] = []
  const channel = { id: 'c1', name: 'sala' }
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: () => undefined, list: () => [] },
    channels: () => Promise.resolve({
      nameOf: () => 'Guga', join: async () => undefined, system: { say: async (_c: string, m: { body: string }) => { said.push(m.body) } },
      store: { get: (r: string) => (r === 'c1' || r === 'sala' ? channel : undefined), findOpen: () => channel },
    } as unknown as ops.ChannelsPort),
    notifier: { tell: () => undefined },
  }
  stores.push(ctx.store)
  const id = (await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'um\ndois\ntres', channel: 'sala' })).summary.id
  const root = join(home, 'issues', id)
  const put = (name: string, mark?: string) => ops.attachAny(ctx, ANA, { issue: id, name, content: B64, ...(mark === undefined ? {} : { mark }) })
  const list = async () => (await ops.readDocument(ctx, id)).attachments!
  const one = async (name: string) => (await list()).find((a) => a.name === name)!
  const block = (name: string, text: string, by = ANA) => ops.setBlock(ctx, by, { issue: id, item: attachmentItem(name), text })
  const textOf = async (name: string) => ops.blockOf(ctx, await ops.readDocument(ctx, id), attachmentItem(name))
  const events: IssueEvent[] = []
  ctx.store.onChange((e) => events.push(e))
  /** The blocks of attachments in the folder that travels, the ones taken out too. */
  const parts = async () => Promise.all((await pathsOf(home, id, 'blocos')).filter((p) => p.startsWith('blocos/f-')).map((p) => partOf(home, id, p)))
  return { home, parts, ctx, id, put, list, one, block, textOf, events, said, readdirs, exists, files: join(root, 'attachments'), blocks: join(root, 'blocks', 'files'), allBlocks: join(root, 'blocks') }
}

describe('the block of an attachment', () => {
  test('written, replaced, read and taken out (kept apart), one entry and one event each', async () => {
    const b = await bench()
    await b.put('relatorio.pdf')
    assert.equal((await b.one('relatorio.pdf')).block, undefined)
    b.events.length = 0
    const w = await b.block('relatorio.pdf', '# Um')
    assert.equal(w.entries[0]!.text, 'escreveu o bloco do anexo relatorio.pdf (4 caracteres)')
    assert.equal((await b.one('relatorio.pdf')).block, true)
    assert.equal(await b.textOf('relatorio.pdf'), '# Um')
    assert.match((await b.block('relatorio.pdf', '# Dois')).entries[0]!.text, /^trocou o bloco do anexo relatorio\.pdf/)
    assert.equal(await b.textOf('relatorio.pdf'), '# Dois')
    assert.equal((await b.block('relatorio.pdf', '')).entries[0]!.text, 'tirou o bloco do anexo relatorio.pdf')
    assert.equal(await b.textOf('relatorio.pdf'), undefined)
    assert.equal((await b.one('relatorio.pdf')).block, undefined)
    if (TRAVELS) assert.deepEqual((await b.parts()).map((p) => [p.text, p.removed.by]), [['# Dois', 'a1']])
    else {
      const [kept] = await readdir(join(b.blocks, '.removed'))
      assert.equal(await readFile(join(b.blocks, '.removed', kept!), 'utf8'), '# Dois')
    }
    assert.deepEqual(b.events.map((e) => e.attachments), [true, true, true])
    assert.equal((await ops.readActivity(b.ctx, { issue: b.id })).filter((e) => e.act === 'block').length, 3)
    // Nothing to take out: nothing is written, nobody is told.
    assert.equal((await b.block('relatorio.pdf', '')).acted, false)
    assert.equal(b.events.length, 3)
  })

  test('an attachment that is not there is refused, and nothing is written', async () => {
    const b = await bench()
    await assert.rejects(b.block('nada.pdf', 'x'), code('no-attachment', /veja os nomes com `read`/))
    await assert.rejects(readdir(b.allBlocks), { code: 'ENOENT' })
    assert.equal(b.events.length, 0)
  })

  test('names from outside: none leaves the folder, meets an item\'s block or breaks the disk', async () => {
    const b = await bench()
    for (const bad of ['../x', '..\\x', 'a/b', '..', '', '.by.json', `C:\\x`, 'x'.repeat(201)]) {
      await assert.rejects(b.block(bad, 'x'), code('bad-name'), JSON.stringify(bad))
      await assert.rejects(ops.attachAny(b.ctx, ANA, { issue: b.id, name: bad, mark: 'x' }), code('bad-name'), JSON.stringify(bad))
      await assert.rejects(b.ctx.store.readBlock(b.id, attachmentItem(bad)), code('bad-name'), JSON.stringify(bad))
    }
    await assert.rejects(readdir(b.allBlocks), { code: 'ENOENT' })
    await ops.setBlock(b.ctx, ANA, { issue: b.id, item: 'p3', text: 'do item' })
    const names = ['con.txt', `${'n'.repeat(196)}.txt`, 'relatório à mão çã.md', 'p3', 'p3.md', 'a.b..c.tar.gz', '__proto__', 'constructor']
    for (const name of names) {
      assert.equal((await b.put(name)).name, name)
      await b.block(name, `texto de ${name}`)
      await ops.attachAny(b.ctx, ANA, { issue: b.id, name, mark: 'visto' })
    }
    for (const name of names) {
      assert.equal(await b.textOf(name), `texto de ${name}`)
      const a = await b.one(name)
      assert.deepEqual([a.mark, a.block, a.byName], ['visto', true, 'ana'], name)
      IssueAttachment.parse(a)
    }
    assert.equal(await b.ctx.store.readBlock(b.id, 'p3'), 'do item')
    if (TRAVELS) {
      const paths = await pathsOf(b.home, b.id, 'blocos')
      assert.equal(paths.length, names.length + 1)
      for (const p of paths) assert.match(p, /^blocos\/(p3|f-[0-9a-f-]{36})\.json$/)
      return
    }
    assert.deepEqual((await readdir(b.allBlocks)).sort(), ['files', 'p3.md'])
    const onDisk = await readdir(b.blocks)
    assert.equal(onDisk.length, names.length)
    for (const f of onDisk) assert.match(f, /^[0-9a-f]{40}\.md$/)
  })

  test('the list knows the blocks by one listing of their folder, with no look per attachment', async () => {
    const b = await bench()
    for (let i = 0; i < 5; i++) await b.put(`f${i}.txt`)
    await b.block('f2.txt', 'x')
    b.readdirs.length = 0
    b.exists.length = 0
    assert.deepEqual((await b.list()).filter((a) => a.block).map((a) => a.name), ['f2.txt'])
    // In the record that travels a block comes with the parts of its issue, in the one reading of them.
    if (!TRAVELS) assert.equal(b.readdirs.filter((p) => p === b.blocks).length, 1)
    assert.equal(b.exists.length, 0)
  })
})

describe('the mark of an attachment', () => {
  test('set when attaching and later, the same one again changes nothing, "" takes it out; who put the file stays', async () => {
    const b = await bench()
    const a = await b.put('r.pdf', '  pronto ')
    assert.match(a.entries[0]!.text, /^anexou r\.pdf com a marca "pronto"$/)
    assert.equal((await b.one('r.pdf')).mark, 'pronto')
    b.events.length = 0
    const m = await ops.attachAny(b.ctx, GUGA, { issue: b.id, name: 'r.pdf', mark: '6 decisões' })
    assert.equal(m.name, 'r.pdf')
    assert.equal(m.entries[0]!.text, 'marcou o anexo r.pdf: "6 decisões"')
    assert.deepEqual(b.events.map((e) => e.attachments), [true])
    const seen = await b.one('r.pdf')
    assert.deepEqual([seen.mark, seen.by], ['6 decisões', 'a1'])
    assert.equal((await ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'r.pdf', mark: '6 decisões' })).acted, false)
    assert.match((await ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'r.pdf', mark: '' })).entries[0]!.text, /^tirou a marca do anexo r\.pdf$/)
    assert.equal('mark' in (await b.one('r.pdf')), false)
    assert.equal('mark' in (await b.put('sem.pdf', '')), false)
  })

  test('too long, of two lines, with no name or of a file that is not there: refused, and nothing is attached', async () => {
    const b = await bench()
    await assert.rejects(b.put('r.pdf', 'x'.repeat(25)), code('long-text', /máximo é 24/))
    await assert.rejects(b.put('r.pdf', 'um\ndois'), code('bad-line'))
    assert.deepEqual(await b.list(), [])
    await b.put('r.pdf', 'x'.repeat(24))
    await assert.rejects(ops.attachAny(b.ctx, ANA, { issue: b.id, mark: 'x' }), code('bad-arg', /name e mark/))
    await assert.rejects(ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'r.pdf' }), code('bad-arg'))
    await assert.rejects(ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'nada.pdf', mark: 'x' }), code('no-attachment', /veja os nomes com `read`/))
  })

  test('the person\'s marks and blocks say nothing in the channel; her attaching does', async () => {
    const b = await bench()
    b.said.length = 0
    await ops.attachAny(b.ctx, GUGA, { issue: b.id, name: 'r.pdf', content: B64, mark: 'pronto' })
    assert.equal(b.said.length, 1)
    await ops.attachAny(b.ctx, GUGA, { issue: b.id, name: 'r.pdf', mark: 'revisado' })
    await b.block('r.pdf', 'x', GUGA)
    await b.block('r.pdf', '', GUGA)
    assert.equal(b.said.length, 1)
  })
})

describe('the file and what goes with it', () => {
  test('detach takes the block and the mark along, and a new file of the same name starts clean', async () => {
    const b = await bench()
    await b.put('r.pdf', 'pronto')
    await b.block('r.pdf', 'antigo')
    await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'r.pdf' })
    if (!TRAVELS) {
      assert.deepEqual(await readdir(b.blocks), ['.removed'])
      const kept = JSON.parse(await readFile(join(b.files, '.removed', '.by.json'), 'utf8')) as Record<string, { mark: string; block: string; by: string }>
      assert.deepEqual([kept['r.pdf']!.mark, kept['r.pdf']!.by], ['pronto', 'a1'])
      assert.equal(await readFile(join(b.blocks, '.removed', kept['r.pdf']!.block), 'utf8'), 'antigo')
    }
    await b.put('r.pdf')
    const again = await b.one('r.pdf')
    assert.deepEqual([again.mark, again.block], [undefined, undefined])
    assert.equal(await b.textOf('r.pdf'), undefined)
    // A second one taken out keeps its own, beside the first.
    await b.block('r.pdf', 'novo')
    await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'r.pdf' })
    if (TRAVELS) {
      assert.deepEqual((await b.parts()).map((p) => p.text).sort(), ['antigo', 'novo'])
      const marks = await Promise.all((await pathsOf(b.home, b.id, 'partes')).filter((p) => p.startsWith('partes/f-')).map((p) => partOf(b.home, b.id, p)))
      assert.deepEqual(marks.map((p) => `${p.mark} ${p.removed !== undefined}`).sort(), ['pronto true', 'undefined true'])
      return
    }
    const both = JSON.parse(await readFile(join(b.files, '.removed', '.by.json'), 'utf8')) as Record<string, { block: string }>
    assert.deepEqual(Object.keys(both).sort(), ['r (2).pdf', 'r.pdf'])
    assert.equal(await readFile(join(b.blocks, '.removed', both['r (2).pdf']!.block), 'utf8'), 'novo')
  })

  test('each block taken out of an attachment stays, the ones before it too', async () => {
    const b = await bench()
    await b.put('r.pdf')
    for (const text of ['um', '', 'dois', '', 'três']) await b.block('r.pdf', text)
    assert.equal(await b.textOf('r.pdf'), 'três')
    const out = TRAVELS ? (await b.parts()).filter((p) => p.removed).map((p) => p.text as string) : await Promise.all((await readdir(join(b.blocks, '.removed'))).map((f) => readFile(join(b.blocks, '.removed', f), 'utf8')))
    assert.deepEqual(out.sort(), ['dois', 'um'])
  })

  test('a file taken away by hand leaves nothing to the next one of its name', todayOnly, async () => {
    const b = await bench()
    await b.put('r.pdf', 'pronto')
    await b.block('r.pdf', 'antigo')
    await unlink(join(b.files, 'r.pdf'))
    await b.put('r.pdf')
    const a = await b.one('r.pdf')
    assert.deepEqual([a.mark, a.block], [undefined, undefined])
    assert.equal((await readdir(join(b.blocks, '.removed'))).length, 1)
  })

  test('a file put there by hand has a block and a mark too, and still no author', todayOnly, async () => {
    const b = await bench()
    await mkdir(b.files, { recursive: true })
    await writeFile(join(b.files, 'a-mao.txt'), 'abc')
    await b.block('a-mao.txt', 'x')
    await ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'a-mao.txt', mark: 'ok' })
    const a = await b.one('a-mao.txt')
    assert.deepEqual([a.mark, a.block, a.by, a.byName], ['ok', true, undefined, undefined])
  })

  test('a .by.json of before the marks still holds, and a mark keeps the author it had', todayOnly, async () => {
    const b = await bench()
    await mkdir(b.files, { recursive: true })
    await writeFile(join(b.files, 'velho.txt'), 'abc')
    await writeFile(join(b.files, '.by.json'), '{"velho.txt":{"by":"a9","byName":"bia"}}\n')
    const old = await b.one('velho.txt')
    assert.deepEqual([old.by, old.byName, 'mark' in old, 'block' in old], ['a9', 'bia', false, false])
    await ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'velho.txt', mark: 'ok' })
    const a = await b.one('velho.txt')
    assert.deepEqual([a.by, a.byName, a.mark], ['a9', 'bia', 'ok'])
  })

  test('another spelling on a disk that does not tell the case goes by the real name', { skip: process.platform !== 'win32' }, async () => {
    const b = await bench()
    await b.put('Relatorio.pdf', 'pronto')
    await b.block('relatorio.PDF', 'x')
    assert.equal((await b.one('Relatorio.pdf')).block, true)
    await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'RELATORIO.pdf' })
    await b.put('Relatorio.pdf')
    const a = await b.one('Relatorio.pdf')
    assert.deepEqual([a.mark, a.block], [undefined, undefined])
  })
})

describe('the id of an attachment: which file it is, beyond its name', () => {
  const write = (b: Awaited<ReturnType<typeof bench>>, fileId: string | undefined, text = 'x') =>
    ops.setBlock(b.ctx, GUGA, { issue: b.id, item: 'file:r.pdf', text, ...(fileId === undefined ? {} : { fileId }) })

  test('an identical copy put back has another id; the mark and the block keep it; detach takes it along', async () => {
    const b = await bench()
    const src = join(b.home, 'origem.pdf')
    await writeFile(src, 'abc')
    const put = () => ops.attachAny(b.ctx, ANA, { issue: b.id, path: src, name: 'r.pdf' })
    await put()
    const first = await b.one('r.pdf')
    assert.match(first.id!, TRAVELS ? /^[0-9a-f-]{36}$/ : /^[0-9a-z]{7}$/)
    await ops.attachAny(b.ctx, GUGA, { issue: b.id, name: 'r.pdf', mark: 'pronto' })
    await write(b, first.id, 'antigo')
    assert.equal((await b.one('r.pdf')).id, first.id)
    await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'r.pdf' })
    if (TRAVELS) assert.ok((await partOf(b.home, b.id, `partes/f-${first.id}.json`)).removed)
    else {
      const kept = JSON.parse(await readFile(join(b.files, '.removed', '.by.json'), 'utf8')) as Record<string, { id: string }>
      assert.equal(kept['r.pdf']!.id, first.id)
    }
    await put()
    const again = await b.one('r.pdf')
    assert.equal(again.size, first.size)
    assert.notEqual(again.id, first.id)
  })

  test('a write for another file, or one that is gone, is refused and writes nothing; with no fileId it is as ever', async () => {
    const b = await bench()
    await b.put('r.pdf')
    const { id: old } = await b.one('r.pdf')
    await ops.detachFile(b.ctx, ANA, { issue: b.id, name: 'r.pdf' })
    b.events.length = 0
    await assert.rejects(write(b, old), code('other-file', /nada foi gravado/))
    await assert.rejects(write(b, undefined), code('no-attachment'))
    await b.put('r.pdf')
    await b.block('r.pdf', 'do novo')
    b.events.length = 0
    const acts = (await ops.readActivity(b.ctx, { issue: b.id })).length
    for (const text of ['velho', '']) await assert.rejects(write(b, old, text), code('other-file', /já é outro arquivo/))
    assert.equal(await b.textOf('r.pdf'), 'do novo')
    assert.equal(b.events.length, 0)
    assert.equal((await ops.readActivity(b.ctx, { issue: b.id })).length, acts)
    assert.equal((await write(b, (await b.one('r.pdf')).id, 'certo')).acted, true)
    await assert.rejects(ops.setBlock(b.ctx, ANA, { issue: b.id, item: 'p1', text: 'x', fileId: 'x' }), code('bad-arg', /fileId/))
  })

  test('the look is in the issue\'s queue: a write asked right after the swap, with nothing awaited between, is refused', async () => {
    const b = await bench()
    await b.put('r.pdf')
    const { id: old } = await b.one('r.pdf')
    const store = b.ctx.store
    const [, , late] = await Promise.allSettled([
      store.detach(b.id, ANA, 'r.pdf'), store.attach(b.id, ANA, { name: 'r.pdf', bytes: Buffer.from('abc') }), store.setBlock(b.id, GUGA, 'file:r.pdf', 'velho', old),
    ])
    assert.equal(late.status === 'rejected' && code('other-file')(late.reason), true)
    assert.equal(await b.textOf('r.pdf'), undefined)
  })

  test('an old .by.json and a file put by hand have no id, get none from a mark, and no reading writes', todayOnly, async () => {
    const b = await bench()
    await mkdir(b.files, { recursive: true })
    await writeFile(join(b.files, 'r.pdf'), 'abc')
    await writeFile(join(b.files, 'mao.txt'), 'abc')
    const text = '{"r.pdf":{"by":"a9","byName":"bia"}}\n'
    await writeFile(join(b.files, '.by.json'), text)
    assert.deepEqual((await b.list()).map((a) => 'id' in a), [false, false])
    assert.equal(await readFile(join(b.files, '.by.json'), 'utf8'), text)
    await ops.attachAny(b.ctx, ANA, { issue: b.id, name: 'r.pdf', mark: 'ok' })
    assert.equal('id' in (await b.one('r.pdf')), false)
    await assert.rejects(write(b, 'qualquer'), code('other-file'))
    assert.equal((await write(b, undefined)).acted, true)
  })
})

describe('the verbs and the request', () => {
  const run = (b: Awaited<ReturnType<typeof bench>>, name: 'block' | 'attach' | 'read', args: object) =>
    ISSUE_VERBS.find((v) => v.name === name)!.run(b.ctx, ANA, readArgs(name, { issue: b.id, ...args }) as never)

  test('issues_attach marks, issues_block writes, issues_read shows both and brings the text', async () => {
    const b = await bench()
    await run(b, 'attach', { name: 'r.pdf', content: B64, mark: 'pronto' })
    const m = await run(b, 'attach', { name: 'r.pdf', mark: 'revisado' })
    assert.match(m.text, /marcou o anexo r\.pdf: "revisado"/)
    assert.equal((m.data as { name: string }).name, 'r.pdf')
    assert.match((await run(b, 'block', { item: 'file:r.pdf', text: '# Um' })).text, /escreveu o bloco do anexo r\.pdf/)
    const all = await run(b, 'read', {})
    assert.match(all.text, /Anexos \(1\): r\.pdf · revisado \[bloco\] \(/)
    assert.equal(all.text.includes('# Um'), false)
    const item = await run(b, 'read', { item: 'file:r.pdf' })
    assert.match(item.text, /Anexo r\.pdf · revisado \[bloco\][^\n]*\n+Bloco de file:r\.pdf:\n# Um/)
    assert.equal((item.data as { block: string }).block, '# Um')
    assert.match((await run(b, 'read', { item: 'file:nada.pdf' })).text, /não há anexo com esse nome/)
    const req = Object.fromEntries(ISSUE_REQUESTS)
    assert.equal(((await req.read!(b.ctx, GUGA, { issue: b.id, item: 'file:r.pdf' })) as { block: string }).block, '# Um')
  })

  test('an item that is neither an id nor an attachment\'s key is refused in words', () => {
    assert.throws(() => readArgs('block', { issue: 1, item: 'xfile:r.pdf', text: 'x' }), code('bad-arg', /file:relatorio\.pdf/))
    assert.throws(() => readArgs('item', { issue: 1, ids: ['file:r.pdf'] }), code('bad-arg'))
  })
})
