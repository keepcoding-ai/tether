// Tether for agents: a verb called on a pane with no agent (`no-conductor`). The text says what the pane is and, to a being, which
// function serves it; an agent in a pane has no `run` and is told no function; a pane out of reach says nothing of itself.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { manifest as browser } from '../../extensions/browser/manifest.ts'
import { AGENT_VERBS } from '../../extensions/for-agents/daemon/verbs.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { manifest as note } from '../../extensions/note/manifest.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'

const ME = 'me-1'
const TYPES: Record<string, string> = { 'note:1': 'note', 'web:1': 'web', 'md-preview:1': 'md-preview', 'term-1': 'terminal', 'note:other': 'note', 'web:other': 'web' }
const OTHERS = ['note:other', 'web:other']

const inPane = { slotId: ME, proven: true, via: 'mcp' } as VerbCaller
const being = { ...inPane, being: { id: ME, name: 'Ana' } } as VerbCaller

const deps = {
  api: {
    slots: { get: () => undefined, list: () => [], awake: async () => undefined },
    desks: { map: () => ({ desks: [{ id: 'd1', name: 'D', kind: 'queue', panes: Object.entries(TYPES).map(([id, type]) => ({ id, type, title: `título de ${id}` })) }], drawer: [] }) },
    log: () => {},
  },
  store: ownersOnly({
    panesOf: () => new Set(Object.keys(TYPES)),
    effectiveOf: (id: string) => ({ commander: OTHERS.includes(id) ? 'other' : ME, via: 'desk', hand: 'owner' }),
    inventoryOf: () => ({ desk: { type: true, keys: true } }),
  }),
  gate: { check: () => undefined },
  direct: {},
} as unknown as VerbDeps

const call = (caller: VerbCaller, verb: string, guia: string, args: Record<string, unknown> = {}): Promise<VerbResult> =>
  AGENT_VERBS.find((v) => v.name === verb)!.run(deps, caller, { guia, ...args }).catch(failOf)
const codeOf = (r: VerbResult): unknown => (r.data as { error?: string }).error

/** Every verb that refuses a pane with no agent, with the arguments that take it there. */
const VERBS: [string, Record<string, unknown>?][] = [
  ['read-screen'], ['last-answer'], ['send', { text: 'x' }], ['interrupt'], ['answer', { choice: 'yes' }], ['command', { name: 'clear' }],
  ['type', { text: 'x' }], ['keys', { keys: ['enter'] }], ['close', { mode: 'stop' }], ['restart'], ['computer', { on: true }], ['controls'],
  ['suspend'], ['wake'], ['hibernate'],
]

describe('for-agents: the refusal of a pane with no agent', () => {
  test('a being is told what the pane is and the function that serves it, by every verb', async () => {
    const says: [string, RegExp][] = [
      ['note:1', /; ela é uma nota: leia com command\.note\.read e escreva com command\.note\.write, com pane: "note:1"$/],
      ['web:1', /; ela é uma guia do navegador: command\.browser\.page-state, com pane: "web:1", diz o título, o endereço e se a página carregou$/],
      ['md-preview:1', /; ela não é de agente nem de terminal, é do tipo "md-preview": procure com find a função que faz o que você quer$/],
    ]
    for (const [verb, args] of VERBS) for (const [pane, text] of says) {
      const r = await call(being, verb, pane, args)
      assert.equal(codeOf(r), 'no-conductor', `${verb} ${pane}: ${r.text}`)
      assert.match(r.text, text, verb)
    }
  })

  test('an agent in a pane is told what the pane is, and no function', async () => {
    for (const [verb, args] of VERBS) for (const [pane, text] of [['note:1', /; ela é uma nota$/], ['web:1', /; ela é uma guia do navegador$/], ['md-preview:1', /é do tipo "md-preview"$/]] as const) {
      const r = await call(inPane, verb, pane, args)
      assert.equal(codeOf(r), 'no-conductor', `${verb} ${pane}: ${r.text}`)
      assert.match(r.text, text, verb)
      assert.doesNotMatch(r.text, /command\.|find/, verb)
    }
  })

  test('a terminal no conductor knows gets the plain refusal', async () => {
    assert.equal((await call(being, 'read-screen', 'term-1')).text, 'no-conductor: nenhum condutor sabe comandar esta guia')
  })

  test('a pane out of reach answers as one that does not exist: neither its type nor a function', async () => {
    for (const caller of [being, inPane]) for (const pane of OTHERS) {
      for (const verb of ['read-screen', 'last-answer']) {
        const r = await call(caller, verb, pane)
        assert.deepEqual([codeOf(r), r.text], ['not-mine', `not-mine: nenhuma guia sua se chama ${JSON.stringify(pane)}`])
        assert.equal(r.text.replace(pane, 'nope'), (await call(caller, verb, 'nope')).text)
      }
      for (const [verb, args] of VERBS.slice(2)) {
        const r = await call(caller, verb, pane, args)
        assert.equal(codeOf(r), 'not-commanded', verb)
        assert.doesNotMatch(r.text, /uma nota|navegador|command\.|find/, verb)
      }
    }
  })

  test('the functions and the pane type it names exist', () => {
    const commands = [...note.contributes!.commands!, ...browser.contributes!.commands!].map((c) => c.command)
    for (const id of ['note.read', 'note.write', 'browser.page-state']) assert.ok(commands.includes(id), id)
    assert.ok(browser.contributes!.paneTypes!.some((t) => t.id === 'web'))
  })
})
