// The `+` of the boards (renderer/chooser.ts): rows and order, creating with the typed name or asking it, opening (reveal or
// pane options), the daemon's refusal. The chooser's own feed and row filter are the app's real ones.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ChooserPlace } from '../../app/renderer/ext-api.ts'
import { defaultFilter, type Filter } from '../../extensions/boards/filter-rules.ts'
import { FAILED_ID, NEW_ID, boardChooser, boardRow, createRow, paneOptionsOf, typedOf, type ChooserHost } from '../../extensions/boards/renderer/chooser.ts'
import type { BoardView } from '../../extensions/boards/renderer/client.ts'

const rec = (id: string, name: string, filter = defaultFilter()): BoardView => ({ id, name, view: 'kanban', filter, created: 'x', updated: 'y', rev: 1 })

class Host implements ChooserHost {
  list: BoardView[] = [rec('b_aaaaaaa', 'Perf'), rec('b_bbbbbbb', 'Dela', { me: 'any' })]
  fail: Error | undefined
  created: unknown[] = []
  open = new Set<string>()
  revealed: string[] = []
  answer: string | undefined = 'Um nome'
  async boards(): Promise<BoardView[]> { if (this.fail) throw this.fail; return this.list }
  seen: ChooserPlace[] = []
  inDeskAnswer = false
  inDesk(p: ChooserPlace): boolean { this.seen.push(p); return this.inDeskAnswer }
  async create(args: { name: string; filter: Filter }): Promise<BoardView> {
    this.created.push(args)
    if (this.fail) throw this.fail
    return rec('b_newnewn', args.name)
  }
  async ask(): Promise<string | undefined> { return this.answer }
  reveal(id: string): boolean { if (!this.open.has(id)) return false; this.revealed.push(id); return true }
  names(slot: string): string { return slot }
  deskList = [{ id: 'desk-1', name: 'Site' }]
  desks(): { id: string; name: string }[] { return this.deskList }
}
const place = { cwd: '' }

describe('rows', () => {
  test('with text: "Criar quadro: <typed>" is primary and first; without: "Novo quadro…"; then the boards with their sentence as hint', async () => {
    const h = new Host()
    const src = boardChooser(h, () => undefined)
    const typed = [...(await src.items('  mesa   nova '))]
    assert.equal(typed[0]!.name, 'Criar quadro: mesa nova')
    assert.equal(typed[0]!.primary, true)
    assert.equal(typed[0]!.id, `${NEW_ID}:mesa nova`)
    const bare = [...(await src.items(undefined))]
    assert.equal(bare[0]!.name, 'Novo quadro…')
    assert.ok(!bare[0]!.primary)
    assert.deepEqual(bare.slice(1).map((r) => [r.name, r.hint]), [['Perf', 'em aberto'], ['Dela', 'que esperam por você']])
    assert.equal(typedOf('  a  b '), 'a b')
    assert.equal(createRow('').id, NEW_ID)
    assert.equal(boardRow(rec('b_aaaaaaa', 'X'), (s) => s).icon, 'columns')
  })
  test('a desk of the filter goes by its name; one of another machine says why it is not here, or that two have the name', async () => {
    const h = new Host()
    h.list = [{ ...rec('b_aaaaaaa', 'Perf'), filter: { desk: ['desk-1', 'fora:Loja'] } }]
    const hint = async (): Promise<string | undefined> => [...(await boardChooser(h, () => undefined).items(undefined))][1]!.hint
    assert.equal(await hint(), 'da mesa Site ou da mesa Loja, não existe nesta máquina')
    h.deskList = [...h.deskList, { id: 'desk-2', name: 'Loja' }, { id: 'desk-3', name: 'Loja' }]
    assert.equal(await hint(), 'da mesa Site ou da mesa Loja, há mais de uma mesa Loja nesta máquina')
  })
  test('the daemon away: the row to create stays, and a row says why', async () => {
    const h = new Host()
    h.fail = new Error('sem conexão')
    const src = boardChooser(h, () => undefined)
    const rows = [...(await src.items('x'))]
    assert.equal(rows[0]!.name, 'Criar quadro: x')
    assert.equal(rows[1]!.id, FAILED_ID)
    const r = await src.open!(FAILED_ID, place)
    assert.ok(r && 'error' in r && /sem conexão/.test(r.error))
  })
})

describe('opening', () => {
  test('a typed name creates with the default filter and opens the pane of the new board', async () => {
    const h = new Host()
    const r = await boardChooser(h, () => undefined).open!(`${NEW_ID}:Meu`, place)
    assert.deepEqual(h.created, [{ name: 'Meu', filter: defaultFilter() }], 'outside a desk: em aberto')
    assert.ok(r && 'options' in r && r.options.id === 'board:b_newnewn' && r.options.title === 'Meu')
  })
  test('born in a desk: "desta mesa" and nothing else; the place the + was opened at is what the host judges', async () => {
    const h = new Host()
    h.inDeskAnswer = true
    const here: ChooserPlace = { reference: 'pad-1', deskId: 'd_1', cwd: '' }
    await boardChooser(h, () => undefined).open!(`${NEW_ID}:Meu`, here)
    assert.deepEqual(h.created, [{ name: 'Meu', filter: { desk: ['here'] } }])
    assert.deepEqual(h.seen, [here])
    h.answer = 'Pedido'
    await boardChooser(h, () => undefined).open!(NEW_ID, here)
    assert.deepEqual(h.created[1], { name: 'Pedido', filter: { desk: ['here'] } }, 'the asked name takes the same rule')
  })
  test('the create row\'s words are true in a desk and out of one', async () => {
    const rows = [createRow(''), createRow('x')]
    for (const r of rows) assert.ok(/desta mesa/.test(r.hint ?? '') && /fora de uma mesa, com as em aberto/.test(r.hint ?? ''), r.hint)
    assert.ok(!/está em aberto/.test(rows[0]!.hint ?? ''))
  })
  test('"Novo quadro…" asks the name; cancelling creates nothing; a refusal says nothing was made', async () => {
    const h = new Host()
    const src = boardChooser(h, () => undefined)
    h.answer = undefined
    assert.equal(await src.open!(NEW_ID, place), undefined)
    assert.equal(h.created.length, 0)
    h.answer = 'Novo'
    await src.open!(NEW_ID, place)
    assert.equal(h.created.length, 1)
    h.fail = new Error('nome inválido')
    const r = await src.open!(NEW_ID, place)
    assert.ok(r && 'error' in r && /Nada foi criado/.test(r.error))
  })
  test('an open board is revealed; a closed one gives its pane options', async () => {
    const h = new Host()
    h.open.add('b_aaaaaaa')
    const src = boardChooser(h, (id) => (id === 'b_bbbbbbb' ? 'Dela' : undefined))
    assert.deepEqual(await src.open!('b_aaaaaaa', place), { done: true })
    assert.deepEqual(h.revealed, ['b_aaaaaaa'])
    const r = await src.open!('b_bbbbbbb', place)
    assert.deepEqual(r && 'options' in r ? r.options : undefined, paneOptionsOf('b_bbbbbbb', 'Dela'))
    assert.equal(paneOptionsOf('b_x', undefined).title, 'Quadro')
  })
})
