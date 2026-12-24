// What an issue uses on the machine (extensions/issues/used-rules.ts): which paths a folder and a file may have, a folder covering
// what is inside it both ways, until when, and that only the issue's owner writes the list.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { IssueError } from '../../extensions/issues/rules.ts'
import { emptyItems, ItemsDoc, readArgs, readStored, type ArgsOf } from '../../extensions/issues/schema.ts'
import { applyUsed, covers, kindOfUsed, localPath, USED_LIMITS, type UsedResult } from '../../extensions/issues/used-rules.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const BIA = { by: 'b1', byName: 'bia', at: '2026-12-12T11:00:00.000Z' }
const GUGA = { by: 'user', byName: 'Guga', at: '2026-12-12T11:00:00.000Z' }
const ISSUE = { number: 7, owner: 'a1', ownerName: 'ana' }
const code = (c: string, ...words: RegExp[]) => (e: unknown): boolean => {
  assert.ok(e instanceof IssueError, String(e))
  assert.equal(e.code, c, e.message)
  for (const w of words) assert.match(e.message, w)
  return true
}
type Args = Omit<ArgsOf<'resource'>, 'issue'>
type One = Exclude<NonNullable<Args['add']>, readonly unknown[]>
const folder = (where: string, more: Partial<One> = {}): One => ({ what: 'pasta de teste', kind: 'folder', where, until: 'o fim do teste', ...more })
const file = (where: string, more: Partial<One> = {}): One => folder(where, { what: 'um log', kind: 'file', ...more })
/** p1 with p2 done and p3 to do. */
const plan = (): ItemsDoc => applyOutline(emptyItems(ANA), { outline: 'M\n  x a\n  b' }, ANA).doc
const run = (doc: ItemsDoc, args: Args, stamp = ANA, issue: Parameters<typeof applyUsed>[3] = ISSUE): UsedResult => {
  const was = JSON.stringify(doc)
  try { return applyUsed(doc, args, stamp, issue) } finally { assert.equal(JSON.stringify(doc), was, 'the given document is untouched') }
}
const link = (doc: ItemsDoc, ...add: One[]): ItemsDoc => run(doc, { add }).doc
const wheres = (doc: ItemsDoc): string[] => doc.used.map((u) => u.where)

describe('paths', () => {
  test('one path, one spelling', () => {
    assert.equal(localPath('c:\\Trabalho\\teste\\'), 'C:/Trabalho/teste')
    assert.equal(localPath(' C://a///b/ '), 'C:/a/b')
    assert.equal(localPath('C:/dois  espaços/x'), 'C:/dois  espaços/x', 'inner spaces are part of the name')
  })
  test('relative, network, device, a whole drive and names that are not exact are refused', () => {
    for (const p of ['a/b', './a', '../a', 'C:a', '/tmp/x', '\\\\casa\\x', '//casa/x', '\\\\?\\C:\\x', 'C:', 'C:/', 'C:\\\\', 'C:/a/..', 'C:/a/../b', 'C:/a/./b', 'C:/a./b', 'C:/a /b', 'C:/a/*', 'C:/a:s']) {
      assert.throws(() => localPath(p), code('bad-path', /where/), p)
    }
    assert.throws(() => localPath('  '), code('empty-text'))
    assert.throws(() => localPath(`C:/${'a'.repeat(USED_LIMITS.where)}`), code('long-text'))
  })
  test('a folder covers itself and what is inside, whatever the case; not a name that only begins the same', () => {
    assert.equal(covers('C:/a', 'C:/A/b/c'), true)
    assert.equal(covers('C:/a', 'C:/A'), true)
    assert.equal(covers('C:/a', 'C:/ab'), false)
    assert.equal(covers('C:/a/b', 'C:/a'), false)
  })
})

describe('linking', () => {
  test('an entry is whole, takes its id from the one counter and is read back the same', () => {
    const r = run(plan(), { add: folder('c:\\t\\x', { until: 'p3', why: 'provas' }) })
    assert.deepEqual(r.doc.used, [{ id: 'u4', text: 'pasta de teste', why: 'provas', at: ANA.at, by: 'a1', byName: 'ana', updated: ANA.at, updatedBy: 'a1', updatedByName: 'ana', kind: 'folder', where: 'C:/t/x', until: { milestone: 'p3' }, state: 'in-use' }])
    assert.deepEqual([r.doc.next, r.changed.map((i) => i.id), r.entries.map((e) => [e.act, e.text])], [5, ['u4'], [['use', 'vinculou u4 "pasta de teste" (pasta, C:/t/x)']]])
    assert.deepEqual(readStored(ItemsDoc, JSON.parse(JSON.stringify(r.doc)), 'items.json'), r.doc)
  })
  test('a file of before has none; an id repeated or past the counter is refused', () => {
    const { used: _u, ...old } = plan()
    assert.deepEqual(readStored(ItemsDoc, old, 'items.json').used, [])
    const doc = link(plan(), folder('C:/a'))
    assert.throws(() => readStored(ItemsDoc, { ...doc, used: [doc.used[0], doc.used[0]] }, 'items.json'), code('broken-file', /used\[1\]\.id/))
    assert.throws(() => readStored(ItemsDoc, { ...doc, next: 4 }, 'items.json'), code('broken-file', /contador next/))
  })
  test('inside a linked folder, or the same one, is refused naming it; the prefix trap is not inside', () => {
    const doc = link(plan(), folder('C:/a'))
    for (const add of [file('C:/A/b.log'), folder('c:\\a\\b'), file('C:/a')]) assert.throws(() => run(doc, { add }), code('already-used', /u4 "pasta de teste"/, /dentro da pasta C:\/a/))
    assert.throws(() => run(doc, { add: folder('C:\\A\\') }), code('already-used', /u4 "pasta de teste"/))
    assert.deepEqual(wheres(link(doc, folder('C:/ab'), file('C:/a.log'))), ['C:/a', 'C:/ab', 'C:/a.log'])
  })
  test('a folder takes in what it covers, and only that', () => {
    const doc = link(plan(), file('C:/A/b.log'), folder('C:/a/c'), folder('C:/ab'), { what: 'servidor', kind: 'process', where: 'C:/a/server', undo: 'parar', until: 'x' })
    const r = run(doc, { add: folder('C:/a') })
    assert.deepEqual(wheres(r.doc), ['C:/ab', 'C:/a/server', 'C:/a'])
    assert.deepEqual([r.removed, r.tookIn.map((t) => [t.id, t.into])], [['u4', 'u5'], [['u4', 'u8'], ['u5', 'u8']]])
    assert.match(r.entries[0]!.text, /saíram da lista: u4 "um log"; u5/)
    assert.equal(r.entries.length, 1)
  })
  test('within one call the folder also takes in what came before it, and refuses what comes after', () => {
    const r = run(plan(), { add: [file('C:/a/b'), folder('C:/a')] })
    assert.deepEqual([wheres(r.doc), r.removed, r.changed.map((i) => i.id), r.tookIn.length], [['C:/a'], [], ['u5'], 1])
    assert.throws(() => run(plan(), { add: [folder('C:/a'), file('C:/a/b')] }), code('already-used', /^add\[1\] "um log"/, /Nada foi vinculado/))
  })
  test('any kind goes in, trimmed and lower-cased; one that is no path needs its undo, and the same address twice is refused', () => {
    assert.deepEqual(['Pasta', ' ARQUIVO ', 'Container', 'constructor'].map(kindOfUsed), ['folder', 'file', 'container', 'constructor'])
    const db = { what: 'banco de teste', kind: 'Container', where: 'pg-teste', until: 'p3' }
    assert.throws(() => run(plan(), { add: db }), code('empty-text', /undo/))
    const doc = link(plan(), { ...db, undo: 'docker rm pg-teste' })
    assert.deepEqual([doc.used[0]!.kind, doc.used[0]!.undo], ['container', 'docker rm pg-teste'])
    assert.throws(() => run(doc, { add: { ...db, undo: 'x' } }), code('already-used', /u4 "banco de teste"/))
    assert.equal(link(doc, { ...db, kind: 'volume', undo: 'x' }).used.length, 2, 'another kind at the same address is another thing')
  })
  test("a secret's name is refused as a file", () => {
    for (const p of ['C:/a/.env', 'C:/a/.env.local', 'C:/a/server.pem']) assert.throws(() => run(plan(), { add: file(p) }), code('secret-file'), p)
  })
  test('until: a plan item that exists and is not done, or words', () => {
    assert.throws(() => run(plan(), { add: folder('C:/a', { until: 'p9' }) }), code('no-item', /p9/))
    assert.throws(() => run(plan(), { add: folder('C:/a', { until: 'p2' }) }), code('bad-state', /p2 "a" já está feito/))
    assert.throws(() => run(plan(), { add: folder('C:/a', { until: ' ' }) }), code('empty-text', /until/))
    assert.deepEqual(link(plan(), folder('C:/a', { until: 'p1' }), folder('C:/b', { until: 'a pessoa ver' })).used.map((u) => u.until), [{ milestone: 'p1' }, { words: 'a pessoa ver' }])
  })
  test('no more than the limit in use', () => {
    const many = Array.from({ length: USED_LIMITS.inUse }, (_, i) => file(`C:/x/${i}`))
    const doc = link(plan(), ...many)
    assert.throws(() => run(doc, { add: file('C:/y') }), code('too-many', /100/))
    assert.equal(link(doc, folder('C:/x')).used.length, 1, 'the folder that takes them in goes in')
  })
})

describe('who', () => {
  test('only the owner, by any act; no owner and a closed issue are refused', () => {
    const doc = link(plan(), folder('C:/a'))
    for (const args of [{ add: folder('C:/b') }, { ids: ['u4'], what: 'x' }, { ids: ['u4'], remove: true as const }]) {
      assert.throws(() => run(doc, args, BIA), code('not-owner', /dono da #7, ana/))
      assert.throws(() => run(doc, args, GUGA), code('not-owner', /dono da #7, ana/))
      assert.throws(() => run(doc, args, GUGA, { ...ISSUE, owner: 'user' }), code('not-owner'))
      assert.throws(() => run(doc, args, ANA, { number: 7 }), code('not-owner', /sem dono/))
      assert.throws(() => run(doc, args, ANA, { ...ISSUE, closedAt: ANA.at }), code('bad-state', /fechada/))
    }
  })
})

describe('changing and unlinking', () => {
  test('changes what is said; the same again changes nothing', () => {
    const doc = link(plan(), folder('C:/a'), folder('C:/b'))
    const r = run(doc, { ids: ['u4'], what: 'build', undo: 'apagar à mão', until: 'p3', where: 'C:/c' })
    assert.deepEqual([r.doc.used[0]!.text, r.doc.used[0]!.undo, r.doc.used[0]!.until, r.doc.used[0]!.where, r.entries.length], ['build', 'apagar à mão', { milestone: 'p3' }, 'C:/c', 1])
    assert.equal(run(r.doc, { ids: ['u4'], what: 'build', until: 'p3' }).doc, r.doc)
    assert.equal(run(r.doc, { ids: ['u4'], undo: '' }).doc.used[0]!.undo, undefined)
    assert.deepEqual(run(doc, { ids: ['u4', 'u5'], until: 'p1' }).changed.map((i) => i.id), ['u4', 'u5'])
  })
  test('a new address follows the same rules, itself apart', () => {
    const doc = link(plan(), folder('C:/a'), folder('C:/b/c'))
    assert.throws(() => run(doc, { ids: ['u5'], where: 'C:/a/x' }), code('already-used', /u4/))
    assert.equal(run(doc, { ids: ['u4'], where: 'C:/a/x' }).doc.used[0]!.where, 'C:/a/x')
    assert.deepEqual(run(doc, { ids: ['u4'], where: 'C:/b' }).removed, ['u5'])
  })
  test('unlinks from the list, all or none, and never what already ended', () => {
    const doc = link(plan(), folder('C:/a'), folder('C:/b'))
    const r = run(doc, { ids: ['u4'], remove: true })
    assert.deepEqual([wheres(r.doc), r.removed, r.entries[0]!.act], [['C:/b'], ['u4'], 'unuse'])
    assert.match(r.entries[0]!.text, /^tirou da lista/)
    assert.throws(() => run(doc, { ids: ['u4', 'u9'], remove: true }), code('no-item', /u9/))
    const ended = { ...doc, used: [{ ...doc.used[0]!, state: 'clean' as const }, doc.used[1]!] }
    assert.throws(() => run(ended, { ids: ['u4'], remove: true }), code('settled', /limpo/))
    assert.equal(link(ended, folder('C:/a')).used.length, 3, 'what ended holds no place')
  })
  test('what does not go together is refused', () => {
    const doc = link(plan(), folder('C:/a'), folder('C:/b'))
    for (const args of [{}, { ids: ['u4'] }, { add: folder('C:/c'), ids: ['u4'] }, { ids: ['u4'], remove: true as const, what: 'x' }, { ids: ['u4', 'u5'], what: 'x' }]) assert.throws(() => run(doc, args), code('bad-arg'))
  })
})

test('the arguments: a bad entry of a list is named by its place and field', () => {
  const issue = 1
  assert.throws(() => readArgs('resource', { issue, add: [folder('C:/a'), { what: 'x', kind: 'file', where: 'C:/b' }] }), code('bad-arg', /add\[1\]\.until: veio nada, esperado um texto/))
  assert.throws(() => readArgs('resource', { issue, add: { ...folder('C:/a'), undoo: 'x' } }), code('bad-arg', /"undoo" não existe aqui/))
  assert.throws(() => readArgs('resource', { issue, ids: ['p3'], remove: true }), code('bad-arg', /como u3/))
  assert.throws(() => readArgs('resource', { issue: {}, add: folder('C:/a') }), code('bad-arg', /o número, o id ou o link da issue/))
})
