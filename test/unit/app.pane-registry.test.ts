// The pane-type registry (F9 slice 0a, app/renderer/pane-registry.ts): the pane kinds' layout side (the core's,
// app/renderer/core-pane-layouts.ts, and the note extension's, extensions/note/layouts.ts) must rebuild every pane of a layout.json exactly as it was saved (component,
// tab, title, params), the slotless rule must match the one the restore always used, and registrations dispose.
// The fixture (fixtures/layout-v2-panes.json) is synthesized in the shape the app writes: one pane of each kind.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CORE_PANE_LAYOUTS as CORE_ONLY } from '../../app/renderer/core-pane-layouts.ts'
import { previewPaneOptions } from '../../extensions/note/layouts.ts'
import { manifest as noteManifest } from '../../extensions/note/manifest.ts'
import { manifest as boardsManifest } from '../../extensions/boards/manifest.ts'
import { manifest as keybindingsManifest } from '../../extensions/keybindings-screen/manifest.ts'
import { allPanelIds, planRestore, type LayoutV2 } from '../../app/renderer/layout.ts'
import { PaneRegistry, standInTypes, type PaneLayout } from '../../app/renderer/pane-registry.ts'
import { isSlotlessPanelId } from '../../app/shared/empty.ts'
import { DisposableStore, dispose, toDisposable } from '../../app/shared/vscode-lifecycle.ts'

// The core's kinds plus the note's and the shortcuts screen's extensions' (declared in their manifests, as the renderer registers them).
const CORE_PANE_LAYOUTS: PaneLayout[] = [...CORE_ONLY, ...[noteManifest, keybindingsManifest].flatMap(m => m.contributes?.paneTypes ?? []).map(t => ({ ...t, hasSlot: false }))]

const fixture = JSON.parse(readFileSync(new URL('./fixtures/layout-v2-panes.json', import.meta.url), 'utf8')) as LayoutV2

interface SavedPanel { id: string; contentComponent: string; tabComponent: string; title: string; params: Record<string, unknown> }
function savedPanels(layout: LayoutV2): SavedPanel[] {
  const frames = [...layout.desks.map(d => d.frames), ...(layout.drawer ? [layout.drawer.frames] : [])]
  return frames.flatMap(f => Object.values(f.views).flatMap(v => Object.values(v.panels) as unknown as SavedPanel[]))
}

function coreRegistry(): PaneRegistry<PaneLayout> {
  const r = new PaneRegistry<PaneLayout>()
  for (const l of CORE_PANE_LAYOUTS) r.register(l)
  return r
}

describe('stand-ins for the panes of an extension left out', () => {
  const theirs = (t: Pick<PaneLayout, 'id' | 'idPrefix' | 'component'>): PaneLayout => ({
    ...t, tabComponent: `${t.component}-tab`, hasSlot: false, remote: 'pc-only',
    optionsOf: p => ({ id: p.id, component: t.component, tabComponent: `${t.component}-tab`, title: p.title ?? t.id, params: p.params ?? {} }),
  })
  const withStandIns = (...types: PaneLayout[]): PaneRegistry<PaneLayout> => {
    const r = coreRegistry()
    for (const t of standInTypes(r, types, 'apart')) r.register(t)
    return r
  }

  test('a repeated type id gets one of its own, and the pane is kept by its prefix and component', () => {
    const r = withStandIns(theirs({ id: 'note', idPrefix: 'note-x:', component: 'note-x' }))
    const pane = { id: 'note-x:1', title: 'A', params: { zoom: 3 } }
    assert.deepEqual([r.bySaved(pane)?.id, r.byComponent('note-x')?.id, r.isSlotless(pane.id)], ['note~2', 'note~2', true])
    assert.deepEqual(r.optionsOf(pane), { ...pane, component: 'note-x', tabComponent: 'note-x-tab' })
    assert.equal(r.bySaved({ id: 'note:1' })?.id, 'note')
  })

  test('the product\'s type answers for its own prefix and component, and the pane is neither dropped nor changed', () => {
    const r = withStandIns(theirs({ id: 'note', idPrefix: 'note:', component: 'note' }))
    const pane = { id: 'note:1', title: 'A', params: { zoom: 3 } }
    assert.deepEqual([r.bySaved(pane)?.id, r.byComponent('note')?.id, r.isSlotless(pane.id)], ['note', 'note', true])
    const { id, title, params, component } = r.optionsOf(pane)
    assert.deepEqual({ id, title, params, component }, { ...pane, component: 'note' })
  })

  test('a longer prefix that goes on from the product\'s never wins over it; the content is still the stand-in\'s, not a terminal', () => {
    const r = withStandIns(theirs({ id: 'note-x', idPrefix: 'note:x:', component: 'note-x' }))
    assert.deepEqual([r.byId('note:x:1')?.id, r.bySaved({ id: 'note:x:1' })?.id, r.isSlotless('note:x:1')], ['note', 'note', true])
    assert.equal(r.byComponent('note-x')?.id, 'note-x')
    assert.equal(withStandIns(theirs({ id: 'far', idPrefix: 'far:', component: 'far' })).bySaved({ id: 'far:1' })?.id, 'far', 'the empty prefix of the terminal is nobody\'s start')
  })
})

describe('pane registry: layout.json compatibility', () => {
  const registry = coreRegistry()
  const panels = savedPanels(fixture)

  test('the fixture has one pane of every core kind', () => {
    assert.deepEqual(new Set(panels.map(p => p.contentComponent)), new Set(CORE_PANE_LAYOUTS.map(l => l.component)))
  })

  test('every saved pane rebuilds with the same component, tab, title and params', () => {
    for (const p of panels) {
      const o = registry.optionsOf({ id: p.id, title: p.title, params: p.params })
      assert.equal(o.id, p.id)
      assert.equal(o.component, p.contentComponent, p.id)
      assert.equal(o.tabComponent, p.tabComponent, p.id)
      assert.equal(o.title, p.title, p.id)
      assert.deepEqual(o.params, p.params, p.id)
    }
  })

  test('the content is found by the saved component name', () => {
    for (const p of panels) assert.equal(registry.byComponent(p.contentComponent)?.component, p.contentComponent)
    assert.equal(registry.byComponent('desconhecido')?.id, 'terminal', 'dockview default component = the terminal')
  })

  // What the tab reads in its `init` (main.ts paneTabHost.typeOf): never the saved tab name.
  test('the type of every saved pane is found by its id and params, the one of its content', () => {
    for (const p of panels) assert.equal(registry.bySaved({ id: p.id, params: p.params })?.component, p.contentComponent, p.id)
  })

  test('the previews share a prefix and a tab name: the params say which one it is, in any order of registration', () => {
    const reversed = new PaneRegistry<PaneLayout>()
    for (const l of [...CORE_PANE_LAYOUTS].reverse()) reversed.register(l)
    for (const r of [registry, reversed]) {
      const typeOf = (preview?: Record<string, unknown>): string | undefined => r.bySaved({ id: 'preview:1', title: undefined, params: preview ? { preview } : {} })?.id
      assert.equal(typeOf({ path: 'a.md' }), 'md-preview')
      assert.equal(typeOf({ path: 'a.html', kind: 'html' }), 'html-preview')
      assert.equal(typeOf({ path: 'a.png', kind: 'image' }), 'image-preview')
      assert.equal(typeOf(), 'md-preview', 'no params: the markdown one, as its content always was')
    }
  })

  test('an unknown type, or one whose extension was removed, is the terminal\'s, with no error', () => {
    assert.equal(registry.bySaved({ id: 'gone:1', title: 'Antiga', params: { gone: { any: 1 } } })?.id, 'terminal')
    assert.equal(registry.bySaved({ id: 'gone:1' })?.id, 'terminal')
    const r = coreRegistry()
    const removed = r.register({ id: 'demo', idPrefix: 'demo:', component: 'demo', tabComponent: 'demo-tab', hasSlot: false, remote: 'pc-only', owns: () => true, optionsOf: p => ({ id: p.id, component: 'demo' }) })
    assert.equal(r.bySaved({ id: 'demo:1', params: {} })?.id, 'demo')
    removed.dispose()
    assert.equal(r.bySaved({ id: 'demo:1', params: {} })?.id, 'terminal')
  })

  test('the html preview keeps its page mounted (renderer: always), the markdown one does not', () => {
    const html = panels.find(p => p.contentComponent === 'html-preview')!
    const md = panels.find(p => p.contentComponent === 'md-preview')!
    assert.equal(registry.optionsOf(html).renderer, 'always')
    assert.equal(registry.optionsOf(md).renderer, undefined)
    assert.deepEqual(previewPaneOptions('preview:x', 'C:\\a.html', 'html', undefined).params, { preview: { path: 'C:\\a.html', kind: 'html' } })
  })

  test('missing params get the defaults they always had', () => {
    assert.deepEqual(registry.optionsOf({ id: 'abc123' }).params, { slotId: 'abc123' })
    assert.deepEqual(registry.optionsOf({ id: 'empty:x' }).params, { empty: {} })
    assert.deepEqual(registry.optionsOf({ id: 'note:x' }).params, {})
    assert.deepEqual(registry.optionsOf({ id: 'keybindings:x', params: { stray: 1 } }).params, {})
  })

  test('slotless is the same rule as before, for every id of the fixture and a few more', () => {
    for (const id of [...allPanelIds(fixture), 'abc123', 'note:', 'preview:', 'empty:', 'keybindings:', 'notes', '']) {
      assert.equal(registry.isSlotless(id), isSlotlessPanelId(id), id)
    }
  })

  test('restore with the registry rule = restore with the old rule (pruning keeps the slotless panes)', () => {
    const known = new Set(['a1b2c3d4'])
    const before = planRestore(structuredClone(fixture), known)
    const after = planRestore(structuredClone(fixture), known, id => registry.isSlotless(id))
    assert.deepEqual(after, before)
    assert.deepEqual(after.orphaned, ['e5f6a7b8'])
    assert.ok(allPanelIds(after.layout!).includes('keybindings:mh1k2g0'))
    const untouched = planRestore(fixture, new Set(['a1b2c3d4', 'e5f6a7b8']), id => registry.isSlotless(id))
    assert.equal(untouched.layout!.desks, fixture.desks, 'nothing to prune: the saved desks themselves')
  })
})

describe('pane registry: a board in several places (ids `board:<id>` and `board:<id>@<pad>`)', () => {
  const registry = new PaneRegistry<PaneLayout>()
  for (const l of [...CORE_PANE_LAYOUTS, ...(boardsManifest.contributes?.paneTypes ?? []).map(t => ({ ...t, hasSlot: false }))]) registry.register(l)
  const tab = { id: 'board:b_ab12cd3', title: 'Meu quadro', params: { boardId: 'b_ab12cd3' } }
  const pad = { id: 'board:b_ab12cd3@frame-pads.desk:desk-1', title: 'Meu quadro', params: { boardId: 'b_ab12cd3' } }

  test('both ids are the boards\' type and rebuild with their own id and params', () => {
    for (const p of [tab, pad]) {
      assert.equal(registry.bySaved(p)?.id, 'boards-board', p.id)
      const o = registry.optionsOf(p)
      assert.deepEqual([o.id, o.component, o.params], [p.id, 'boards-board', p.params])
      assert.equal(registry.isSlotless(p.id), true, 'never an orphan')
    }
  })

  test('layout restore keeps both panes: it neither merges them into one nor drops them as orphans', () => {
    const layout = structuredClone(fixture)
    const frames = layout.desks[0]!.frames as unknown as { grid: { root: { data: { data: { views: string[] } }[] } }; views: Record<string, { grid: { root: { data: { data: { views: string[] } }[] } }; panels: Record<string, unknown> }> }
    const view = Object.values(frames.views)[0]!
    for (const p of [tab, pad]) {
      view.grid.root.data[0]!.data.views.push(p.id)
      view.panels[p.id] = { id: p.id, contentComponent: 'boards-board', tabComponent: 'boards-board-tab', title: p.title, params: p.params }
    }
    const plan = planRestore(layout, new Set(['a1b2c3d4', 'e5f6a7b8']), id => registry.isSlotless(id))
    assert.deepEqual(plan.orphaned, [])
    const ids = allPanelIds(plan.layout!)
    assert.ok(ids.includes(tab.id) && ids.includes(pad.id))
    assert.equal(ids.filter(i => i.startsWith('board:')).length, 2)
    const kept = Object.values((plan.layout!.desks[0]!.frames as unknown as typeof frames).views)[0]!.panels as Record<string, { params: unknown }>
    assert.deepEqual(kept[tab.id]?.params, tab.params)
    assert.deepEqual(kept[pad.id]?.params, pad.params)
  })
})

describe('pane registry: registration', () => {
  test('a duplicate id is refused; dispose unregisters', () => {
    const r = new PaneRegistry<PaneLayout>()
    const extra: PaneLayout = { id: 'demo', idPrefix: 'demo:', component: 'demo', tabComponent: 'demo-tab', hasSlot: false, remote: 'pc-only', optionsOf: p => ({ id: p.id, component: 'demo' }) }
    const d = r.register(extra)
    assert.throws(() => r.register(extra))
    assert.equal(r.byId('demo:1')?.id, 'demo')
    assert.equal(r.isSlotless('demo:1'), true)
    d.dispose()
    assert.equal(r.get('demo'), undefined)
    assert.equal(r.isSlotless('demo:1'), false)
  })

  test('the longest prefix wins; `owns` picks among types sharing a prefix', () => {
    const r = coreRegistry()
    r.register({ id: 'deep', idPrefix: 'note:deep:', component: 'deep', tabComponent: 'deep-tab', hasSlot: true, remote: 'pc-only', optionsOf: p => ({ id: p.id, component: 'deep' }) })
    assert.equal(r.byId('note:deep:1')?.id, 'deep')
    assert.equal(r.byId('note:1')?.id, 'note')
    assert.equal(r.bySaved({ id: 'preview:1', params: { preview: { path: 'a.html', kind: 'html' } } })?.id, 'html-preview')
    assert.equal(r.bySaved({ id: 'preview:1', params: { preview: { path: 'a.md' } } })?.id, 'md-preview')
  })
})

describe('vscode-lifecycle port', () => {
  test('toDisposable runs once; DisposableStore disposes each value once and leaks (with a warning) after dispose', () => {
    let n = 0
    const d = toDisposable(() => { n++ })
    d.dispose(); d.dispose()
    assert.equal(n, 1)
    const store = new DisposableStore()
    let m = 0
    const x = toDisposable(() => { m++ })
    store.add(x); store.add(x)
    store.dispose()
    assert.equal(m, 1)
    assert.equal(store.isDisposed, true)
    DisposableStore.DISABLE_DISPOSED_WARNING = true
    let late = 0
    store.add(toDisposable(() => { late++ }))
    DisposableStore.DISABLE_DISPOSED_WARNING = false
    assert.equal(late, 0)
  })

  test('dispose runs every item even when some throw, then rethrows', () => {
    let ran = 0
    const boom = toDisposable(() => { ran++; throw new Error('a') })
    const ok = toDisposable(() => { ran++ })
    assert.throws(() => dispose([boom, ok]), /a/)
    assert.equal(ran, 2)
    const two = [toDisposable(() => { throw new Error('x') }), toDisposable(() => { throw new Error('y') })]
    assert.throws(() => dispose(two), AggregateError)
  })
  test('the old `affinity: desk` is normalized to `placement: main-area` on register', () => {
    const base = { idPrefix: 'old-', component: 'old', tabComponent: 'old-tab', hasSlot: false, optionsOf: () => ({}) } as unknown as PaneLayout
    const r = new PaneRegistry<PaneLayout>()
    r.register({ ...base, id: 'old', affinity: 'desk' })
    r.register({ ...base, id: 'new', placement: 'main-area' })
    r.register({ ...base, id: 'free' })
    assert.equal(r.get('old')?.placement, 'main-area')
    assert.equal(r.get('new')?.placement, 'main-area')
    assert.equal(r.get('free')?.placement, undefined)
  })
})
