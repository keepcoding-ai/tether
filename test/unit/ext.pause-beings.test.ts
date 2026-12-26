// The polite pause, for beings: one answers for a pane it reaches and the note says who wrote it. Ana has the person's power;
// Bia, isolated, reaches only the pane that comes from her, and another's answers as one that does not exist.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { activate as pause } from '../../extensions/pause/daemon.ts'
import { pausePath, slotPauseReportPath } from '../../src/core/paths.ts'
import type { PauseBatch } from '../../src/daemon/pause.ts'
import { type Being, BeingsBench } from './daemon.beings-bench.ts'

describe('pause: beings', () => {
  let b: BeingsBench
  let ana: Being, bia: Being
  const report = (slotId: string): any[] => {
    try { return readFileSync(slotPauseReportPath(b.home, slotId), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] }
  }
  const paused = (...slots: string[]): void => {
    const at = new Date().toISOString()
    const batch: PauseBatch = {
      v: 1, id: 'b1', createdAt: at, state: 'pausing',
      entries: slots.map((slotId) => ({ slotId, kind: 'claude', state: 'delivered', since: at, history: [{ state: 'delivered', at }], deadlineAt: new Date(Date.now() + 300_000).toISOString() })),
    } as unknown as PauseBatch
    mkdirSync(dirname(pausePath(b.home)), { recursive: true })
    writeFileSync(pausePath(b.home), JSON.stringify(batch))
  }

  beforeEach(async () => {
    b = new BeingsBench()
    await b.start({ id: 'pause', activate: pause })
    await b.setMap({ desks: [{ id: 'p1', name: 'Obra', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' })
    ana = await b.register('Ana', true)
    bia = await b.register('Bia Luz')
    await b.addPane('s1', 'p1')
    await b.addPane('s2', 'p1', b.home, bia)
    paused('s1', 's2')
  })
  afterEach(() => b.stop())

  test('a total being answers for any pane, and signs', async () => {
    await b.does(ana, 'pause.ack', { pane: 's1', text: 'paro já' })
    await b.does(ana, 'pause.more', { pane: 's1', minutes: 3, text: 'falta pouco' })
    await b.does(ana, 'pause.done', { pane: 's1', text: 'parei no teste' })
    assert.deepEqual(report('s1').map((l) => [l.kind, l.text]), [['ack', 'Ana: paro já'], ['more', 'Ana: falta pouco'], ['done', 'Ana: parei no teste']])
    assert.equal((await b.run(ana, 'pause.ack', { text: 'x' })).ok, false, 'it has no part of its own: it says of which pane')
  })

  test('an isolated being answers only for its panes; another\'s is as one that does not exist, paused or not', async () => {
    await b.does(bia, 'pause.ack', { pane: 's2', text: 'paro já' })
    assert.equal(report('s2')[0].text, 'Bia Luz: paro já')
    const calls: [string, Record<string, unknown>][] = [['ack', { text: 'x' }], ['done', { text: 'x' }], ['more', { text: 'x', minutes: 2 }]]
    for (const [verb, input] of calls) await b.sameAsInvented(bia, `pause.${verb}`, (pane) => ({ pane, ...input }), 's1', 's7')
    paused()
    for (const [verb, input] of calls) await b.sameAsInvented(bia, `pause.${verb}`, (pane) => ({ pane, ...input }), 's1', 's7')
    assert.deepEqual(report('s1'), [])
  })

  test('a pane answers for itself, unsigned, and for no other', async () => {
    assert.ok(!(await b.byPane('s1', 'pause.ack', { text: 'paro já' })).isError)
    assert.equal(report('s1')[0].text, 'paro já')
    assert.equal((await b.byPane('s1', 'pause.done', { pane: 's2', text: 'x' })).isError, true)
    assert.ok(!(await b.byPane('s2', 'pause.done', { text: 'parei' })).isError)
    assert.deepEqual(report('s2').map((l) => l.text), ['parei'])
  })

  test('each answer leaves one line in the log, with the pane and not what was written', async () => {
    await b.does(ana, 'pause.ack', { pane: 's1', text: 's3cret' })
    await b.run(bia, 'pause.ack', { pane: 's1', text: 's3cret' })
    const lines = b.runs()
    assert.equal(lines.length, 2)
    assert.match(lines[0]!, /Ana.*pause\.ack on pane "s1": ended ok/)
    assert.match(lines[1]!, /Bia Luz.*pause\.ack on pane "s1": ended "/)
    assert.doesNotMatch(lines.join('\n'), /s3cret/)
  })
})
