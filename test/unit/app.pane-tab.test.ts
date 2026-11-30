// The core's tab (app/renderer/pane-tab-rules.ts): what a tab shows for what its type says, when it draws again, and that
// nothing is left behind. The drawing itself (pane-tab.ts) needs a page; here the surface is a fake that counts its calls.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  hasOwnRename, MARK_ORDER, ownsPress, planMarks, planSeal, renamed, renameRoute, repaintWait, TabLife, tabPlan,
  type PaneTabFacts, type PaneTabMark, type PaneTabPane, type PaneTabSpec, type PaneTabView, type TabPlan, type TabType,
} from '../../app/renderer/pane-tab-rules.ts'
import { legacyTabType, PaneRegistry, type PaneType } from '../../app/renderer/pane-registry.ts'
import { AFAR_SHOT_MS, AFAR_TYPING_MS } from '../../app/renderer/afar-rules.ts'

const pane: PaneTabPane = { id: 'demo:1', title: 'Uma guia', params: {} }
const type: TabType = { id: 'demo', icon: 'flag' }
const quiet: PaneTabFacts = { attention: { lines: [] } }
const plan = (view: PaneTabView = {}, facts: PaneTabFacts = quiet, t: TabType = type, now = 0): TabPlan => tabPlan(t, pane, view, facts, now)

describe('tabPlan: the defaults', () => {
  test('a type without `tab` shows its icon, the pane title as text and tooltip, and the ×', () => {
    assert.deepEqual(plan(), {
      type: 'demo', icon: 'flag', title: 'Uma guia', tooltip: 'Uma guia', muted: false, level: '', seal: { kind: '', tip: '' }, marks: [],
      close: { label: 'Fechar', aria: 'Fechar' },
    })
    assert.equal(tabPlan(type, { ...pane, title: undefined }, {}, quiet, 0).title, 'demo:1', 'no title yet: the id')
  })

  test('what the type says wins; the × label is also its accessible name unless `aria` says another', () => {
    const p = plan({ icon: 'gear-six', image: 'data:image/png;base64,x', title: 'Outra', tooltip: 'Dica', muted: true })
    assert.deepEqual([p.icon, p.image, p.title, p.tooltip, p.muted], ['gear-six', 'data:image/png;base64,x', 'Outra', 'Dica', true])
    const run = (): void => {}
    assert.deepEqual(plan({}, quiet, { ...type, tab: { close: { label: 'Fechar nota', run } } }).close, { label: 'Fechar nota', aria: 'Fechar nota' })
    assert.deepEqual(plan({}, quiet, { ...type, tab: { close: { label: 'Fechar', aria: 'Fechar extensões', run } } }).close, { label: 'Fechar', aria: 'Fechar extensões' })
  })

  test('a fixed tab has the pin and no ×, even when its type declares one', () => {
    const p = plan({ fixed: { tip: 'Guia fixa da Regência' } }, quiet, { ...type, tab: { close: { label: 'Fechar', run() {} } } })
    assert.deepEqual(p.fixed, { tip: 'Guia fixa da Regência' })
    assert.equal(p.close, undefined)
  })
})

describe('tabPlan: attention', () => {
  const asks: PaneTabFacts = { attention: { level: 'waiting', lines: ['Esperando você', 'Responda a pergunta'] } }

  test('the seal shows on any type, and its lines come after the tooltip', () => {
    const p = plan({ tooltip: 'Dica' }, asks)
    assert.deepEqual(p.seal, { kind: 'waiting', tip: 'Esperando você\nResponda a pergunta' })
    assert.equal(p.tooltip, 'Dica\nEsperando você\nResponda a pergunta')
  })

  test('a count speaks for the seal, and the level stays for the "+N"', () => {
    const p = plan({ marks: [{ kind: 'count', count: 2, tip: '2 para você' }] }, asks)
    assert.deepEqual(p.seal, { kind: '', tip: '' })
    assert.equal(p.level, 'waiting')
    assert.equal(p.marks.length, 1)
    const none = plan({ marks: [{ kind: 'count', count: 0, tip: '' }] }, asks)
    assert.equal(none.seal.kind, 'waiting', 'a zero count is no count')
    assert.deepEqual(none.marks, [])
  })

  test('the person beats the owner, the owner beats busy; a count hides only the person\'s', () => {
    const routed = { hue: 120, tooltip: 'Esperando Elo' }
    assert.equal(planSeal({ level: 'done', lines: [], routed, busy: 'x' }, false).kind, 'done')
    assert.deepEqual(planSeal({ lines: [], routed, busy: 'x' }, false), { kind: 'routed', tip: 'Esperando Elo', hue: 120 })
    assert.deepEqual(planSeal({ lines: [], busy: 'Em andamento' }, true), { kind: 'busy', tip: 'Em andamento' })
    assert.equal(planSeal({ lines: [], routed }, true).kind, 'routed')
    assert.equal(planSeal({ level: 'waiting', lines: [], busy: 'x' }, true).kind, '', 'what is hidden does not turn into busy')
  })
})

describe('tabPlan: marks', () => {
  const all: PaneTabMark[] = [
    { kind: 'process', state: 'live', tip: 'No ar' },
    { kind: 'saving' },
    { kind: 'count', count: 3, tip: '3 para você' },
    { kind: 'unread', tip: '4 novas' },
    { kind: 'afar', afar: {} },
    { kind: 'person', name: 'Você', tip: 'Sua guia' },
    { kind: 'owner', agent: 's1', name: 'Elo', engine: 'claude', tip: 'Agente: Elo' },
    { kind: 'no-suspend' },
    { kind: 'ronda', tip: 'Ronda' },
    { kind: 'unsafe' },
  ]

  test('every kind has its place, whatever order the type gives, and the eye is the core\'s', () => {
    assert.deepEqual(planMarks(all, { lentTip: 'Sendo espiada' }, 0).map(m => m.kind), MARK_ORDER)
    assert.deepEqual(planMarks([], { lentTip: 'Sendo espiada' }, 0), [{ kind: 'lent', tip: 'Sendo espiada' }])
  })

  test('one of each kind: the first', () => {
    assert.deepEqual(planMarks([{ kind: 'unread', tip: 'a' }, { kind: 'unread', tip: 'b' }], {}, 0), [{ kind: 'unread', tip: 'a' }])
  })

  test('the owner wears the emblem the person gave the agent, and a new one is a new plan', () => {
    const owner: PaneTabMark = { kind: 'owner', agent: 's1', name: 'Elo', engine: 'claude', tip: 'Agente: Elo' }
    const emblem = { name: 'Revisor', color: 'blue', icon: 'tag' } as const
    assert.deepEqual(planMarks([owner], { emblemOf: () => undefined }, 0), [owner])
    assert.deepEqual(planMarks([owner], { emblemOf: id => (id === 's1' ? emblem : undefined) }, 0), [{ ...owner, emblem }])
  })

  test('the afar mark is its badge at that moment, and goes when it ends', () => {
    const shot: PaneTabMark[] = [{ kind: 'afar', afar: { shotAt: 1000 } }]
    const [m] = planMarks(shot, {}, 1000)
    assert.equal(m?.kind === 'afar' && m.badge.kind, 'watched')
    assert.deepEqual(planMarks(shot, {}, 1000 + AFAR_SHOT_MS), [])
  })
})

describe('repaintWait', () => {
  test('the first of the view\'s moment and the afar mark\'s end; a past moment asks for nothing', () => {
    assert.equal(repaintWait({}, 0), undefined)
    assert.equal(repaintWait({ repaintAt: 5000 }, 0), 5050)
    assert.equal(repaintWait({ repaintAt: 5000 }, 5000), undefined, 'a view that keeps a past moment does not spin')
    assert.equal(repaintWait({ marks: [{ kind: 'afar', afar: { typedAt: 100 } }] }, 100), AFAR_TYPING_MS + 50)
    assert.equal(repaintWait({ marks: [{ kind: 'afar', afar: {} }] }, 100), undefined, 'only watched: no end of its own')
    assert.equal(repaintWait({ repaintAt: 2000, marks: [{ kind: 'afar', afar: { shotAt: 0 } }] }, 0), 2050)
    assert.equal(repaintWait({ repaintAt: 2 ** 40 }, 0), 2 ** 31 - 1, 'never past what a timer takes (it would fire at once)')
  })
})

/** A tab over a fake surface, a fake clock and a fake dockview title event, counting what is alive. */
function harness(tab?: PaneTabSpec) {
  const painted: TabPlan[] = []
  const timers = new Set<() => void>()
  const titles = new Set<(e: { title: string }) => void>()
  const state = { mounted: 0, now: 0, facts: quiet }
  const life = new TabLife(
    { mount: () => { state.mounted++; return () => { state.mounted-- } }, paint: p => { painted.push(p) } },
    () => state.facts,
    { now: () => state.now, after: (_ms, run) => { timers.add(run); return () => { timers.delete(run) } } },
  )
  const init = (): void => life.init({ ...type, tab }, pane, l => { titles.add(l); return { dispose: () => { titles.delete(l) } } })
  return { life, init, painted, timers, titles, state }
}

describe('TabLife', () => {
  test('nothing is drawn when nothing changed', () => {
    const h = harness({ describe: p => ({ title: p.title ?? '', marks: [{ kind: 'saving' }] }) })
    h.init()
    assert.equal(h.painted.length, 1)
    h.life.refresh()
    h.life.setParams({ other: 1 })
    for (const l of h.titles) l({ title: 'Uma guia' }) // dockview tells the first title again right after init
    assert.equal(h.painted.length, 1, 'the same plan, no write')
    for (const l of h.titles) l({ title: 'Renomeada' })
    assert.equal(h.painted.length, 2)
    assert.equal(h.life.plan?.title, 'Renomeada')
  })

  test('the facts of the core and the params reach the tab', () => {
    const h = harness({ describe: p => ({ title: String(p.params.name ?? 'sem nome') }) })
    h.init()
    h.life.setParams({ name: 'api' })
    assert.equal(h.painted.at(-1)?.title, 'api')
    h.state.facts = { attention: { level: 'done', lines: ['Terminou'] }, lentTip: 'Sendo espiada', letter: { letter: 'E', hue: 10 } }
    h.life.refresh()
    const p = h.painted.at(-1)!
    assert.deepEqual([p.seal.kind, p.level, p.marks, p.letter], ['done', 'done', [{ kind: 'lent', tip: 'Sendo espiada' }], { letter: 'E', hue: 10 }])
  })

  test('a second init replaces the first: nothing is duplicated, and the tab is drawn again', () => {
    const listeners = new Set<() => void>()
    const h = harness({
      describe: () => ({ repaintAt: 1000 }),
      onDidChange: (_id, changed) => { listeners.add(changed); return { dispose: () => { listeners.delete(changed) } } },
    })
    h.init(); h.init()
    assert.deepEqual([h.state.mounted, h.titles.size, listeners.size, h.timers.size], [1, 1, 1, 1])
    assert.equal(h.painted.length, 2)
  })

  test('dispose takes back the mount, the title, the type\'s listener and the timer; a late call draws nothing', () => {
    const listeners = new Set<() => void>()
    let late = (): void => {}
    const h = harness({
      describe: () => ({ repaintAt: 1000, title: String(Math.random()) }),
      onDidChange: (id, changed) => { assert.equal(id, 'demo:1'); late = changed; listeners.add(changed); return { dispose: () => { listeners.delete(changed) } } },
    })
    h.init()
    late()
    assert.equal(h.painted.length, 2, 'the type said it changed')
    h.life.dispose()
    assert.deepEqual([h.state.mounted, h.titles.size, listeners.size, h.timers.size], [0, 0, 0, 0])
    assert.equal(h.life.plan, undefined)
    late(); h.life.refresh(); h.life.setParams({}); h.life.dispose()
    assert.deepEqual([h.painted.length, h.state.mounted, h.timers.size], [2, 0, 0])
  })

  test('one timer: it reads again when the moment comes, and stops when there is no next one', () => {
    const h = harness({ describe: () => ({ marks: [{ kind: 'afar', afar: { shotAt: 0 } }] }) })
    h.init()
    h.life.refresh(); h.life.refresh()
    assert.equal(h.timers.size, 1)
    assert.equal(h.painted.at(-1)?.marks.length, 1)
    h.state.now = AFAR_SHOT_MS + 50
    const [fire] = h.timers; h.timers.clear(); fire!()
    assert.equal(h.painted.at(-1)?.marks.length, 0)
    assert.equal(h.timers.size, 0)
  })

  test('a type that throws leaves the default tab', t => {
    t.mock.method(console, 'error', () => {})
    const h = harness({ describe: () => { throw new Error('a') }, onDidChange: () => { throw new Error('b') } })
    h.init()
    assert.equal(h.painted[0]?.title, 'Uma guia')
    h.life.dispose()
    assert.equal(h.state.mounted, 0)
  })

  test('the × runs the type\'s action, else the core\'s; a fixed tab closes nothing', () => {
    const ran: string[] = []
    const own = harness({ close: { label: 'Fechar', run: id => { ran.push(`type ${id}`) } } })
    own.init(); own.life.close(id => { ran.push(`core ${id}`) })
    const bare = harness()
    bare.init(); bare.life.close(id => { ran.push(`core ${id}`) })
    const fixed = harness({ describe: () => ({ fixed: { tip: 'Fixa' } }) })
    fixed.init(); fixed.life.close(() => { ran.push('fixed') })
    assert.deepEqual(ran, ['type demo:1', 'core demo:1'])
  })
})

test('renamed: only a changed text the person did not cancel, trimmed (empty is a value: the type decides)', () => {
  const from = { value: 'nota.md', aria: 'Nome da nota' }
  assert.equal(renamed(from, ' outra.md ', true), 'outra.md')
  assert.equal(renamed(from, ' nota.md ', true), undefined)
  assert.equal(renamed(from, 'outra.md', false), undefined)
  assert.equal(renamed(from, '  ', true), '')
})

test('hasOwnRename: a note refuses a name from outside its tab; a slot\'s pane and a pane with no rename take it', () => {
  const tab: PaneTabSpec = { rename: { begin: () => undefined, commit() {} } }
  assert.equal(hasOwnRename({ tab }, false), true, 'the note')
  assert.equal(hasOwnRename({ tab }, true), false, 'the terminal: the manager keeps its row')
  assert.equal(hasOwnRename({ rename() {} }, false), true, 'a type with a rename of its own')
  assert.equal(hasOwnRename({ tab: {} }, false), false)
  assert.equal(hasOwnRename(undefined, false), false)
})

test('renameRoute: in view it opens there, out of view it is shown first; never over the quick view nor waking a desk', () => {
  const hidden = { canRename: true, inView: false, behindCard: false, wakesDesk: false }
  assert.equal(renameRoute(hidden), 'reveal')
  assert.equal(renameRoute({ ...hidden, inView: true }), 'open')
  assert.equal(renameRoute({ ...hidden, canRename: false }), 'none', 'nothing moves for a tab that cannot be renamed')
  assert.equal(renameRoute({ ...hidden, behindCard: true }), 'none')
  assert.equal(renameRoute({ ...hidden, inView: true, behindCard: true }), 'none', 'the field could not take the keyboard')
  assert.equal(renameRoute({ ...hidden, wakesDesk: true }), 'none')
})

test('ownsPress: the buttons of a tab and the rename\'s field keep their click; the rest of the tab does not', () => {
  // What `closest` finds from an element inside one that matches `kind` (undefined: none does).
  const inside = (kind?: string) => ({ closest: (selector: string) => (kind !== undefined && selector.split(',').some(s => s.trim() === kind) ? {} : null) })
  assert.equal(ownsPress(inside('button')), true, 'the ×, an emblem that acts')
  assert.equal(ownsPress(inside('input.rename')), true)
  assert.equal(ownsPress(inside('span')), false, 'an emblem that only shows')
  assert.equal(ownsPress(inside()), false)
})

describe('legacyTabType: who draws the tab during the migration', () => {
  const make = (id: string, extra: Partial<PaneType> = {}): PaneType => ({
    id, idPrefix: `${id}:`, component: id, tabComponent: `${id}-tab`, hasSlot: false, icon: 'flag',
    optionsOf: p => ({ id: p.id, component: id }), create: () => { throw new Error('not here') }, has: () => false, ...extra,
  })
  const createTab = (): never => { throw new Error('not here') }
  const registry = (...types: PaneType[]): PaneRegistry<PaneType> => {
    const r = new PaneRegistry<PaneType>()
    for (const t of [...types, make('terminal', { idPrefix: '', createTab })]) r.register(t)
    return r
  }
  const drawn = (r: PaneRegistry<PaneType>, id: string, name: string): string | undefined => legacyTabType(r, { id, name })?.id

  test('`tab` beats `createTab`; a type with neither is the core\'s', () => {
    const r = registry(make('old', { createTab }), make('both', { createTab, tab: {} }), make('bare'))
    assert.equal(drawn(r, 'old:1', 'old-tab'), 'old')
    assert.equal(drawn(r, 'both:1', 'both-tab'), undefined)
    assert.equal(drawn(r, 'bare:1', 'bare-tab'), undefined)
    assert.equal(drawn(r, 'a1b2c3d4', 'terminal-tab'), 'terminal')
  })

  test('types sharing a prefix and a tab name (the previews) move together', () => {
    const shared = { idPrefix: 'preview:', tabComponent: 'preview-tab', owns: () => true }
    assert.equal(drawn(registry(make('html', shared), make('md', { ...shared, createTab })), 'preview:1', 'preview-tab'), 'md')
    assert.equal(drawn(registry(make('html', { ...shared, tab: {} }), make('md', { ...shared, createTab })), 'preview:1', 'preview-tab'), 'md')
    assert.equal(drawn(registry(make('html', { ...shared, tab: {} }), make('md', { ...shared, tab: {} })), 'preview:1', 'preview-tab'), undefined)
  })

  test('an unknown tab name or an unknown id is the fallback\'s, as before', () => {
    const r = registry(make('new', { tab: {} }))
    assert.equal(drawn(r, 'new:1', 'desconhecida'), 'terminal')
    assert.equal(drawn(r, 'gone:1', 'gone-tab'), 'terminal')
    assert.equal(drawn(r, 'new:1', 'new-tab'), undefined)
  })

  test('with the terminal on `tab`, the core draws its tabs and the unknown ones; a type not moved yet still draws its own', () => {
    const r = new PaneRegistry<PaneType>()
    for (const t of [make('old', { createTab }), make('terminal', { idPrefix: '', tab: {} })]) r.register(t)
    assert.equal(drawn(r, 'a1b2c3d4', 'terminal-tab'), undefined)
    assert.equal(drawn(r, 'gone:1', 'gone-tab'), undefined)
    assert.equal(r.bySaved({ id: 'gone:1' })?.id, 'terminal', 'and reads it as a terminal')
    assert.equal(drawn(r, 'old:1', 'old-tab'), 'old')
  })
})
