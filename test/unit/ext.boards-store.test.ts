// The boards' record: one file per board, all read once at start, written whole, a broken file kept, remove moves.
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { BOARD_ID_RE } from '../../app/shared/tether-url.ts'
import { openBoardsStore } from '../../extensions/boards/daemon/store.ts'
import { defaultFilter } from '../../extensions/boards/filter-rules.ts'
import { ARGS, BoardError, readBoard, VERB_ARGS }from '../../extensions/boards/schema.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))
const home = async (): Promise<string> => { const h = await mkdtemp(join(tmpdir(), 'tether-boards-store-')); homes.push(h); return h }
const open = (h: string, io = fsIo) => openBoardsStore({ io, home: h })

describe('boards store', () => {
  test('kn: the way a narrow kanban shows its columns; horizontal is the default and takes the field away; an old record reads as horizontal', async () => {
    const h = await home()
    const s = open(h)
    const b = await s.create({ name: 'Estreito' })
    assert.equal(b.kn, undefined, 'a new board writes nothing')
    const v = await s.set(b.id, { kn: 'vertical' })
    assert.equal(v.kn, 'vertical')
    assert.equal((await s.set(b.id, { kn: 'vertical' })).rev, v.rev, 'the same mode writes nothing')
    assert.equal((await s.set(b.id, { kn: 'tabs' })).kn, 'tabs')
    const back = await s.set(b.id, { kn: 'horizontal' })
    assert.equal('kn' in back, false, 'horizontal is the absence of the field')
    assert.equal(readBoard(await readFile(join(h, 'boards', `${b.id}.json`), 'utf8'), 'x').kn, undefined)
    assert.throws(() => ARGS.set.parse({ id: b.id, kn: 'stack' }))
  })
  test('look: compact cards are kept; expanded is the default and takes the field away', async () => {
    const h = await home()
    const s = open(h)
    const b = await s.create({ name: 'Cartões' })
    assert.equal(b.look, undefined, 'a new board writes nothing: expanded')
    assert.equal((await s.set(b.id, { look: 'expanded' })).rev, b.rev, 'the default asked of a default board writes nothing')
    const c = await s.set(b.id, { look: 'compact' })
    assert.equal(c.look, 'compact')
    assert.equal(readBoard(await readFile(join(h, 'boards', `${b.id}.json`), 'utf8'), 'x').look, 'compact')
    assert.equal((await s.set(b.id, { look: 'compact' })).rev, c.rev, 'the same look writes nothing')
    const back = await s.set(b.id, { look: 'expanded' })
    assert.equal('look' in back, false, 'expanded is the absence of the field')
    assert.equal(ARGS.set.safeParse({ id: b.id, look: 'compact' }).success, true)
    assert.equal(ARGS.set.safeParse({ id: b.id, look: 'tiny' }).success, false)
    assert.equal(VERB_ARGS.set.safeParse({ board: b.id, look: 'compact' }).success, false, 'the person\'s choice, not a verb\'s')
  })
  test('create: an id in the shape, the default filter, kanban, rev 1, a file', async () => {
    const h = await home()
    const s = open(h)
    const b = await s.create({ name: 'Minhas' })
    assert.match(b.id, BOARD_ID_RE)
    assert.deepEqual(b.filter, defaultFilter())
    assert.equal(b.view, 'kanban')
    assert.equal(b.rev, 1)
    assert.equal(b.created, b.updated)
    assert.deepEqual(readBoard(await readFile(join(h, 'boards', `${b.id}.json`), 'utf8'), 'x'), b)
    assert.deepEqual(s.list(), [b])
  })

  test('set keeps how the list groups and which groups are folded; a record from before has neither', async () => {
    const h = await home()
    const s = open(h)
    const b = await s.create({ name: 'A' })
    assert.equal(b.grp, undefined)
    assert.equal(b.fold, undefined)
    const c = await s.set(b.id, { view: 'list', grp: 'tag', fold: ['tag.guias'] })
    assert.deepEqual([c.view, c.grp, c.fold], ['list', 'tag', ['tag.guias']])
    assert.equal((await s.set(b.id, { grp: 'tag' })).rev, c.rev, 'the same grouping writes nothing')
    const d = await s.set(b.id, { filter: { me: 'any' } })
    assert.deepEqual([d.grp, d.fold], ['tag', ['tag.guias']], 'a change of the filter leaves how to look as it was')
    assert.deepEqual(readBoard(await readFile(join(h, 'boards', `${b.id}.json`), 'utf8'), 'x'), d)
    assert.throws(() => readBoard(JSON.stringify({ ...d, grp: 'mesa' }), 'x.json'), (e: BoardError) => e.code === 'broken-file' && e.message.includes('grp'))
  })

  test('set keeps the pinned desk and null takes it away; the order of the list is passing: set does not take it and a record that has one loads without it', async () => {
    const h = await home()
    const s = open(h)
    const b = await s.create({ name: 'A' })
    assert.deepEqual([(b as any).sort, b.pinDesk], [undefined, undefined])
    const c = await s.set(b.id, { view: 'list', pinDesk: 'd2' })
    assert.equal(c.pinDesk, 'd2')
    assert.equal((await s.set(b.id, { pinDesk: 'd2' })).rev, c.rev, 'the same desk writes nothing')
    const d = await s.set(b.id, { filter: { me: 'any' } })
    assert.equal(d.pinDesk, 'd2', 'a change of the filter leaves it as it was')
    const f = await s.set(b.id, { pinDesk: null })
    assert.equal('pinDesk' in f, false)
    assert.deepEqual(readBoard(await readFile(join(h, 'boards', `${b.id}.json`), 'utf8'), 'x'), f)
    assert.equal(ARGS.set.safeParse({ id: b.id, sort: { sort: 'owner', desc: true } }).success, false, 'a sort is not a field of the set request')
    const old = readBoard(JSON.stringify({ ...f, sort: { sort: 'owner', desc: true } }), 'x.json')
    assert.equal('sort' in old, false, 'an old record with a sort loads without it')
    assert.deepEqual(old, f)
  })

  test('set: rev and updated grow, a change that changes nothing writes nothing, the filter is replaced whole', async () => {
    const h = await home()
    let t = 1_000
    const s = openBoardsStore({ io: fsIo, home: h, now: () => new Date(Date.UTC(2026, 11, 12, 10, 0, 0) + (t += 1000)) })
    const b = await s.create({ name: 'A' })
    const heard: Array<[string, number | undefined]> = []
    s.onChange((id, board) => heard.push([id, board?.rev]))
    const c = await s.set(b.id, { name: 'B', view: 'list' })
    assert.equal(c.rev, 2)
    assert.equal(c.name, 'B')
    assert.equal(c.view, 'list')
    assert.ok(c.updated > b.updated)
    const same = await s.set(b.id, { name: 'B' })
    assert.equal(same.rev, 2, 'nothing changed: same rev')
    assert.equal(heard.length, 1, 'and no notice')
    const d = await s.set(b.id, { filter: { me: 'any' } })
    assert.deepEqual(d.filter, { me: 'any' })
    assert.equal(d.rev, 3)
    await assert.rejects(s.set('b_zzzzzzz', { name: 'x' }), (e: BoardError) => e.code === 'no-board')
  })

  test('a restart reads what was written, once, and the memory answers after that', async () => {
    const h = await home()
    const a = open(h)
    const one = await a.create({ name: 'Um', filter: { text: 'lentidão' } })
    const two = await a.create({ name: 'Dois' })
    await a.set(two.id, { view: 'panel' })
    let reads = 0
    const counting = { ...fsIo, readText: (p: string) => { reads++; return fsIo.readText(p) }, tryReadText: (p: string) => { reads++; return fsIo.tryReadText(p) } }
    const b = open(h, counting)
    await b.ready
    assert.equal(reads, 2, 'one read per file at start')
    assert.deepEqual(b.get(one.id), one)
    assert.equal(b.get(two.id)?.view, 'panel')
    reads = 0
    b.list(); b.get(one.id)
    assert.equal(reads, 0)
  })

  test('a board saved before "impedida" shows it when it showed both "planejando" and "andando"; any other choice, and who unticks it later, is respected', async () => {
    const h = await home()
    const dir = join(h, 'boards')
    await mkdir(dir, { recursive: true })
    const put = (id: string, filter: object): Promise<void> => writeFile(join(dir, `${id}.json`), JSON.stringify({ version: 1, id, name: id, view: 'kanban', filter, created: '2026-12-12T10:00:00.000Z', updated: '2026-12-12T10:00:00.000Z', rev: 1 }))
    const onDisk = async (id: string) => JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8'))
    await put('b_aaaaaaa', { mom: ['presenting', 'planning', 'doing'], text: 'x' })
    await put('b_bbbbbbb', { mom: ['planning', 'doing', 'presenting', 'suspended'] })
    await put('b_ccccccc', { mom: ['planning', 'doing'] })
    await put('b_ddddddd', { text: 'y' })
    await put('b_eeeeeee', { mom: ['planning', 'doing', 'presenting', 'closed'] })
    await put('b_fffffff', { mom: ['doing', 'presenting'] })
    await put('b_ggggggg', { mom: ['planning', 'presenting', 'closed', 'hibernated'] })
    const s = open(h)
    await s.ready
    const mom = (id: string) => s.get(id)!.filter.mom
    assert.deepEqual(s.get('b_aaaaaaa')!.filter, { mom: ['planning', 'impeded', 'doing', 'presenting'], text: 'x' })
    assert.deepEqual(mom('b_bbbbbbb'), ['planning', 'impeded', 'doing', 'presenting', 'suspended'])
    assert.deepEqual([mom('b_ccccccc'), mom('b_eeeeeee')], [['planning', 'impeded', 'doing'], ['planning', 'impeded', 'doing', 'presenting', 'closed']])
    assert.deepEqual([mom('b_ddddddd'), mom('b_fffffff'), mom('b_ggggggg')], [undefined, ['doing', 'presenting'], ['planning', 'presenting', 'closed', 'hibernated']])
    assert.equal((await onDisk('b_aaaaaaa')).moments, undefined, 'reading writes nothing')
    await s.set('b_aaaaaaa', { name: 'Novo nome' })
    const saved = await onDisk('b_aaaaaaa')
    assert.deepEqual([saved.moments, saved.filter.mom], [2, ['planning', 'impeded', 'doing', 'presenting']], 'the next change writes the mark')
    // Someone unticks "impedida": the same three names, now with the mark, stay as they are after a restart.
    await s.set('b_aaaaaaa', { filter: { mom: ['planning', 'doing', 'presenting'] } })
    const born = await s.create({ name: 'Nasce marcado', filter: { mom: ['planning', 'doing', 'presenting'] } })
    const again = open(h)
    await again.ready
    assert.deepEqual(again.get('b_aaaaaaa')!.filter.mom, ['planning', 'doing', 'presenting'])
    assert.deepEqual(again.get(born.id)!.filter.mom, ['planning', 'doing', 'presenting'])
  })

  test('a file that does not validate is kept: not listed, never written over, named with file and field', async () => {
    const h = await home()
    const a = open(h)
    const good = await a.create({ name: 'Boa' })
    const dir = join(h, 'boards')
    const bad = JSON.stringify({ version: 1, id: 'b_abcdefg', name: 'Ruim', view: 'cubo', filter: {}, created: '2026-12-12T10:00:00.000Z', updated: '2026-12-12T10:00:00.000Z', rev: 1 })
    await writeFile(join(dir, 'b_abcdefg.json'), bad)
    await writeFile(join(dir, 'b_hijklmn.json'), '{ not json')
    const b = open(h)
    await b.ready
    assert.deepEqual(b.list().map((x) => x.id), [good.id])
    const broken = b.broken()
    assert.equal(broken.length, 2)
    const view = broken.find((x) => x.id === 'b_abcdefg')!
    assert.ok(view.reason.includes('b_abcdefg.json'), view.reason)
    assert.ok(view.reason.includes('view'), view.reason)
    await assert.rejects(b.set('b_abcdefg', { name: 'X' }), (e: BoardError) => e.code === 'broken-file')
    await assert.rejects(b.remove('b_abcdefg'), (e: BoardError) => e.code === 'broken-file')
    assert.equal(await readFile(join(dir, 'b_abcdefg.json'), 'utf8'), bad, 'left as it was')
    const made = await b.create({ name: 'Nova' })
    assert.notEqual(made.id, 'b_abcdefg')
  })

  test('remove moves the file into .removed, never unlinks, and tells', async () => {
    const h = await home()
    const s = open(h)
    const b = await s.create({ name: 'A' })
    const heard: Array<[string, boolean]> = []
    s.onChange((id, board) => heard.push([id, board !== undefined]))
    await s.remove(b.id)
    assert.deepEqual(heard, [[b.id, false]])
    assert.equal(s.get(b.id), undefined)
    const dir = join(h, 'boards')
    assert.deepEqual((await readdir(dir)).filter((n) => n.endsWith('.json')), [])
    const kept = await readdir(join(dir, '.removed'))
    assert.equal(kept.length, 1)
    assert.ok(kept[0]!.startsWith(b.id))
    assert.deepEqual(readBoard(await readFile(join(dir, '.removed', kept[0]!), 'utf8'), 'x'), b)
    // and a restart does not bring it back
    const again = open(h)
    await again.ready
    assert.deepEqual(again.list(), [])
    await assert.rejects(s.remove(b.id), (e: BoardError) => e.code === 'no-board')
  })

  test('no boards folder is no boards', async () => {
    const h = await home()
    const s = open(h)
    await s.ready
    assert.deepEqual(s.list(), [])
    await mkdir(join(h, 'boards'), { recursive: true })
  })
})
