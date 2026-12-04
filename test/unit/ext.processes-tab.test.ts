// The tab of a `process` pane (extensions/processes/tab.ts): name, state mark and tooltip, with the process running,
// stopped, in trouble, and forgotten.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ProcState } from '../../src/daemon/procs.ts'
import { FORGOTTEN } from '../../extensions/processes/proc-rules.ts'
import { processNameOf, processTab, processTabView } from '../../extensions/processes/tab.ts'

const proc = (status: string, extra: Record<string, unknown> = {}): ProcState => ({ name: 'web', status, ...extra }) as unknown as ProcState
const NOW = 1_000_000

describe('processTabView', () => {
  test('running: the live mark; the tip is the name and the state', () => {
    const v = processTabView('web', proc('running'), NOW)
    assert.equal(v.icon, 'pulse')
    assert.equal(v.title, 'web')
    assert.deepEqual(v.marks, [{ kind: 'process', state: 'live', tip: v.tooltip }])
    assert.match(v.tooltip ?? '', /^web: rodando/)
  })
  test('stopped: the idle mark', () => {
    const v = processTabView('web', proc('stopped'), NOW)
    assert.equal(v.marks?.[0]?.kind === 'process' && v.marks[0].state, 'idle')
  })
  test('ended with a notice nobody saw: the warn mark; seen, the idle one', () => {
    const v = processTabView('web', { ...proc('exited'), attention: true }, NOW)
    assert.equal(v.marks?.[0]?.kind === 'process' && v.marks[0].state, 'warn')
    assert.equal(processTabView('web', proc('exited'), NOW).marks?.[0]?.kind === 'process' && processTabView('web', proc('exited'), NOW).marks?.[0]?.state, 'idle')
  })
  test('forgotten: idle, and the tip says so', () => {
    const v = processTabView('web', undefined, NOW)
    assert.equal(v.tooltip, `web: ${FORGOTTEN}`)
    assert.deepEqual(v.marks, [{ kind: 'process', state: 'idle', tip: `web: ${FORGOTTEN}` }])
  })
})

describe('processTab', () => {
  test('the name comes from params.name, else from the id; describe reads the host; × closes only the pane', () => {
    assert.equal(processNameOf({ id: 'process:a', params: { name: 'b' } }), 'b')
    assert.equal(processNameOf({ id: 'process:a', params: {} }), 'a')
    const closed: string[] = []
    const tab = processTab({ get: n => (n === 'a' ? proc('running') : undefined), onDidChange: () => ({ dispose() {} }), close: id => { closed.push(id) } })
    assert.equal(tab.describe?.({ id: 'process:a', title: 'a', params: {} }).title, 'a')
    assert.equal(tab.describe?.({ id: 'process:z', title: 'z', params: {} }).tooltip, `z: ${FORGOTTEN}`)
    // a renamed pane: the tab shows the new title, but the state and the tooltip are still the process' own
    const renamed = tab.describe?.({ id: 'process:a', title: 'Servidor', params: { name: 'a' } })
    assert.equal(renamed?.title, 'Servidor')
    assert.match(renamed?.tooltip ?? '', /^a: rodando/)
    assert.deepEqual(renamed?.marks?.[0]?.kind === 'process' && renamed.marks[0].state, 'live')
    assert.equal(tab.describe?.({ id: 'process:a', title: undefined, params: {} }).title, 'a')
    tab.close?.run('process:a')
    assert.deepEqual(closed, ['process:a'])
    assert.equal(tab.close?.label, 'Fechar painel')
  })
})
