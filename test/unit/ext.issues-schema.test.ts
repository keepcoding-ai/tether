// The shapes of an issue (extensions/issues/schema.ts): what the disk gives back whole, and the refusals that say which file or
// argument, which field, what was seen and what to do.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { manifest } from '../../extensions/issues/manifest.ts'
import { applyItem, askQuestion } from '../../extensions/issues/item-rules.ts'
import { applyOutline } from '../../extensions/issues/outline-rules.ts'
import { IssueError, openIssue } from '../../extensions/issues/rules.ts'
import { ActivityEntry, emptyItems, IndexEntry, IssueEvent, issueFrontMatter, ItemsDoc, readArgs, readIssue, readStored, readStoredJson } from '../../extensions/issues/schema.ts'

const ANA = { by: 'a1', byName: 'ana', at: '2026-12-12T10:00:00.000Z' }
const FILE = 'issues/i_ab12cd3/items.json'
const code = (c: string, ...words: RegExp[]) => (e: unknown): boolean => {
  assert.ok(e instanceof IssueError)
  assert.equal(e.code, c)
  for (const w of words) assert.match(e.message, w)
  return true
}
/** M(p1) with a(p2) and b(p3), N(p4), and a question q5; as JSON gives it. */
const good = (): ItemsDoc => {
  const { doc } = applyOutline(emptyItems(ANA), { outline: 'M\n  x a | w\n  b\nN' }, ANA)
  return JSON.parse(JSON.stringify(askQuestion(doc, { question: 'q?' }, ANA).doc)) as ItemsDoc
}

describe('items.json', () => {
  test('what an act writes is read back the same', () => {
    assert.deepEqual(readStoredJson(ItemsDoc, JSON.stringify(good()), FILE), good())
  })

  test('a broken file is refused: file, field, value seen, what fits and that nothing was written over it', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const broken = (change: (d: any) => void, words: RegExp): void => {
      const doc = good()
      change(doc)
      assert.throws(() => readStored(ItemsDoc, doc, FILE), code('broken-file', /items\.json/, /nada foi gravado por cima/, /Corrija esse campo/, words))
    }
    broken((d) => { d.plan[1].state = 'feito' }, /plan\[1\]\.state: veio "feito", esperado um destes: planned, doing, blocked, done, parked/)
    broken((d) => { delete d.plan[0].text }, /plan\[0\]\.text: veio nada, esperado um texto/)
    broken((d) => { d.rev = '3' }, /rev: veio "3", esperado um número/)
    broken((d) => { d.version = 2 }, /version: veio 2, esperado 1/)
    broken((d) => { d.updated = 'ontem' }, /updated: veio "ontem", esperado uma data com hora/)
    broken((d) => { d.plan[0].sttate = 'x' }, /plan\[0\]: "sttate" não existe aqui/)
    broken((d) => { d.questions[0].id = 'p9' }, /questions\[0\]\.id: veio "p9", esperado id de item, como q3/)
    broken((d) => { d.plan[3].id = 'p1' }, /plan\[3\]\.id: veio "p1", esperado um id que nenhum outro/)
    broken((d) => { d.next = 3 }, /menor que o contador next \(3\)/)
    broken((d) => { d.plan[1].parent = 'p4' }, /plan\[1\]\.parent: veio "p4", esperado o id de um item que venha antes/)
    broken((d) => { d.plan.push({ ...d.plan[2], id: 'p6' }); d.next = 7 }, /plan\[4\]\.parent: veio "p1"/)
    broken((d) => { for (const i of d.plan) i.state = 1 }, /e mais 1/)
    assert.throws(() => readStoredJson(ItemsDoc, '{"version": 1,', FILE), code('broken-file', /items\.json não é um JSON válido/, /cópia boa/))
    assert.throws(() => readStored(ItemsDoc, [], FILE), code('broken-file', /o conteúdo: veio \[\], esperado um objeto/))
  })
})

describe('ISSUE.md', () => {
  const FRONT = 'issues/i_ab12cd3/ISSUE.md'
  const { issue } = openIssue({ id: 'i_ab12cd3', number: 12, title: 'Deploy', person: { id: 'user', name: 'Guga' }, tags: ['a', 'b'] }, ANA)

  test('the front matter is flat text, goes and comes back, and keeps the keys it does not know', () => {
    const full = { ...issue, channel: 'c1', closedAt: ANA.at, closedBy: 'a1', closedByName: 'ana', pause: { kind: 'suspended' as const, reason: 'espera: o deploy', back: { issue: 'i_zz12cd3', date: '2026-12-20', phrase: 'depois do feriado' }, by: 'a1', byName: 'ana', at: ANA.at, batch: 'b_0a1b2c3d' }, extra: { minha_chave: 'v', lista: ['x'] } }
    const meta = issueFrontMatter(full)
    assert.deepEqual([meta.number, meta.owner_name, meta.opened_by, meta.closed, meta.closed_by, meta.minha_chave], ['12', 'ana', 'a1', ANA.at, 'a1', 'v'])
    assert.deepEqual(readIssue(meta, FRONT), full)
    assert.deepEqual(readIssue(issueFrontMatter(issue), FRONT), issue)
  })

  test('the tie time goes and comes back as channel_at; a file or an index entry without it still reads', () => {
    const tied = { ...issue, channel: 'c1', channelAt: ANA.at }
    const meta = issueFrontMatter(tied)
    assert.equal(meta.channel_at, ANA.at)
    assert.deepEqual(readIssue(meta, FRONT), tied)
    const { channel_at: _at, ...old } = meta
    assert.equal(readIssue(old, FRONT).channelAt, undefined)
    const entry = {
      id: issue.id, number: 12, title: 'Deploy', stage: 'planning', to: 'user', toName: 'Guga', openedBy: 'a1', openedByName: 'ana', tags: [], channel: 'c1', created: ANA.at, updated: ANA.at,
      withYou: 0, questions: 0, delivered: 0, approved: 0, deliverables: 0, counts: { planned: 0, doing: 0, blocked: 0, done: 0, parked: 0 }, mtimes: { issue: 1, items: 1 },
    }
    assert.equal(IndexEntry.parse(entry).channelAt, undefined)
    assert.equal(IndexEntry.parse({ ...entry, channelAt: ANA.at }).channelAt, ANA.at)
    assert.throws(() => readIssue({ ...meta, channel_at: 'ontem' }, FRONT), code('broken-file', /channel_at: veio "ontem"/))
  })

  test('a file without who made the last change still reads', () => {
    const { updated_by: _by, updated_by_name: _name, ...old } = issueFrontMatter(issue)
    const r = readIssue(old, FRONT)
    assert.deepEqual([r.updatedBy, r.updatedByName, r.updated], [undefined, undefined, ANA.at])
  })

  test('written by hand: empty is absent, one tag may be plain text, a missing name is the id', () => {
    const r = readIssue({ ...issueFrontMatter(issue), owner: '', owner_name: '', tags: 'só uma', to_name: '' }, FRONT)
    assert.deepEqual([r.owner, r.tags, r.toName], [undefined, ['só uma'], 'user'])
  })

  test('a broken value is refused by the name of the key in the file', () => {
    const broken = (over: Record<string, string>, words: RegExp): void =>
      assert.throws(() => readIssue({ ...issueFrontMatter(issue), ...over }, FRONT), code('broken-file', /ISSUE\.md/, words))
    broken({ opened_by: '', opened_by_name: 'x' }, /opened_by: veio nada/)
    broken({ pause: 'dormindo', pause_by: 'a1', pause_at: ANA.at }, /pause: veio "dormindo", esperado um destes: suspended, hibernated/)
    broken({ number: 'doze' }, /number: veio "doze", esperado um número/)
  })
})

describe('arguments', () => {
  test('a good call passes; a bad one names the verb, the argument, the value and what the verb takes', () => {
    assert.deepEqual(readArgs('plan', { issue: 12, outline: 'a' }), { issue: 12, outline: 'a' })
    assert.deepEqual(readArgs('list', undefined), {})
    assert.throws(() => readArgs('item', { issue: '#1', ids: ['p1'], state: 'feito' }), code('bad-arg', /^item: state: veio "feito", esperado um destes/, /Argumentos de item: issue, ids, state/))
    assert.throws(() => readArgs('approve', { issue: 1, items: [] }), code('bad-arg', /items: veio \[\], esperado uma lista com ao menos um/))
    assert.throws(() => readArgs('approve', { issue: 1, items: ['d1', '3'] }), code('bad-arg', /items\[1\]: veio "3", esperado id de item/))
    assert.throws(() => readArgs('close', { issue: true }), code('bad-arg', /issue: veio true, esperado o número, o id ou o link/))
    assert.throws(() => readArgs('ask', { issue: 1 }), code('bad-arg', /question: veio nada, esperado um texto/))
    assert.throws(() => readArgs('set', { issue: 1, titulo: 'x' }), code('bad-arg', /"titulo" não existe aqui/))
    assert.throws(() => readArgs('list', { limit: 900 }), code('bad-arg', /limit: veio 900, esperado no máximo 200/))
  })
})

test('an act fits the event and the activity, and a change of one item does not carry the plan', () => {
  const r = applyItem(good(), { ids: ['p2'], state: 'doing' }, ANA)
  const event = { id: 'i_ab12cd3', rev: r.doc.rev, items: r.changed, removed: r.removed }
  assert.deepEqual(IssueEvent.parse(event), event)
  assert.equal(event.items.length, 1)
  for (const e of r.entries) assert.deepEqual(ActivityEntry.strict().parse(e), e)
})

test('the manifest keeps its permanent names', () => {
  const [pane] = manifest.contributes!.paneTypes!
  assert.deepEqual(
    [manifest.id, manifest.displayName, manifest.requires, pane!.idPrefix, pane!.id, pane!.component, pane!.tabComponent],
    ['issues', 'Issues', ['channels'], 'issue:', 'issues-issue', 'issues-issue', 'issues-issue-tab'],
  )
})
