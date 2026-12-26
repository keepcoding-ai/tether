// The issues in the top bar's search (renderer/search.ts): what is asked of the daemon, the order, the rows and what opening does.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { IssueListPage, ListArgs } from '../../extensions/issues/renderer/client.ts'
import { ROWS_MAX } from '../../extensions/issues/renderer/chooser.ts'
import { issueSearch, type SearchHost } from '../../extensions/issues/renderer/search.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { ISSUE_REQUESTS } from '../../extensions/issues/daemon/requests.ts'
import { ARGS, readArgs } from '../../extensions/issues/schema.ts'
import { Scene } from './issues-screen-fixture.ts'

const base = new Scene('a').document().summary
const sum = (id: string, number: number, title: string, over: Partial<Summary> = {}): Summary => ({ ...base, id, number, title, stage: 'doing', ...over })

class Host implements SearchHost {
  lists: ListArgs[] = []
  numbers: number[] = []
  followed: unknown[] = []
  /** What the daemon answers the text with: already matched, newest first. */
  open: Summary[] = []
  byNo = new Map<number, Summary>()
  twins: Summary[] = []
  failNumber: Error | undefined
  async list(args: ListArgs): Promise<IssueListPage> {
    this.lists.push(args)
    return { issues: this.open, total: this.open.length, counts: { planning: 0, impeded: 0, doing: 0, presenting: 0, closed: 0 }, broken: 0 }
  }
  async byNumber(n: number): Promise<readonly Summary[]> {
    this.numbers.push(n)
    if (this.failNumber) throw this.failNumber
    const one = this.byNo.get(n)
    return one ? [one] : this.twins
  }
  links: SearchHost['links'] = { follow: (link) => { this.followed.push(link) } }
  now(): number { return Date.parse('2026-12-12T12:00:00Z') }
}

const ids = async (h: Host, q: string): Promise<string[]> => (await issueSearch(h).items(q)).map((r) => r.id)

describe('what is asked', () => {
  test('making the source asks nothing', () => {
    const h = new Host()
    const s = issueSearch(h)
    assert.deepEqual([h.lists.length, h.numbers.length], [0, 0])
    assert.deepEqual([s.label, s.noun, s.remote], ['Issues', 'issue', true])
  })

  test('a title asks one list, of the open ones only, and reads no number', async () => {
    const h = new Host()
    await ids(h, 'loja')
    assert.deepEqual(h.lists, [{ text: 'loja', open_only: true, limit: 2 * ROWS_MAX }])
    assert.deepEqual(h.numbers, [])
  })

  test('a number is also read by itself, with or without "#", still with one list', async () => {
    const h = new Host()
    await ids(h, '129')
    await ids(h, '#129')
    assert.deepEqual(h.numbers, [129, 129])
    assert.equal(h.lists.length, 2)
  })
})

describe('order and rows', () => {
  test('titles that start with the text, then with every word, then the others; the daemon order inside each; accents folded', async () => {
    const h = new Host()
    h.open = [
      sum('i_owner', 1, 'Outra coisa'),
      sum('i_words1', 2, 'Loja em ação'),
      sum('i_start1', 3, 'Ação na loja nova'),
      sum('i_words2', 4, 'A loja e a ação'),
      sum('i_start2', 5, 'Acao na loja'),
    ]
    assert.deepEqual(await ids(h, 'acao'), ['i_start1', 'i_start2', 'i_words1', 'i_words2', 'i_owner'])
    assert.deepEqual(await ids(h, 'loja acao'), ['i_words1', 'i_start1', 'i_words2', 'i_start2', 'i_owner'])
  })

  test('the number finds a closed and a hibernated issue, first and only once', async () => {
    const h = new Host()
    const closed = sum('i_closed', 7, 'Velha', { stage: 'closed' })
    const asleep = sum('i_asleep', 8, 'Dorme', { pause: { kind: 'hibernated', at: '2026-12-10T12:00:00Z', by: 'a1', byName: 'ana', seen: true } })
    h.byNo.set(7, closed).set(8, asleep)
    h.open = [sum('i_1', 1, 'passo 7'), closed]
    assert.deepEqual(await ids(h, '#7'), ['i_closed', 'i_1'])
    h.open = []
    const [row] = await issueSearch(h).items('8')
    assert.equal(row!.id, 'i_asleep')
    assert.match(row!.detail!, /hibernada/)
  })

  test('a number of two issues: both, first, told apart by the state and when each was created', async () => {
    const h = new Host()
    h.twins = [sum('i_a', 16, 'De cá', { created: '2026-12-11T10:15:00.000Z' }), sum('i_b', 16, 'De lá', { stage: 'closed', created: '2026-12-12T09:00:00.000Z' })]
    h.open = [sum('i_1', 1, 'passo 16'), h.twins[0]!]
    const rows = await issueSearch(h).items('#16')
    assert.deepEqual(rows.map((r) => r.id), ['i_a', 'i_b', 'i_1'])
    assert.match(rows[0]!.detail!, /^andando · criada ontem, \d\d:15$/)
    assert.match(rows[1]!.detail!, /^encerrada · criada hoje, \d\d:00$/)
    assert.equal(rows[2]!.detail, 'andando')
  })

  test('a number that fails to be read takes nothing from the list', async () => {
    const h = new Host()
    h.failNumber = new Error('broken-file')
    h.open = [sum('i_1', 1, 'passo 7')]
    assert.deepEqual(await ids(h, '7'), ['i_1'])
  })

  test('a row: number and title, the flag, the stage as detail, the pane of the issue; no other rows', async () => {
    const h = new Host()
    h.open = [sum('i_1', 16, 'Trocar ícone')]
    assert.deepEqual(await issueSearch(h).items('trocar'), [{ id: 'i_1', name: '#16 Trocar ícone', icon: 'flag', detail: 'andando', paneId: 'issue:i_1' }])
    h.open = []
    assert.deepEqual(await issueSearch(h).items('nada'), [])
  })

  test('opening follows the issue link', () => {
    const h = new Host()
    issueSearch(h).open('i_1')
    assert.deepEqual(h.followed, [{ kind: 'issue', id: 'i_1' }])
  })
})

describe('open_only is the app\'s alone', () => {
  test('the request hands it to the store; the schema the agents\' tool shows does not have it and refuses it', async () => {
    const asked: unknown[] = []
    const ctx = { store: { list: async (q: unknown) => { asked.push(q); return {} } } }
    const list = Object.fromEntries(ISSUE_REQUESTS).list!
    await list(ctx as never, { id: 'user', name: 'Guga' }, { text: 'x', open_only: true })
    await list(ctx as never, { id: 'user', name: 'Guga' }, { text: 'x' })
    assert.deepEqual(asked, [{ text: 'x', open_only: true }, { text: 'x' }])
    assert.ok(!('open_only' in ARGS.list.shape))
    assert.throws(() => readArgs('list', { open_only: true }), /open_only/)
    asked.length = 0
    await list(ctx as never, { id: 'user', name: 'Guga' }, { number: 16, closed: true })
    assert.deepEqual(asked, [{ closed: true, number: 16 }], 'the number too')
    assert.throws(() => readArgs('list', { number: 16 }), /number/)
  })
})
