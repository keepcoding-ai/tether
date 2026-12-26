// keybindings.record with an input (an agent's) and without one: the shortcut is written as the recording dialog writes it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatKeys, KeyTable, parseKeys, WHERE_ALL, type Keybinding } from '../../app/renderer/shortcuts.ts'
import { withInput } from '../../extensions/command-input.ts'
import { recordAct } from '../../extensions/keybindings-screen/agent-acts.ts'
import { manifest } from '../../extensions/keybindings-screen/manifest.ts'
import { RECORD_WHERE } from '../../extensions/keybindings-screen/record-input.ts'
import { manifest as quickOpen } from '../../extensions/quick-open/manifest.ts'
import { assertDeclared, assertPersonsActsAreOfTheHouse, failureOf, resultOf, windowOf } from './window-commands.ts'

const ID = 'keybindings.record'
const bind = (command: string, keys: string, where: Keybinding['where'] = ['window', 'terminal', 'note']): Keybinding => ({ keys: parseKeys(keys)!, command, where, source: 'user' })

function setup(o: { error?: string; writeFails?: string } = {}) {
  const w = windowOf(manifest)
  let table = new KeyTable([bind('a.one', 'ctrl+alt+1'), bind('b.two', 'ctrl+alt+2'), bind('b.two', 'ctrl+alt+3'), bind('c.chord', 'ctrl+alt+k ctrl+s')])
  const written: Keybinding[][] = []
  const boxes: unknown[] = []
  const act = recordAct({
    keybindings: {
      commands: () => ['a.one', 'b.two', 'c.chord', 'd.none'].map(id => ({ id, title: id })), table: () => table,
      file: () => ({ path: 'x', warnings: [], ...(o.error ? { error: { message: o.error } } : {}) }),
    },
    change: async b => { table = new KeyTable(b); written.push(b); return o.writeFails ? { ok: false, message: o.writeFails } : { ok: true } },
  })
  w.commands.registerCommand(ID, withInput(act, () => { boxes.push('capture') }))
  const keysOf = (id: string): string[] => table.bindingsOf(id).map(b => formatKeys(b.keys))
  return { ...w, written, boxes, keysOf, table: () => table }
}

test('keybindings.record: declared, of the house; without an input, the box that waits for the keys', () => {
  const s = setup()
  assertDeclared(s.info(ID), undefined, 'house')
  assertPersonsActsAreOfTheHouse([s.info(ID)])
  assert.deepEqual([...RECORD_WHERE], [...WHERE_ALL])
  s.person(ID)
  assert.deepEqual([s.written.length, s.boxes], [0, ['capture']])
})

test('keybindings.record: adds a shortcut, or replaces the one named, with no key captured', async () => {
  const s = setup()
  assert.deepEqual(resultOf(await s.agent(ID, { command: 'command.d.none', keys: 'ctrl+shift+9' })), { command: 'd.none', keys: 'ctrl+shift+9', where: ['window', 'terminal', 'note'] })
  assert.deepEqual(s.keysOf('d.none'), ['ctrl+shift+9'])
  await s.agent(ID, { command: 'b.two', keys: 'ctrl+alt+8', where: ['window'], replaces: 'ctrl+alt+2' })
  assert.deepEqual(s.keysOf('b.two').sort(), ['ctrl+alt+3', 'ctrl+alt+8'])
  assert.deepEqual(s.table().bindingsOf('b.two').find(b => formatKeys(b.keys) === 'ctrl+alt+8')!.where, ['window'])
  assert.deepEqual([s.keysOf('a.one'), s.written.length, s.boxes], [['ctrl+alt+1'], 2, []])
})

test('keybindings.record: keys in use are taken only with `takeOver`; a chord they start is told', async () => {
  const s = setup()
  assert.match(failureOf(await s.agent(ID, { command: 'd.none', keys: 'ctrl+alt+1' })), /is of a\.one/)
  assert.equal(s.written.length, 0)
  assert.deepEqual((resultOf(await s.agent(ID, { command: 'd.none', keys: 'ctrl+alt+1', takeOver: true })) as { takenFrom: string[] }).takenFrom, ['a.one'])
  assert.deepEqual([s.keysOf('a.one'), s.keysOf('d.none')], [[], ['ctrl+alt+1']])
  assert.match((resultOf(await s.agent(ID, { command: 'a.one', keys: 'ctrl+alt+k' })) as { warning: string }).warning, /c\.chord/)
})

test('keybindings.record: an unknown command or shortcut, unreadable keys and a broken file write nothing', async () => {
  const s = setup()
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ command: 'zz', keys: 'ctrl+alt+9' }, /no command "zz"/],
    [{ command: 'a.one', keys: 'ctrl+wat' }, /"keys" is one key/],
    [{ command: 'a.one', keys: 'x' }, /needs Ctrl or Alt/],
    [{ command: 'a.one', keys: 'ctrl+k escape' }, /Esc alone/],
    [{ command: 'a.one', keys: 'ctrl+alt+9', replaces: 'ctrl+alt+7' }, /no shortcut "ctrl\+alt\+7"; it has: ctrl\+alt\+1/],
    [{ command: 'b.two', keys: 'ctrl+alt+3' }, /already/],
  ]
  for (const [input, why] of refused) assert.match(failureOf(await s.agent(ID, input)), why)
  assert.equal(s.written.length, 0)
  const broken = setup({ error: 'JSON inválido' })
  assert.match(failureOf(await broken.agent(ID, { command: 'a.one', keys: 'ctrl+alt+9' })), /must be fixed first/)
  assert.equal(broken.written.length, 0)
  assert.match(failureOf(await setup({ writeFails: 'disco cheio' }).agent(ID, { command: 'a.one', keys: 'ctrl+alt+9' })), /disco cheio/)
})

test('palette.quick-open names the functions that do it with no box', () => {
  const command = quickOpen.contributes!.commands!.find(c => c.command === 'palette.quick-open')!
  assert.match(command.description!, /command\.note\.open/)
})
