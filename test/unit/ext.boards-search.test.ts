// The boards in the top bar's search (renderer/search.ts): the filter by name, the order, the cache and what opening does.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { defaultFilter } from '../../extensions/boards/filter-rules.ts'
import type { BoardView } from '../../extensions/boards/renderer/client.ts'
import { boardSearch, type SearchHost } from '../../extensions/boards/renderer/search.ts'

const rec = (id: string, name: string): BoardView => ({ id, name, view: 'kanban', filter: defaultFilter(), created: 'x', updated: 'y', rev: 1 })

class Host implements SearchHost {
  records: BoardView[] = [rec('b_1', 'Bugs da Ação'), rec('b_2', 'Perf'), rec('b_3', 'Ação de Bugs')]
  lists = 0
  followed: unknown[] = []
  client = {
    complete: false,
    boards: (): BoardView[] => this.records,
    list: async (): Promise<BoardView[]> => { this.lists++; this.client.complete = true; return this.records },
  }
  links: SearchHost['links'] = { follow: (link) => { this.followed.push(link) } }
}

describe('boards in the search', () => {
  test('making the source asks nothing', () => {
    const h = new Host()
    const s = boardSearch(h)
    assert.equal(h.lists, 0)
    assert.deepEqual([s.label, s.noun, s.remote], ['Quadros', 'quadro', true])
  })

  test('lists once while the cache is incomplete, then answers from it', async () => {
    const h = new Host()
    const s = boardSearch(h)
    await s.items('bugs')
    await s.items('perf')
    assert.equal(h.lists, 1)
  })

  test('every word in the name, accent and case folded; names that start with the text first; no create row', async () => {
    const h = new Host()
    const s = boardSearch(h)
    assert.deepEqual((await s.items('acao')).map((r) => r.id), ['b_3', 'b_1'])
    assert.deepEqual((await s.items('BUGS ação')).map((r) => r.id), ['b_1', 'b_3'])
    assert.deepEqual(await s.items('nada'), [])
  })

  test('a row: the name, the columns icon and the pane of the board, no detail', async () => {
    const h = new Host()
    assert.deepEqual(await boardSearch(h).items('perf'), [{ id: 'b_2', name: 'Perf', icon: 'columns', paneId: 'board:b_2' }])
  })

  test('opening follows the board link', () => {
    const h = new Host()
    boardSearch(h).open('b_2')
    assert.deepEqual(h.followed, [{ kind: 'board', id: 'b_2' }])
  })
})
