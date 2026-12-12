// The markdown block of an item (extensions/issues): written, replaced and taken out to blocks/.removed/ (never deleted), the flag
// that survives the store being opened again, the text read only when an item is asked for, and the refusal of an unknown item.
// The record is real, in a temporary home; the slots and the notices are fakes.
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
import { ItemsDoc } from '../../extensions/issues/schema.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await fsIo.rm(h) })

const code = (c: string, words?: RegExp) => (e: unknown): boolean => e instanceof IssueError && e.code === c && (words === undefined || words.test(e.message))
const ANA = { id: 'a1', name: 'ana' }
const GUGA = { id: 'user', name: 'Guga' }

function open(home: string): ops.IssuesCtx {
  let n = 0
  return {
    store: openIssuesStore({ io: fsIo, home, random: () => (n++).toString(36).padStart(7, '0') }),
    slots: { get: () => undefined, list: () => [] },
    channels: () => undefined, notifier: { tell: () => undefined },
  }
}

async function bench() {
  const home = await mkdtemp(join(tmpdir(), 'tether-issues-blocks-'))
  homes.push(home)
  const ctx = open(home)
  const born = await ops.createIssue(ctx, ANA, { title: 'Deploy', plan: 'Marco\n  um\n  dois', deliverables: [{ text: 'a tela', how: 'abrir' }] })
  const id = born.summary.id
  return { home, ctx, id, dir: join(home, 'issues', id) }
}

const events = (ctx: ops.IssuesCtx) => { const seen: Array<{ items?: Array<{ id: string; block?: true }>; rev: number }> = []; ctx.store.onChange((e) => seen.push(e)); return seen }

describe('the block of an item', () => {
  test('written, replaced and taken out to blocks/.removed/, one entry and one event each', async () => {
    const { ctx, id, dir } = await bench()
    const seen = events(ctx)
    const w = await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '# Desenho\n\ncorpo' })
    assert.equal(w.acted, true)
    assert.equal(w.entries.length, 1)
    assert.match(w.entries[0]!.text, /escreveu o bloco de p2/)
    assert.deepEqual(w.items.map((i) => [i.id, (i as { block?: true }).block]), [['p2', true]])
    assert.equal(await readFile(join(dir, 'blocks', 'p2.md'), 'utf8'), '# Desenho\n\ncorpo')
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0]!.items!.map((i) => i.id), ['p2'])

    const r = await ops.setBlock(ctx, GUGA, { issue: id, item: 'p2', text: 'novo' })
    assert.match(r.entries[0]!.text, /trocou o bloco de p2/)
    assert.equal(r.entries[0]!.by, 'user')
    assert.equal(await readFile(join(dir, 'blocks', 'p2.md'), 'utf8'), 'novo')

    const gone = await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '' })
    assert.match(gone.entries[0]!.text, /tirou o bloco de p2/)
    assert.deepEqual((await readdir(join(dir, 'blocks'))).sort(), ['.removed'])
    assert.equal(await readFile(join(dir, 'blocks', '.removed', 'p2.md'), 'utf8'), 'novo')
    assert.equal((await ops.readDocument(ctx, id)).plan[1]!.block, undefined)

    // Another block on the same item, taken out again: the name in .removed/ is numbered, nothing is overwritten.
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: 'terceiro' })
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: '' })
    assert.deepEqual((await readdir(join(dir, 'blocks', '.removed'))).sort(), ['p2 (2).md', 'p2.md'])
    assert.equal(await readFile(join(dir, 'blocks', '.removed', 'p2.md'), 'utf8'), 'novo')
  })

  test('every kind of item takes one; taking out what is not there changes nothing', async () => {
    const { ctx, id } = await bench()
    const q = (await ops.ask(ctx, ANA, { issue: id, question: 'qual?' })).items[0]!.id
    const y = (await ops.changeItems(ctx, GUGA, { issue: id, add: { section: 'yours', text: 'faça' } })).items[0]!.id
    const doc = await ops.readDocument(ctx, id)
    for (const item of [doc.plan[0]!.id, doc.deliverables[0]!.id, q, y]) assert.equal((await ops.setBlock(ctx, ANA, { issue: id, item, text: `bloco de ${item}` })).acted, true, item)
    const none = await ops.setBlock(ctx, ANA, { issue: id, item: 'p3', text: '' })
    assert.equal(none.acted, false)
    assert.deepEqual(none.entries, [])
  })


  test('read marks the item and brings no text; read with the item brings it', async () => {
    const { ctx, id } = await bench()
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: 'só com o item' })
    const verbs = Object.fromEntries(ISSUE_VERBS.map((v) => [v.name, v]))
    const run = (args: object) => verbs.read!.run(ctx, ANA, args as never)
    const all = await run({ issue: id, all: true })
    assert.match(all.text, /p2 \[bloco\]/)
    assert.doesNotMatch(all.text, /só com o item/)
    assert.equal((all.data as { block?: string }).block, undefined)
    const one = await run({ issue: id, item: 'p2' })
    assert.match(one.text, /Bloco de p2:\nsó com o item/)
    assert.equal((one.data as { block?: string }).block, 'só com o item')
    const without = await run({ issue: id, item: 'p3' })
    assert.doesNotMatch(without.text, /Bloco de/)
    // The screen's request answers the same: the text only with an item.
    const req = Object.fromEntries(ISSUE_REQUESTS)
    assert.equal((await req.read!(ctx, GUGA, { issue: id }) as { block?: string }).block, undefined)
    assert.equal((await req.read!(ctx, GUGA, { issue: id, item: 'p2' }) as { block?: string }).block, 'só com o item')
  })

  test('the flag survives opening the folder again; the files hold what was written', async () => {
    const { home, ctx, id } = await bench()
    await ops.setBlock(ctx, ANA, { issue: id, item: 'p3', text: 'fica' })
    await ctx.store.dispose()
    const again = open(home)
    const doc = await ops.readDocument(again, id)
    assert.equal(doc.plan[2]!.block, true)
    assert.equal(await again.store.readBlock(id, 'p3'), 'fica')
    assert.equal(await again.store.readBlock(id, 'p2'), undefined)
    await again.store.dispose()
  })

  test('an items.json written before blocks existed still loads', async () => {
    const { home, ctx, id, dir } = await bench()
    await ctx.store.dispose()
    const text = await readFile(join(dir, 'items.json'), 'utf8')
    assert.doesNotMatch(text, /block/)
    assert.doesNotThrow(() => ItemsDoc.parse(JSON.parse(text)))
    await writeFile(join(dir, 'items.json'), text)
    const again = open(home)
    assert.equal((await ops.readDocument(again, id)).plan.length, 3)
    await again.store.dispose()
  })

  test('an unknown item is refused naming it and the next step; nothing is written', async () => {
    const { ctx, id, dir } = await bench()
    await assert.rejects(ops.setBlock(ctx, ANA, { issue: id, item: 'p9', text: 'x' }), code('no-item', /p9.*`read`/))
    await assert.rejects(ops.setBlock(ctx, ANA, { issue: id, item: 'q4', text: 'x' }), code('no-item', /q4/))
    await assert.rejects(readdir(join(dir, 'blocks')), { code: 'ENOENT' })
    await assert.rejects(ctx.store.readBlock(id, '../x'), code('no-item'))
  })

  test('a block over the limit is refused with the way out', async () => {
    const { ctx, id } = await bench()
    await assert.rejects(ops.setBlock(ctx, ANA, { issue: id, item: 'p2', text: 'x'.repeat(200_001) }), code('long-text', /attach/))
  })
})
