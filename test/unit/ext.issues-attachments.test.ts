// The attachments of an issue (extensions/issues): a file copied in, content written in, a secret's name refused with cause and next
// step, a repeated name numbered, detach moving the file to attachments/.removed/ (never deleting), and `read` listing the folder.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import * as ops from '../../extensions/issues/daemon/ops.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { openIssuesStore } from '../../extensions/issues/daemon/store.ts'
import { ISSUE_VERBS } from '../../extensions/issues/daemon/verbs.ts'
import { IssueError } from '../../extensions/issues/rules.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-attach-'))
  homes.push(home)
  let n = 0
  const ctx: ops.IssuesCtx = {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: () => undefined, list: () => [] },
    channels: () => undefined, notifier: { tell: () => undefined },
  }
  const id = (await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'Marco' })).summary.id
  const src = join(home, 'relatorio.txt')
  await writeFile(src, 'conteúdo do relatório')
  return { home, ctx, id, src, dir: join(home, 'issues', id, 'attachments') }
}

describe('the attachments of an issue', () => {
  test('a file is copied in (the original stays), a repeated name is numbered, one entry and one event each', async () => {
    const { ctx, id, src, dir } = await bench()
    const seen: number[] = []
    ctx.store.onChange((e) => seen.push(e.rev))
    const a = await ops.attachAny(ctx, ANA, { issue: id, path: src })
    assert.equal(a.name, 'relatorio.txt')
    assert.equal(a.acted, true)
    assert.equal(a.entries.length, 1)
    assert.match(a.entries[0]!.text, /anexou relatorio\.txt/)
    const b = await ops.attachAny(ctx, GUGA, { issue: id, path: src })
    assert.equal(b.name, 'relatorio (2).txt')
    const c = await ops.attachAny(ctx, GUGA, { issue: id, path: src, name: 'outro.md' })
    assert.equal(c.name, 'outro.md')
    assert.deepEqual((await readdir(dir)).filter((f) => !f.startsWith('.')).sort(), ['outro.md', 'relatorio (2).txt', 'relatorio.txt'])
    assert.equal(await readFile(src, 'utf8'), 'conteúdo do relatório')
    assert.equal(seen.length, 3)
  })

  test('content in base64 is written in under its name', async () => {
    const { ctx, id, dir } = await bench()
    const r = await ops.attachAny(ctx, ANA, { issue: id, name: 'print.png', content: Buffer.from('bytes').toString('base64') })
    assert.equal(r.name, 'print.png')
    assert.equal(await readFile(join(dir, 'print.png'), 'utf8'), 'bytes')
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, content: 'YQ==' }), code('bad-arg', /name/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'x.png', content: '%%%' }), code('bad-content', /base64/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'x.png', content: '' }), code('empty-content'))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'x.png', content: 'YQ==', path: 'C:/x' }), code('bad-arg', /não os dois/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id }), code('bad-arg', /path/))
  })

  test('a secret\'s name is refused, by the file or by the name it would take, with the cause and the next step; nothing is written', async () => {
    const { ctx, id, home, dir } = await bench()
    const env = join(home, '.env')
    await writeFile(env, 'X=1')
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, path: env }), code('secret-file', /diga onde ele está/))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, path: join(home, 'relatorio.txt'), name: 'id_rsa' }), code('secret-file'))
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, name: 'prod.pem', content: 'YQ==' }), code('secret-file'))
    await assert.rejects(readdir(dir), { code: 'ENOENT' })
  })

  test('a path with no file is refused and leaves nothing in the activity', async () => {
    const { ctx, id } = await bench()
    await assert.rejects(ops.attachAny(ctx, ANA, { issue: id, path: join(tmpdir(), 'nao-existe-aqui.txt') }), code('no-source', /confira o caminho/))
    assert.equal((await ops.readActivity(ctx, { issue: id })).filter((e) => e.act === 'attach').length, 0)
  })

  test('detach moves the file to attachments/.removed/ and never deletes; a repeated removal is numbered', async () => {
    const { ctx, id, src, dir } = await bench()
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    const r = await ops.detachFile(ctx, GUGA, { issue: id, name: 'relatorio.txt' })
    assert.match(r.entries[0]!.text, /tirou o anexo relatorio\.txt/)
    assert.deepEqual((await readdir(dir)).sort(), ['.by.json', '.removed'])
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    await ops.detachFile(ctx, ANA, { issue: id, name: 'relatorio.txt' })
    assert.deepEqual((await readdir(join(dir, '.removed'))).sort(), ['relatorio (2).txt', 'relatorio.txt'])
    assert.equal(await readFile(join(dir, '.removed', 'relatorio.txt'), 'utf8'), 'conteúdo do relatório')
    await assert.rejects(ops.detachFile(ctx, ANA, { issue: id, name: 'relatorio.txt' }), code('no-attachment', /`read`/))
    await assert.rejects(ops.detachFile(ctx, ANA, { issue: id, name: '../x' }), code('bad-name'))
  })

  test('read lists the folder at read time: name, size, when and who; a file put there by hand has no author; the verbs and the request agree', async () => {
    const { ctx, id, src, dir } = await bench()
    assert.deepEqual((await ops.readDocument(ctx, id)).attachments, [])
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    await writeFile(join(dir, 'a-mao.txt'), 'abc')
    const list = (await ops.readDocument(ctx, id)).attachments!
    assert.deepEqual(list.map((a) => [a.name, a.size, a.by, a.byName]), [['a-mao.txt', 3, undefined, undefined], ['relatorio.txt', Buffer.byteLength('conteúdo do relatório'), 'a1', 'ana']])
    assert.match(list[1]!.at, /^\d{4}-\d{2}-\d{2}T/)
    const read = await ISSUE_VERBS.find((v) => v.name === 'read')!.run(ctx, ANA, { issue: id } as never)
    assert.match(read.text, /Anexos \(2\): a-mao\.txt \(.*\); relatorio\.txt \(.*por ana/)
    assert.equal((read.data as { attachments: unknown[] }).attachments.length, 2)
    const req = Object.fromEntries(ISSUE_REQUESTS)
    assert.equal(((await req.read!(ctx, GUGA, { issue: id })) as { attachments: unknown[] }).attachments.length, 2)
    await ops.detachFile(ctx, ANA, { issue: id, name: 'relatorio.txt' })
    assert.deepEqual((await ops.readDocument(ctx, id)).attachments!.map((a) => a.name), ['a-mao.txt'])
  })

  test('the summary and the list carry nothing of the attachments', async () => {
    const { ctx, id, src } = await bench()
    await ops.attachAny(ctx, ANA, { issue: id, path: src })
    const { summary } = await ops.readDocument(ctx, id)
    assert.equal(JSON.stringify(summary).includes('attach'), false)
    assert.equal(JSON.stringify((await ops.listIssues(ctx, {})).issues).includes('relatorio'), false)
  })
})
