// The capsule's fixed pills (app/renderer/system-pill-rules.ts): declaring and taking back, the order, the lit one, the click.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { goToPill, litPill, PanePillRegistry, pillTargets, type PillTarget } from '../../app/renderer/system-pill-rules.ts'
import { manifest as browser } from '../../extensions/browser/manifest.ts'
import { manifest as efforts } from '../../extensions/efforts/manifest.ts'
import { manifest as regency } from '../../extensions/regency/manifest.ts'

const deskOf = (m: typeof browser): { id: string; pane?: string } => { const d = m.contributes!.systemDesks![0]!; return { id: d.id, ...(d.pane ? { pane: d.pane } : {}) } }
const pins = efforts.contributes!.panePills!
const targets = pillTargets([deskOf(browser), deskOf(regency)], pins)
const byId = (id: string): PillTarget => targets.find(t => t.id === id)!

test('a pane pill comes and goes with its declaration, once per id, under its extension', () => {
  let changes = 0
  const reg = new PanePillRegistry(() => { changes++ })
  const off = reg.declare('efforts', pins[0]!)
  assert.throws(() => reg.declare('efforts', pins[0]!), /duas vezes/)
  assert.throws(() => reg.declare('other', { ...pins[0]!, id: 'efforts.x' }), /deve começar/)
  off.dispose()
  off.dispose()
  assert.deepEqual(reg.all(), [])
  assert.equal(changes, 2)
})

test('the Workbench follows the Regency; without it, goes last; without efforts, it is not there', () => {
  assert.deepEqual(targets.map(t => t.id), ['browser.desk', 'regency.main', 'efforts.workbench'])
  assert.deepEqual(pillTargets([deskOf(regency), deskOf(browser)], pins).map(t => t.id), ['regency.main', 'efforts.workbench', 'browser.desk'])
  assert.deepEqual(pillTargets([deskOf(browser)], pins).map(t => t.id), ['browser.desk', 'efforts.workbench'])
  assert.deepEqual(pillTargets([deskOf(browser), deskOf(regency)], []).map(t => t.id), ['browser.desk', 'regency.main'])
  assert.equal(regency.contributes!.systemDesks![0]!.icon, 'tree-view')
  assert.equal(pins[0]!.icon, 'squares-four')
  assert.ok(efforts.contributes!.commands!.some(c => c.command === pins[0]!.command))
})

test('the active pane lights its own pill, never both; another tab of the desk lights none', () => {
  const lit = (desk: string, deskPane?: string, focused = deskPane): string | undefined => litPill(targets, { desk, deskPane, focused })
  assert.equal(lit('regency.main', 'regency:main'), 'regency.main')
  assert.equal(lit('regency.main', 'efforts:workbench'), 'efforts.workbench')
  assert.equal(lit('regency.main', 'effort:e1'), undefined)
  assert.equal(lit('regency.main'), undefined)
  assert.equal(lit('browser.desk'), 'browser.desk')
  assert.equal(lit('d1', 'efforts:workbench'), 'efforts.workbench', 'wherever it lives')
  assert.equal(lit('regency.main', 'regency:main', 'efforts:workbench'), 'efforts.workbench', 'the focused one wins')
  assert.equal(lit('regency.main', 'regency:main', 'note:1'), 'regency.main', 'a pad with the focus hides nothing')
})

test('a click always goes: the same acts each time, a missing pane opens by its command', () => {
  const click = (id: string, panes: string[], madeOnEnter: string[] = []): string[] => {
    const did: string[] = []
    goToPill(byId(id), {
      enterDesk: d => { did.push(`enter ${d}`); panes.push(...madeOnEnter) },
      hasPane: p => panes.includes(p),
      revealPane: p => { did.push(`reveal ${p}`) },
      run: c => { did.push(`run ${c}`) },
    })
    return did
  }
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(click('regency.main', ['regency:main']), ['enter regency.main', 'reveal regency:main'])
    assert.deepEqual(click('efforts.workbench', ['efforts:workbench']), ['reveal efforts:workbench'])
    assert.deepEqual(click('browser.desk', []), ['enter browser.desk'])
  }
  assert.deepEqual(click('regency.main', [], ['regency:main']), ['enter regency.main', 'reveal regency:main'], 'its owner makes it on entering')
  assert.deepEqual(click('efforts.workbench', []), ['run efforts.open-workbench'])
})
