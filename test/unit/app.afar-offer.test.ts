// What a screen away from the PC offers (app/renderer/afar-offer.ts): the rule by id, the rows it takes out of a menu, and who
// reads it (the commands, a bar's rows, the empty desk's button). On the PC everything is offered.
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { listRule, offeredAfar, offeredRows, offers } from '../../app/renderer/afar-offer.ts'
import { CommandRegistry, type CommandContext } from '../../app/renderer/commands.ts'

const g = globalThis as { window?: unknown }
const before = g.window
const goAfar = (): void => { g.window = { tether: { afar: { load: () => undefined, save: () => {} } } } }
afterEach(() => { if (before === undefined) delete g.window; else g.window = before })

describe('afar: what is offered', () => {
  test('what needs the PC, and the acts on its desks, are not offered; what serves here is', () => {
    for (const id of ['browser.tabs', 'browser.desk', 'computer.control', 'explorer.files', 'explorer.open-folder', 'search.view', 'pane.open-folder', 'daemon.restart', 'app.update', 'app.quit-all', 'window.close', 'extensions.show', 'drawer.quick-terminal']) assert.equal(offeredAfar(id), false, id)
    for (const id of ['pane.new', 'pane.new-tab', 'pane.duplicate.pane.right', 'desk.new-before', 'desk.move-left', 'frame.new', 'remote.devices.show']) assert.equal(offeredAfar(id), false, id)
    for (const id of ['pane.move', 'pane.close', 'pane.rename', 'desk.new', 'desk.rename', 'desk.color', 'desk.close', 'desk.wake']) assert.equal(offeredAfar(id), true, id)
    for (const id of ['palette.show', 'pane.details', 'pane.copy-link', 'pane.mark-read', 'desk.next', 'desk.go.3', 'sessions.search', 'frame.toggle-maximize', 'issues.list', 'channels.status', 'theme.pick', 'explorer', 'pane.newer']) assert.equal(offeredAfar(id), true, id)
  })

  test('a row about an object goes by its action', () => {
    assert.equal(offeredAfar('desk.default:desk-3'), false)
    assert.equal(offeredAfar('desk.go:desk-3'), true)
  })

  test('an act is wired by taking its one line out of its list', () => {
    const acts = ['desk.new', 'desk.rename']
    assert.equal(listRule([['browser.*'], acts])('desk.rename'), true)
    assert.equal(listRule([['browser.*'], acts.filter(a => a !== 'desk.rename')])('desk.rename'), false)
  })

  test('on the PC everything is offered, and the rows are the same array', () => {
    assert.equal(offers('desk.new-before'), true)
    const rows = [{ id: 'desk.new-before' }]
    assert.equal(offeredRows(rows), rows)
    goAfar()
    assert.equal(offers('desk.new-before'), false)
    assert.deepEqual(offeredRows(rows), [])
  })
})

describe('afar: the rows of a menu', () => {
  const not = (...ids: string[]) => (id: string): boolean => !ids.includes(id)
  type R = 'sep' | { id?: string; sameAs?: string; heading?: string; children?: R[] }
  test('an emptied submenu, a bare heading and the separators around them go too', () => {
    const rows: R[] = [{ id: 'a' }, 'sep', { heading: 'Nova' }, { id: 'b' }, 'sep', { id: 'g', children: [{ id: 'b' }, 'sep', { id: 'c' }] }, 'sep', { id: 'd' }, 'sep', { id: 'c' }]
    assert.deepEqual(offeredRows(rows, not('b', 'c')), [{ id: 'a' }, 'sep', { id: 'd' }])
    assert.deepEqual(offeredRows(rows, not('b')), [{ id: 'a' }, 'sep', { id: 'g', children: [{ id: 'c' }] }, 'sep', { id: 'd' }, 'sep', { id: 'c' }])
    assert.deepEqual(offeredRows(rows, not('a', 'b', 'c', 'd')), [])
  })
  test('a row that stands for another action follows it; one with no id stays', () => {
    assert.deepEqual(offeredRows<R>([{ id: 'note.move', sameAs: 'pane.move' }, {}], not('pane.move')), [{}])
  })
})

describe('afar: who reads the rule', () => {
  const command = (id: string) => ({ id, title: id, group: 'x', run: () => { ran.push(id) } })
  let ran: string[] = []
  test('a command that is not offered is not listed, and neither its key nor its button runs it', async () => {
    ran = []
    const r = new CommandRegistry(() => ({}) as CommandContext)
    r.register(command('desk.new-before'), command('desk.next'))
    assert.deepEqual(r.available().map(c => c.id), ['desk.new-before', 'desk.next'])
    goAfar()
    assert.deepEqual(r.available().map(c => c.id), ['desk.next'])
    assert.equal(await r.run('desk.new-before', 'key'), 'unavailable')
    assert.equal(await r.run('desk.next', 'key'), 'ran')
    assert.deepEqual(ran, ['desk.next'])
  })
})
