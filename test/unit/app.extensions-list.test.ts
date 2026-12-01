// The rows of the "Extensões" screen (app/renderer/extensions-list.ts): every host's manifests merged by id, with state.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { extensionRows } from '../../app/renderer/extensions-list.ts'
import type { ProductExtensions } from '../../app/shared/ext-product.ts'
import { resolveExtensions, type ExtensionChoices } from '../../app/shared/ext-state.ts'
import type { ExtensionManifest } from '../../extensions/types.ts'

const manifest = (id: string, extra: Partial<ExtensionManifest> = {}): ExtensionManifest => ({ id, version: '0.1.0', displayName: id.toUpperCase(), hosts: ['main'], ...extra })

describe('the "Extensões" screen rows', () => {
  test('merges hosts by id, marks disabled and failed, sorts by name; only one that takes a choice is choosable', () => {
    const note = manifest('note', { hosts: ['renderer', 'main'], displayName: 'Nota' })
    const zeta = manifest('zeta', { hosts: ['renderer'], displayName: 'Árvore' })
    const bridge = manifest('bridge', { displayName: 'Ponte' })
    const states = resolveExtensions([note, zeta, bridge], { enabled: [], disabled: ['bridge'] }, { builtin: ['note'], default: ['bridge', 'zeta'], companions: { zeta: 'note' } })
    const rows = extensionRows([
      { manifests: [note, zeta], failed: [{ id: 'zeta', error: 'boom' }] },
      { manifests: [note, bridge], failed: [] },
    ], states)
    assert.deepEqual(rows.map(r => [r.id, r.state, r.hosts.join('+'), r.choosable]), [['zeta', 'failed', 'renderer', false], ['note', 'enabled', 'renderer+main', false], ['bridge', 'disabled', 'main', true]])
    assert.equal(rows[0]!.error, 'boom')
    assert.ok(rows.every(r => !r.pending), 'nothing changed: nothing asks for a restart')
  })

  test('the wanted state and what changes at the next start, dependents included', () => {
    const list = [manifest('note'), manifest('conductor', { requires: ['for-agents'] }), manifest('for-agents'), manifest('channels'), manifest('efforts', { requires: ['channels'] }), manifest('x')]
    const product: ProductExtensions = { builtin: ['note'], default: ['for-agents', 'channels', 'x'], companions: { conductor: 'for-agents' } }
    const at = (c: Partial<ExtensionChoices>) => resolveExtensions(list, { enabled: [], disabled: [], ...c }, product)
    /** The rows with something to say: not (on and staying on). */
    const rows = (now: Partial<ExtensionChoices>, running: Partial<ExtensionChoices>) =>
      extensionRows([{ manifests: list, failed: [] }], at(now), at(running)).filter(r => r.pending || r.state !== 'enabled').map(r => [r.id, r.state, r.wanted, r.pending])
    assert.deepEqual(rows({}, {}), [['efforts', 'disabled', false, false]], 'off by default, no restart')
    assert.deepEqual(rows({ enabled: ['channels'], disabled: ['note'] }, {}), [['efforts', 'disabled', false, false]], 'a choice that changes nothing asks for no restart')
    assert.deepEqual(rows({ disabled: ['x'] }, { enabled: ['efforts'] }), [['efforts', 'enabled', false, true], ['x', 'enabled', false, true]])
    assert.deepEqual(rows({ enabled: ['efforts'] }, { disabled: ['x'] }), [['efforts', 'disabled', true, true], ['x', 'disabled', true, true]])
    assert.deepEqual(rows({ enabled: ['efforts'], disabled: ['channels'] }, { enabled: ['efforts'] }), [['channels', 'enabled', false, true], ['efforts', 'enabled', false, true]], 'what it blocks goes off with it')
    assert.deepEqual(rows({ enabled: ['efforts'] }, { enabled: ['efforts'], disabled: ['channels'] }), [['channels', 'disabled', true, true], ['efforts', 'disabled', true, true]], 'and comes back with it')
    assert.deepEqual(rows({ disabled: ['for-agents'] }, { enabled: ['efforts'] }).filter(r => r[0] !== 'efforts'), [['conductor', 'enabled', false, true], ['for-agents', 'enabled', false, true]])
  })

  test('one in error is still asked for (its switch turns it off)', () => {
    const list = [manifest('a', { requires: ['missing'] })]
    const at = (disabled: string[]) => resolveExtensions(list, { enabled: ['a'], disabled }, { builtin: [], default: [], companions: {} })
    const src = [{ manifests: list, failed: [{ id: 'a', error: 'requer missing, que não existe' }] }]
    assert.deepEqual(extensionRows(src, at([])).map(r => [r.state, r.wanted, r.pending]), [['failed', true, false]])
    assert.deepEqual(extensionRows(src, at(['a']), at([])).map(r => [r.state, r.wanted, r.pending]), [['failed', false, true]])
  })
})
