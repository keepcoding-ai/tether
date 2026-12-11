// The capsule's fixed pills (app/renderer/system-pill-rules.ts): declaring and taking back, the order, the lit one, the click.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandFromContribution } from '../../app/renderer/commands.ts'
import { PANE_PILL_OPEN } from '../../extensions/types.ts'
import { goToPill, isInFront, litPill, PanePillRegistry, pillClick, pillTargets, type PillTarget } from '../../app/renderer/system-pill-rules.ts'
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

test('only the Browser pill toggles; the Regency pill and a pane pill always go', () => {
  assert.equal(pillClick(byId('browser.desk')), 'toggle')
  assert.equal(pillClick(byId('regency.main')), 'go', 'the Regency only switches desk, as before')
  assert.equal(pillClick(byId('efforts.workbench')), 'go')
  assert.equal(pillClick({ kind: 'desk', id: 'drawer' }), 'toggle', 'the drawer, a desk with no main pane, the same as the Browser')
})

test('going: the same acts each time, a missing pane opens by its command', () => {
  const click = (id: string, panes: string[], madeOnEnter: string[] = []): string[] => {
    const did: string[] = []
    goToPill(byId(id), {
      enterDesk: d => { did.push(`enter ${d}`); panes.push(...madeOnEnter) },
      hasPane: p => panes.includes(p),
      revealPane: p => { did.push(`reveal ${p}`) },
      run: (c, arg) => { assert.equal(arg, PANE_PILL_OPEN, 'open only'); did.push(`run ${c}`) },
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

test('in front: the lit pill; the drawer is a desk, in front while it is the desk on screen', () => {
  const all = [{ kind: 'desk', id: 'drawer' } as PillTarget, ...targets]
  const front = (id: string, desk: string, deskPane?: string, focused = deskPane): boolean =>
    isInFront(all.find(t => t.id === id)!, all, { desk, deskPane, focused })
  assert.equal(front('regency.main', 'regency.main', 'regency:main'), true)
  assert.equal(front('regency.main', 'regency.main', 'efforts:workbench'), false, 'the Workbench shows there: the Regency comes forward')
  assert.equal(front('efforts.workbench', 'd1', 'efforts:workbench'), true, 'loose on a queue desk')
  assert.equal(front('browser.desk', 'browser.desk', 'web:1'), true)
  assert.equal(front('drawer', 'drawer', 'sh'), true)
  assert.equal(front('browser.desk', 'drawer', 'sh'), false, 'the drawer on screen: the Browser is not')
  assert.equal(front('drawer', 'd1', 'a'), false)
  assert.equal(front('efforts.workbench', 'drawer', 'sh', 'efforts:workbench'), true, 'a pane pill follows its pane, the drawer too')
})

test('a pill command opens with the argument and toggles without it, with no recursion; a held key runs it once', () => {
  const did: string[] = []
  const declared = efforts.contributes!.commands!.find(c => c.command === pins[0]!.command)!
  const toggle = (): void => {
    did.push('toggle')
    goToPill(byId('efforts.workbench'), { enterDesk: () => {}, hasPane: () => false, revealPane: () => {}, run: (_c, arg) => { void command.run('menu', arg) } })
  }
  // The same branch as the extension's handler.
  const command = commandFromContribution(declared, (_source, arg) => { if (arg === PANE_PILL_OPEN) did.push('open'); else toggle() })
  void command.run('menu', PANE_PILL_OPEN)
  assert.deepEqual(did, ['open'])
  void command.run('key')
  assert.deepEqual(did, ['open', 'toggle', 'open'])
  assert.equal(command.ignoreRepeat, true)
  assert.equal(command.title, 'Abrir ou fechar a Bancada')
  assert.equal(command.group, 'Bancada')
})

test('the system desks give their toggle its title', () => {
  assert.equal(regency.contributes!.systemDesks![0]!.toggleTitle, 'Abrir ou fechar a Regência')
  assert.equal(browser.contributes!.systemDesks![0]!.toggleTitle, 'Abrir ou fechar o Navegador')
})
