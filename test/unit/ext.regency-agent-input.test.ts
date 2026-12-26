// regency.create with an input (an agent's) and without one: the card's plan on the card's seams, with nothing brought to view.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { DeskTree } from '../../app/renderer/ext-api.ts'
import { withInput } from '../../extensions/command-input.ts'
import { createAct } from '../../extensions/regency/agent-create.ts'
import { CMD, manifest } from '../../extensions/regency/manifest.ts'
import type { CreateSeams } from '../../extensions/regency/renderer/create-run.ts'
import { assertDeclared, assertPersonsActsAreOfTheHouse, failureOf, resultOf, windowOf } from './window-commands.ts'

const desks = { desks: [
  { id: 'd1', name: 'Um', kind: 'queue', color: 'red', panes: [{ id: 'a1', title: 'Ana' }, { id: 'a2', title: 'Beto' }] },
  { id: 'd2', name: 'Dois', kind: 'queue', color: 'blue', asleep: true, panes: [] },
] } as unknown as DeskTree
const channels = [{ id: 'c1', name: 'geral' }] as never

function setup(o: { slotError?: string; joinRefuses?: string } = {}) {
  const w = windowOf(manifest)
  const calls: [string, unknown][] = []
  const boxes: unknown[] = []
  const calledIn: unknown[] = []
  const did = <T>(name: string, spec: unknown, answer: T): T => { calls.push([name, spec]); return answer }
  const seams: CreateSeams = {
    slot: async s => did('slot', s, o.slotError ? { error: o.slotError } : { paneId: 'p1', deskId: s.deskId }),
    item: async s => did('item', s, { paneId: 'n1', deskId: s.deskId }),
    desk: s => did('desk', s, 'dn'),
    tab: async s => did('tab', s, { ok: true as const, tabId: 't1' }),
    tabFor: async (agent, s) => did('tabFor', { agent, ...s }, { ok: true as const, tabId: 't2' }),
    tabPane: id => `web:${id}`,
    channel: async name => did('channel', name, { ok: true as const, id: 'cn' }),
    join: async (channel, agent) => did('join', [channel, agent], agent === o.joinRefuses ? { refusal: 'já saiu' } : { ok: true as const }),
    show: id => { calls.push(['show', id]) },
    give: async (kind, id, to) => did('give', [kind, id, to], undefined),
    move: (pane, desk) => did('move', [pane, desk], true),
    nameOf: id => id,
  }
  w.commands.registerCommand(CMD.create, withInput(createAct(call => { calledIn.push(call); return seams }, () => ({ desks, channels })), (_s, arg) => { boxes.push(arg) }))
  return { ...w, calls, boxes, calledIn }
}

test('regency.create: declared with every id it names; without an input, the card', () => {
  const s = setup()
  assertDeclared(s.info(CMD.create), { desk: 'desk', after: 'desk', joinChannel: 'channel', browserFor: 'pane', members: 'pane' }, 'house')
  assertPersonsActsAreOfTheHouse([s.info(CMD.create)])
  s.person(CMD.create)
  assert.deepEqual([s.calls, s.boxes], [[], [undefined]])
})

test('regency.create: each kind of thing is made behind, and its ids are answered', async () => {
  const cases: [Record<string, unknown>, unknown, [string, unknown][]][] = [
    [{ what: 'agent', kind: 'claude', profile: 'pf', desk: 'd1', folder: 'C:/p', name: 'Caio', joinChannel: 'c1' }, { desk: 'd1', pane: 'p1' },
      [['slot', { deskId: 'd1', kind: 'claude', cwd: 'C:\\p', profileId: 'pf', name: 'Caio', front: false }], ['join', ['c1', 'p1']]]],
    [{ what: 'terminal', newDesk: 'Nova', color: 'teal', after: 'd1', folder: 'C:/p' }, { desk: 'dn', pane: 'p1' },
      [['desk', { name: 'Nova', color: 'teal', after: 'd1' }], ['slot', { deskId: 'dn', kind: 'shell', cwd: 'C:\\p', name: 'Terminal 1', front: false }]]],
    [{ what: 'note', desk: 'd1', folder: 'C:/p' }, { desk: 'd1', pane: 'n1' }, [['item', { deskId: 'd1', itemId: 'note-new', cwd: 'C:\\p', front: false }]]],
    [{ what: 'browser', desk: 'd1', url: 'https://a.test' }, { desk: 'd1', pane: 'web:t1' }, [['tab', { deskId: 'd1', url: 'https://a.test' }]]],
    [{ what: 'browser', desk: 'd1', browserFor: 'a1' }, { desk: 'd1', pane: 'web:t2' }, [['tabFor', { agent: 'a1', deskId: 'd1' }]]],
    [{ what: 'channel', name: '#obra', members: ['a1', 'a2'] }, { channel: 'cn' }, [['channel', 'obra'], ['join', ['cn', 'a1']], ['join', ['cn', 'a2']]]],
    [{ what: 'desk', name: 'Só ela' }, { desk: 'dn' }, [['desk', { name: 'Só ela' }]]],
  ]
  for (const [input, made, calls] of cases) {
    const s = setup()
    assert.deepEqual(resultOf(await s.agent(CMD.create, input)), made, JSON.stringify(input))
    assert.deepEqual([s.calls, s.boxes, s.calledIn], [calls, [], ['c']])
  }
})

test('regency.create: an unknown target, a sleeping desk and a field that says nothing make nothing', async () => {
  const s = setup()
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ what: 'terminal', desk: 'zz', folder: 'C:/p' }, /mesa não existe/],
    [{ what: 'terminal', desk: 'd2', folder: 'C:/p' }, /desperte-a/],
    [{ what: 'desk', name: 'X', after: 'zz' }, /no desk "zz"/],
    [{ what: 'agent', kind: 'claude', desk: 'd1', folder: 'C:/p', joinChannel: 'zz' }, /canal não está mais aberto/],
    [{ what: 'browser', desk: 'd1', browserFor: 'zz' }, /no pane "zz"/],
    [{ what: 'channel', name: 'obra', members: ['a1', 'zz'] }, /no pane "zz"/],
    [{ what: 'channel', name: 'geral' }, /Já existe um canal/],
    [{ what: 'terminal', folder: 'C:/p' }, /one of "desk" and "newDesk"/],
    [{ what: 'terminal', desk: 'd1', color: 'red', folder: 'C:/p' }, /give "newDesk"/],
    [{ what: 'terminal', desk: 'd1' }, /"folder"/],
    [{ what: 'agent', desk: 'd1', folder: 'C:/p' }, /Escolha o agente/],
    [{ what: 'note', desk: 'd1', folder: 'C:/p', name: 'x' }, /"note" does not read name/],
  ]
  for (const [input, why] of refused) assert.match(failureOf(await s.agent(CMD.create, input)), why)
  assert.deepEqual([s.calls, s.boxes], [[], []])
})

test('regency.create: a plan that stops half way says what stayed; a refused member is a warning', async () => {
  const s = setup({ slotError: 'a pasta não existe' })
  assert.match(failureOf(await s.agent(CMD.create, { what: 'terminal', newDesk: 'Nova', folder: 'C:/p' })), /a pasta não existe.*"desk":"dn"/)
  const w = resultOf(await setup({ joinRefuses: 'a2' }).agent(CMD.create, { what: 'channel', name: 'obra', members: ['a1', 'a2'] })) as { warnings: string[] }
  assert.match(w.warnings.join(), /a2 \(já saiu\)/)
})
