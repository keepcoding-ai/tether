// "Pôr na prancheta ▸" in the issue's ⋯: the rows (own-pad-rules.ts) and what OwnPads does with a pick (own-pad.ts): put on the view that
// exists, kept for the view made next, and the pad asked to open. Fakes only.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FNode } from './issues-pane-rig.ts'
import { OwnPadView, OwnPads, type OwnKind, type OwnPadDeps } from '../../extensions/issues/renderer/own-pad.ts'
import { putRows, PUT_ROW } from '../../extensions/issues/renderer/own-pad-rules.ts'
import type { Summary } from '../../extensions/issues/schema.ts'

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
const mk = (id: string, n: number): Summary => ({ id, number: n, title: `t ${id}`, stage: 'planning', updated: '2026-12-10T10:00:00.000Z', withYou: 0 }) as unknown as Summary

function rig() {
  const opened: string[] = []
  const state = { panel: 'p1' as string | undefined, desk: 'd1' as string | undefined }
  const issues = [mk('a', 1), mk('b', 2)]
  const deps: OwnPadDeps = {
    client: {
      list: () => Promise.resolve({ issues, total: 2, counts: {}, broken: 0 } as never),
      onSeen: () => ({ dispose: () => {} }),
      deskOwnerOf: () => undefined,
      onDeskOwners: () => ({ dispose: () => {} }),
    },
    agentOf: () => undefined,
    activePanel: () => state.panel,
    activeDesk: () => state.desk,
    onFocus: () => ({ dispose: () => {} }),
    pick: () => Promise.resolve(undefined),
    openTab: () => {},
    openPad: (id) => { opened.push(id) },
    setBadge: () => {},
    body: () => ({ element: new FNode('div') as unknown as HTMLElement, setVisible: () => {}, hasDraft: () => false, dispose: () => {} }),
  }
  const pads = new OwnPads(deps)
  const persisted: number[] = []
  const view = (kind: OwnKind, key: string, saved?: unknown): OwnPadView => {
    const host = { padId: kind === 'panel' ? 'issues.tab-issue' : 'issues.desk-issue', ...(kind === 'panel' ? { panelId: key } : { deskId: key }), state: saved, persist: () => { persisted.push(1) }, menuChanged: () => {} }
    return new OwnPadView(kind, host as never, pads, deps)
  }
  return { pads, state, opened, persisted, view }
}

describe('the rows', () => {
  test('a submenu with the two stable ids, each putting its own kind', () => {
    const put: string[] = []
    const row = putRows(() => true, (k) => { put.push(k) })
    assert.deepEqual(row.children?.map((c) => c.id), [PUT_ROW.tab, PUT_ROW.desk])
    assert.equal(PUT_ROW.tab, 'issues.put-tab-pad')
    assert.equal(PUT_ROW.desk, 'issues.put-desk-pad')
    for (const c of row.children!) c.run()
    assert.deepEqual(put, ['panel', 'desk'])
  })
  test('with no panel the guia row is disabled, the mesa row stays live', () => {
    const row = putRows((k) => k === 'desk', () => {})
    assert.equal(row.children![0]!.disabled, true)
    assert.equal(row.children![1]!.disabled, undefined)
  })
})

describe('put', () => {
  test('a view that exists takes the pick, saves it and the pad is opened', async () => {
    const r = rig()
    const v = r.view('panel', 'p1')
    await tick()
    r.pads.put('panel', 'b')
    assert.deepEqual(v.pick, { kind: 'chosen', id: 'b' })
    assert.equal(r.persisted.length, 1)
    assert.deepEqual(r.opened, ['issues.tab-issue'])
    v.dispose()
  })
  test('no view yet: the view made next for that key takes it and saves; another key does not', async () => {
    const r = rig()
    r.pads.put('desk', 'a')
    assert.deepEqual(r.opened, ['issues.desk-issue'])
    const other = r.view('desk', 'd2')
    assert.equal(other.pick, undefined)
    const v = r.view('desk', 'd1')
    assert.deepEqual(v.pick, { kind: 'chosen', id: 'a' })
    assert.equal(r.persisted.length, 1)
    // Taken once: a later view of the same key does not get it again.
    const again = r.view('desk', 'd1')
    assert.equal(again.pick, undefined)
    for (const x of [other, v, again]) x.dispose()
  })
  test('a view with its own saved state keeps it', () => {
    const r = rig()
    r.pads.put('panel', 'a')
    const v = r.view('panel', 'p1', { kind: 'emptied' })
    assert.deepEqual(v.pick, { kind: 'emptied' })
    v.dispose()
  })
  test('no focused panel: nothing is put and no pad is opened', () => {
    const r = rig()
    r.state.panel = undefined
    assert.equal(r.pads.canPut('panel'), false)
    r.pads.put('panel', 'a')
    assert.deepEqual(r.opened, [])
  })
})
