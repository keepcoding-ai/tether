// Four fixed drawers (variant F of the study "Várias gavetas"): the ⚡ toggles the ACTIVE drawer (the last one used), Ctrl+`
// the DEFAULT one (the star), Ctrl+K 1…4 drawer n; the inline mode shows one ⚡ per drawer in use and never none; names,
// default and mode are settings (drawer-prefs.ts over settings.json), the drawer's own key a binding of keybindings.json; the
// one drawer of before is the first, its content kept. The window is the stand-in of app.drawer-desk.test.ts in miniature:
// the real rules main.ts runs (toggleStep, isInFront, the command table, the chord dispatcher).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { appCommands, type CommandHost } from '../../app/renderer/app-commands.ts'
import { ChordDispatcher, type DispatchEvent } from '../../app/renderer/chord-dispatch.ts'
import { CommandRegistry, type CommandContext } from '../../app/renderer/commands.ts'
import { createDrawerPrefs } from '../../app/renderer/drawer-prefs.ts'
import {
  ActiveDrawer, DEFAULT_DRAWER_COMMAND, drawerIdOf, drawerNumberOf, drawerOfCommand, drawerToggleCommand, isEmptyDrawer,
  drawerKeyEdit, drawerKeyLabels, popupKeyLabel, drawerTrailParts, DRAWER_ROW_ICONS, judgeDrawerKey, ownKeysOf, stripBolts, withDrawerKey, writeDrawerKeys, type BoltInput,
} from '../../app/renderer/drawers-rules.ts'
import { allPanelIds, DRAWER_DESK_ID, DRAWER_DESK_IDS, drawerDesksOf, emptyDesk, isDrawerDeskId, migrateLayout, pruneLayoutV2, withDrawerDesks, type DrawerLayout, type Layout } from '../../app/renderer/layout.ts'
import { ReturnPlaces, toggleStep, type Place } from '../../app/renderer/return-place-rules.ts'
import { BARE_KEY_MESSAGE, bareKeyIssue, formatKeys, KeyTable, resolvedDefaults, sameKeys } from '../../app/renderer/shortcuts.ts'
import { deskTokens, deskTokensOf } from '../../app/renderer/desks.ts'
import { contrast, deskBackground, hexLuminance, HUE_NAMES, MIN_CONTRAST, oklchLuminance, schemeVars, specialDeskColors } from '../../app/shared/palette.ts'
import { isInFront, type PillTarget } from '../../app/renderer/system-pill-rules.ts'
import { CORE_SETTINGS } from '../../app/shared/core-settings.ts'
import { DRAWER_COUNT, DRAWER_DEFAULT_KEY, DRAWER_MODE_KEY, DRAWER_NAME_MAX, defaultDrawerPrefs, drawerNameKey, readDrawerPrefs } from '../../app/shared/drawer-settings.ts'
import { EMPTY_PANEL_PREFIX } from '../../app/shared/empty.ts'
import { ConfigurationRegistry } from '../../app/shared/vscode-configuration-registry.ts'

const [D1, D2, D3, D4] = DRAWER_DESK_IDS as [string, string, string, string]
const DRAWERS: PillTarget[] = DRAWER_DESK_IDS.map(id => ({ kind: 'desk', id }))

/** A window with two queue desks and the four drawers; `toggle` is main.ts toggleTarget, `front` its ActiveDrawer. */
class Window {
  active = 'd1'
  readonly places = new ReturnPlaces()
  readonly activeDrawer = new ActiveDrawer()
  readonly queue = ['d1', 'd2']
  readonly panes: Record<string, string[]> = { d1: ['a'], d2: ['b'], [D1]: ['sh'], [D2]: [], [D3]: [], [D4]: [] }

  private now(): Place {
    const pane = this.panes[this.active]![0]
    return { desk: this.active, index: this.queue.indexOf(this.active), ...(pane ? { pane, deskPane: pane } : {}) }
  }

  switchTo(id: string): void {
    this.active = id
    this.activeDrawer.front(id)
    this.places.note(this.now(), DRAWERS, 6)
  }

  toggle(id: string): void {
    const target = DRAWERS.find(t => t.id === id)!
    const pane = this.panes[this.active]![0]
    const step = toggleStep(this.places, target, DRAWERS, {
      now: this.now(), limit: 6,
      world: { queue: this.queue.map(q => ({ id: q })), system: [...DRAWER_DESK_IDS], returnDesk: 'd1', panes: d => this.panes[d] ?? [], active: d => this.panes[d]?.[0], inPad: () => false },
      inFront: isInFront(target, DRAWERS, { desk: this.active, ...(pane ? { deskPane: pane, focused: pane } : {}) }),
    })
    if (step.act === 'go') this.switchTo(id)
    else if (step.act === 'back') this.switchTo(step.to.desk)
  }

  /** A click on the ⚡ of the menu mode: the active drawer's. */
  bolt(): void { this.toggle(this.activeDrawer.current) }
}

/** The command table over a window: the default drawer is `def()`. */
function registryOf(w: Window, def: () => number): CommandRegistry {
  const host = new Proxy({
    toggleDrawer: () => { w.toggle(drawerIdOf(def())) },
    toggleDrawerNumber: (n: number) => { w.toggle(drawerIdOf(n)) },
  } as Partial<CommandHost>, { get: (t, k) => (k in t ? t[k as keyof CommandHost] : () => undefined) }) as CommandHost
  const ctx: CommandContext = { pane: true, desks: 2, drawerOpen: false, focus: 'terminal' }
  const registry = new CommandRegistry(() => ({ ...ctx, drawerOpen: isDrawerDeskId(w.active) }))
  registry.register(...appCommands(host))
  return registry
}

const key = (code: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): DispatchEvent =>
  ({ code, key: code.replace(/^Key|^Digit/, ''), ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: false })

describe('four fixed drawers', () => {
  test('four ids, numbered 1…4, the first the one drawer of before; named "Gaveta n" until renamed', () => {
    assert.equal(DRAWER_COUNT, 4)
    assert.deepEqual(DRAWER_DESK_IDS, [DRAWER_DESK_ID, 'drawer-2', 'drawer-3', 'drawer-4'])
    assert.deepEqual(DRAWER_DESK_IDS.map(drawerNumberOf), [1, 2, 3, 4])
    assert.equal(drawerNumberOf('desk-1'), undefined)
    assert.ok(DRAWER_DESK_IDS.every(isDrawerDeskId))
    assert.deepEqual(defaultDrawerPrefs().names, ['Gaveta 1', 'Gaveta 2', 'Gaveta 3', 'Gaveta 4'])
  })

  test('every layout has all four, even a file that never had them', () => {
    const { layout } = migrateLayout({ v: 4, desks: [emptyDesk()], activeDesk: 'desk-1', drawer: null, sidebars: { left: [], right: [], pads: {} }, systemDesks: {} })!
    const drawers = drawerDesksOf(layout)
    assert.deepEqual(Object.keys(drawers), [...DRAWER_DESK_IDS])
    for (const d of Object.values(drawers)) assert.ok(d.frames.grid.root, 'an empty drawer is a desk with one frame')
  })

  test('a command per drawer, "Gaveta n: abrir/fechar", for the shortcuts screen', () => {
    const titles = appCommands({} as CommandHost).filter(c => /^drawer\.toggle\.\d$/.test(c.id)).map(c => [c.id, c.title])
    assert.deepEqual(titles, [1, 2, 3, 4].map(n => [drawerToggleCommand(n), `Gaveta ${n}: abrir/fechar`]))
  })
})

describe('the ⚡ toggles the active drawer, the last one used', () => {
  test('click: there and back; the active one starts as the first', () => {
    const w = new Window()
    w.bolt()
    assert.equal(w.active, D1)
    w.bolt()
    assert.equal(w.active, 'd1')
  })

  test('a drawer opened some other way becomes the active one: the ⚡ opens it from then on', () => {
    const w = new Window()
    w.toggle(D3)
    w.toggle(D3)
    assert.equal(w.active, 'd1')
    assert.equal(w.activeDrawer.current, D3)
    w.bolt()
    assert.equal(w.active, D3)
  })

  test('opening a drawer with another on screen swaps them; the way back is still the desk of before', () => {
    const w = new Window()
    w.switchTo('d2')
    w.toggle(D1)
    w.toggle(D2)
    assert.equal(w.active, D2, 'one drawer on screen at a time')
    w.bolt()
    assert.equal(w.active, 'd2')
  })

  test('the menu mode shows one ⚡, the active drawer\'s, pressed while it is on screen', () => {
    const input: BoltInput = { mode: 'menu', drawers: DRAWER_DESK_IDS.map(id => ({ id, empty: false })), defaultId: D1, activeId: D3, onScreen: 'd1' }
    assert.deepEqual(stripBolts(input), [{ id: D3, open: false }])
    assert.deepEqual(stripBolts({ ...input, onScreen: D3 }), [{ id: D3, open: true }])
  })
})

describe('Ctrl+` opens the default drawer; the star changes it', () => {
  test('Ctrl+` there and back, on the starred drawer', async () => {
    const w = new Window()
    let def = 1
    const registry = registryOf(w, () => def)
    await registry.run(DEFAULT_DRAWER_COMMAND, 'key')
    assert.equal(w.active, D1)
    await registry.run(DEFAULT_DRAWER_COMMAND, 'key')
    assert.equal(w.active, 'd1')
    def = 2 // the star on Gaveta 2
    await registry.run(DEFAULT_DRAWER_COMMAND, 'key')
    assert.equal(w.active, D2)
    assert.equal(drawerOfCommand(DEFAULT_DRAWER_COMMAND, 4), D4)
  })

  test('the star is a setting: the menu writes it, the cache moves at once, Ctrl+` follows', async () => {
    const api = fakeSettings()
    const prefs = createDrawerPrefs(api)
    await prefs.refresh()
    const told: number[] = []
    prefs.onChange(p => told.push(p.default))
    prefs.setDefault(3)
    assert.equal(prefs.get().default, 3)
    assert.deepEqual(api.writes, [[DRAWER_DEFAULT_KEY, 3]])
    assert.deepEqual(told, [3])
    assert.equal(drawerOfCommand(DEFAULT_DRAWER_COMMAND, prefs.get().default), D3)
  })
})

describe('Ctrl+K 1…4 toggle drawer n', () => {
  const table = new KeyTable(resolvedDefaults(false))

  test('each drawer\'s default key is Ctrl+K and its number, used by nothing else', () => {
    for (const n of [1, 2, 3, 4]) {
      const bs = table.bindingsOf(drawerToggleCommand(n))
      assert.deepEqual(bs.map(b => formatKeys(b.keys)), [`ctrl+k ${n}`])
      assert.deepEqual(table.usersOf(bs[0]!.keys, bs[0]!.where, drawerToggleCommand(n)), [], 'free')
    }
  })

  test('Ctrl+K then 3, from a terminal: drawer 3 there; again: back', async () => {
    const w = new Window()
    const registry = registryOf(w, () => 1)
    const d = new ChordDispatcher({ table: () => table })
    const press = async (): Promise<void> => {
      assert.equal(d.press(key('KeyK', { ctrl: true }), 'terminal').type, 'prefix')
      const r = d.press(key('Digit3'), 'terminal')
      assert.equal(r.type, 'run')
      if (r.type === 'run') { assert.equal(r.command, 'drawer.toggle.3'); await registry.run(r.command, 'key') }
    }
    await press()
    assert.equal(w.active, D3)
    await press()
    assert.equal(w.active, 'd1')
  })
})

describe('the inline mode: one ⚡ per drawer in use, never none', () => {
  const panes: Record<string, string[]> = { [D1]: [], [D2]: [`${EMPTY_PANEL_PREFIX}x`], [D3]: ['agent-1'], [D4]: [`${EMPTY_PANEL_PREFIX}y`, 'shell-2'] }
  const input = (p: Record<string, string[]>, extra: Partial<BoltInput> = {}): BoltInput => ({
    mode: 'inline', drawers: DRAWER_DESK_IDS.map(id => ({ id, empty: isEmptyDrawer(p[id]!) })), defaultId: D1, activeId: D1, onScreen: 'd1', ...extra,
  })

  test('empty = nothing but the "Vazio" pane (or nothing)', () => {
    assert.ok(isEmptyDrawer([]))
    assert.ok(isEmptyDrawer([`${EMPTY_PANEL_PREFIX}a`, `${EMPTY_PANEL_PREFIX}b`]))
    assert.ok(!isEmptyDrawer([`${EMPTY_PANEL_PREFIX}a`, 'slot-1']))
  })

  test('an empty drawer has no ⚡: it stays in the menu only', () => {
    assert.deepEqual(stripBolts(input(panes)).map(b => b.id), [D3, D4])
  })

  test('all empty: the default drawer\'s ⚡ (the capsule never loses the way in)', () => {
    const none = { [D1]: [], [D2]: [`${EMPTY_PANEL_PREFIX}x`], [D3]: [], [D4]: [] }
    assert.deepEqual(stripBolts(input(none, { defaultId: D2 })), [{ id: D2, open: false }])
    assert.deepEqual(stripBolts(input(none, { defaultId: D2, onScreen: D2 })), [{ id: D2, open: true }])
  })

  test('the ⚡ of the drawer on screen is pressed', () => {
    assert.deepEqual(stripBolts(input(panes, { onScreen: D4 })), [{ id: D3, open: false }, { id: D4, open: true }])
  })
})

describe('names, default and mode are settings', () => {
  test('the core settings declare them in "Gavetas"; invalid values read as the defaults', () => {
    const r = new ConfigurationRegistry()
    r.registerConfiguration(CORE_SETTINGS)
    assert.equal(r.schemaAt(DRAWER_DEFAULT_KEY)?.section, 'Gavetas')
    assert.equal(r.readAt({}, drawerNameKey(2)), 'Gaveta 2')
    assert.equal(r.readAt({ drawers: { mode: 'inline' } }, DRAWER_MODE_KEY), 'inline')
    assert.equal(r.readAt({ drawers: { default: 9 } }, DRAWER_DEFAULT_KEY), 1)
    const read = readDrawerPrefs(k => ({ [drawerNameKey(1)]: '  Rascunhos ', [DRAWER_DEFAULT_KEY]: 7, [DRAWER_MODE_KEY]: 'x' } as Record<string, unknown>)[k])
    assert.deepEqual(read, { names: ['Rascunhos', 'Gaveta 2', 'Gaveta 3', 'Gaveta 4'], default: 1, mode: 'menu' })
  })

  test('rename: trimmed, cut at the maximum, empty is the default name; written to settings.json', async () => {
    const api = fakeSettings()
    const prefs = createDrawerPrefs(api)
    await prefs.refresh()
    prefs.rename(2, '  Deploy  ')
    assert.equal(prefs.get().names[1], 'Deploy')
    prefs.rename(3, 'x'.repeat(40))
    assert.equal(prefs.get().names[2], 'x'.repeat(DRAWER_NAME_MAX))
    prefs.rename(2, '   ')
    assert.equal(prefs.get().names[1], 'Gaveta 2')
    assert.deepEqual(api.writes.map(w => w[0]), [drawerNameKey(2), drawerNameKey(3), drawerNameKey(2)])
  })

  test('persisted: a new window reads names, default and mode back; an edit on disk is followed', async () => {
    const api = fakeSettings()
    const first = createDrawerPrefs(api)
    await first.refresh()
    first.rename(1, 'Rápida'); first.setDefault(4); first.setMode('inline')
    const again = createDrawerPrefs(api)
    await again.refresh()
    assert.deepEqual(again.get(), { names: ['Rápida', 'Gaveta 2', 'Gaveta 3', 'Gaveta 4'], default: 4, mode: 'inline' })
    api.values[DRAWER_MODE_KEY] = 'menu'
    api.changed(['drawers.mode'])
    await new Promise(r => setTimeout(r, 0))
    assert.equal(again.get().mode, 'menu')
    first.dispose(); again.dispose()
  })
})

describe('a drawer\'s own key (the menu\'s "editar atalho")', () => {
  const defaults = resolvedDefaults(false)
  const ctrlAlt = (code: string): { ctrl: true; alt: true; code: string } => ({ ctrl: true, alt: true, code })

  test('a key without Ctrl or Alt is refused; Ctrl+K alone is the prefix; a key of another command is told', () => {
    assert.deepEqual(judgeDrawerKey({ code: 'KeyG' }, defaults, 'drawer.toggle.2'), { kind: 'needs-modifier', message: BARE_KEY_MESSAGE })
    assert.deepEqual(judgeDrawerKey({ ctrl: true, code: 'KeyK' }, defaults, 'drawer.toggle.2'), { kind: 'prefix' })
    const taken = judgeDrawerKey({ ctrl: true, code: 'Backquote' }, defaults, 'drawer.toggle.2')
    assert.equal(taken.kind, 'taken')
    if (taken.kind === 'taken') assert.deepEqual(taken.commands, ['drawer.toggle'])
    assert.equal(judgeDrawerKey(ctrlAlt('KeyG'), defaults, 'drawer.toggle.2').kind, 'ok')
  })

  test('recorded: one more binding beside Ctrl+K n; recording again replaces it; Backspace removes it', () => {
    const cmd = 'drawer.toggle.2'
    let table = withDrawerKey(defaults, defaults, cmd, [ctrlAlt('KeyG')])
    assert.deepEqual(table.filter(b => b.command === cmd).map(b => formatKeys(b.keys)), ['ctrl+k 2', 'ctrl+alt+g'])
    table = withDrawerKey(table, defaults, cmd, [ctrlAlt('KeyH')])
    assert.deepEqual(ownKeysOf(table, defaults, cmd).map(b => formatKeys(b.keys)), ['ctrl+alt+h'])
    table = withDrawerKey(table, defaults, cmd, null)
    assert.deepEqual(table.filter(b => b.command === cmd).map(b => formatKeys(b.keys)), ['ctrl+k 2'])
  })

  test('"Usar mesmo assim" takes the key from its owner', () => {
    const keys = [{ ctrl: true, shift: true, code: 'KeyG' }]
    const table = withDrawerKey(defaults, defaults, 'drawer.toggle.3', keys)
    const users = table.filter(b => sameKeys(b.keys, keys)).map(b => b.command)
    assert.deepEqual(users, ['drawer.toggle.3'], 'the alias of Ctrl+` lost it')
  })
})

describe('writing the own key fails out loud, never only in the console', () => {
  test('the extension off: the menu\'s "Editar atalho" is disabled and says why', () => {
    assert.deepEqual(drawerKeyEdit(true), { disabled: false })
    const off = drawerKeyEdit(false)
    assert.equal(off.disabled, true)
    assert.match(off.hint!, /Atalhos de teclado está desligada/)
    assert.match(off.hint!, /Ligue-a em Extensões/)
  })

  test('the extension off: the notice names the drawer, the cause and the next step', async () => {
    assert.equal(await writeDrawerKeys('Gaveta 2', '[]', undefined),
      'Não deu para gravar o atalho da Gaveta 2: a extensão Atalhos de teclado está desligada. Ligue-a em Extensões e tente de novo.')
  })

  test('a write that answers an error, or throws, is told with its message; a good one says nothing', async () => {
    const refused = await writeDrawerKeys('Deploy', '[]', async () => ({ ok: false, message: 'EPERM' }))
    assert.match(refused!, /^Não deu para gravar o atalho da Deploy: .*\(EPERM\)\. .*tente de novo\.$/)
    const thrown = await writeDrawerKeys('Gaveta 3', '[]', async () => { throw new Error('canal fechado') })
    assert.match(thrown!, /Gaveta 3: .*\(canal fechado\)/)
    let written = ''
    assert.equal(await writeDrawerKeys('Gaveta 1', '[x]', async t => { written = t; return { ok: true } }), undefined)
    assert.equal(written, '[x]')
  })
})

describe('the one drawer of before is drawer 1, without loss', () => {
  const frames = (ids: string[]): DrawerLayout => {
    const d = emptyDesk(DRAWER_DESK_ID, 'Gaveta')
    if (!ids.length) return { frames: d.frames, activeFrame: d.activeFrame }
    const panels = Object.fromEntries(ids.map(id => [id, { id, contentComponent: 'terminal', title: id }]))
    const view = { grid: { root: { type: 'branch', data: [{ type: 'leaf', data: { views: ids, activeView: ids[0], id: '1' }, size: 800 }], size: 1200 }, width: 1200, height: 800, orientation: 'HORIZONTAL' }, panels }
    return { frames: { grid: d.frames.grid, views: { 'frame-1': view as unknown as DrawerLayout['frames']['views'][string] } }, activeFrame: 'frame-1' }
  }
  const oldFile = (): Layout => ({ v: 4, desks: [emptyDesk()], activeDesk: 'desk-1', drawer: frames(['x', 'y']), sidebars: { left: [], right: [], pads: {} }, systemDesks: {} } as unknown as Layout)

  test('its content is the same object under the first id; the other three are empty; the file keeps it in `drawer`', () => {
    const raw = JSON.parse(JSON.stringify(oldFile())) as Layout
    const { layout } = migrateLayout(raw)!
    const drawers = drawerDesksOf(layout)
    assert.deepEqual(drawers[D1], raw.drawer)
    for (const id of [D2, D3, D4]) assert.deepEqual(Object.keys(drawers[id]!.frames.views), [], `${id} empty`)
    const out = withDrawerDesks(layout, drawers)
    assert.deepEqual(out.drawer, raw.drawer, 'drawer 1 stays where an older build finds it')
    assert.deepEqual(Object.keys(out.moreDrawers ?? {}), [D2, D3, D4])
  })

  test('the other drawers round-trip through the file, are pruned, and their panes count as the layout\'s', () => {
    const { layout } = migrateLayout(JSON.parse(JSON.stringify(oldFile())))!
    const out = withDrawerDesks(layout, { ...drawerDesksOf(layout), [D3]: frames(['z']) })
    const again = migrateLayout(JSON.parse(JSON.stringify(out)))!.layout
    assert.deepEqual(Object.keys(drawerDesksOf(again)[D3]!.frames.views['frame-1']!.panels), ['z'])
    assert.deepEqual(allPanelIds(again).sort(), ['x', 'y', 'z'])
    const pruned = pruneLayoutV2(again, new Set(['x']))
    assert.equal(pruned.kept, 1)
    assert.deepEqual(Object.keys(drawerDesksOf(pruned.layout)[D3]!.frames.views['frame-1']?.panels ?? {}), [])
    assert.deepEqual(Object.keys(drawerDesksOf(pruned.layout)[D1]!.frames.views['frame-1']!.panels), ['x'])
  })

  test('a pane lives in one place: an id drawer 1 holds is dropped from drawer 3', () => {
    const { layout } = migrateLayout(JSON.parse(JSON.stringify(oldFile())))!
    const out = withDrawerDesks(layout, { ...drawerDesksOf(layout), [D3]: frames(['x', 'z']) })
    const pruned = pruneLayoutV2(out, new Set(['x', 'y', 'z']))
    assert.deepEqual(Object.keys(drawerDesksOf(pruned.layout)[D3]!.frames.views['frame-1']!.panels), ['z'])
  })
})

/** settings.json in memory behind the app's settings channels. */
function fakeSettings(): Parameters<typeof createDrawerPrefs>[0] & { values: Record<string, unknown>; writes: [string, unknown][]; changed(keys: string[]): void } {
  const values: Record<string, unknown> = {}
  const writes: [string, unknown][] = []
  const listeners = new Set<(keys: string[]) => void>()
  return {
    values, writes,
    changed: (keys: string[]) => { for (const l of listeners) l(keys) },
    settingsList: async () => ({ entries: Object.entries(values).map(([key, value]) => ({ key, value })) }) as never,
    settingsSet: async (k: string, v: unknown) => { values[k] = v; writes.push([k, v]); return { ok: true } as never },
    onSettingsChanged: (l: (keys: string[]) => void) => { listeners.add(l); return () => { listeners.delete(l) } },
  } as never
}

describe('one rule for the drawer key and the Atalhos screen', () => {
  const defaults = resolvedDefaults(false)

  test('F2 is accepted by both; a bare letter is refused by both with the same message', () => {
    assert.equal(judgeDrawerKey({ code: 'F2' }, [], 'drawer.toggle.1').kind, 'ok')
    assert.equal(bareKeyIssue({ code: 'F2' }), undefined)
    assert.equal(bareKeyIssue({ code: 'F24' }), undefined)
    const v = judgeDrawerKey({ code: 'KeyG' }, defaults, 'drawer.toggle.1')
    assert.equal(v.kind, 'needs-modifier')
    if (v.kind === 'needs-modifier') assert.equal(v.message, BARE_KEY_MESSAGE)
    assert.equal(bareKeyIssue({ code: 'KeyG' }), BARE_KEY_MESSAGE)
    assert.equal(bareKeyIssue({ code: 'F25' }), BARE_KEY_MESSAGE)
    assert.equal(bareKeyIssue({ shift: true, code: 'F2' }), undefined)
  })

  test('a drawer whose own key is also the first hint shows F1 once', () => {
    assert.deepEqual(drawerKeyLabels(['F1', 'Ctrl+`', 'F1']), ['F1', 'Ctrl+`'])
    assert.deepEqual(drawerKeyLabels(['', 'F1']), ['F1'])
  })
})

describe('the drawers\' menu row: what varies first, the fixed icons after', () => {
  test('keys and the "aberta" mark come before the icons, and every row has the same icons', () => {
    const rows = [drawerTrailParts(false, 0), drawerTrailParts(true, 0), drawerTrailParts(false, 3), drawerTrailParts(true, 2)]
    for (const parts of rows) {
      const firstIcon = parts.findIndex(p => DRAWER_ROW_ICONS.includes(p as never))
      assert.ok(parts.slice(0, firstIcon).every(p => p === 'open' || p === 'key'), 'variable parts first')
      assert.deepEqual(parts.slice(firstIcon), [...DRAWER_ROW_ICONS], 'the icons close the row, in the same order')
    }
    assert.equal(new Set(rows.map(r => r.filter(p => DRAWER_ROW_ICONS.includes(p as never)).length)).size, 1)
  })
})

describe('the special desks wear one neutral grey', () => {
  test('the four drawers and the Browser resolve to the same token, which is not in the work desks\' palette', () => {
    const tokens = [...DRAWER_DESK_IDS, 'browser'].map(() => deskTokensOf({ color: 'blue' }, true))
    assert.equal(tokens.length, 5)
    assert.equal(new Set(tokens.map(t => t.fill)).size, 1)
    assert.equal(tokens[0]!.fill, 'var(--special-desk)')
    assert.ok(!(HUE_NAMES as readonly string[]).includes('special-desk'))
    assert.ok(!HUE_NAMES.some(h => tokens[0]!.fill === deskTokens(h).fill))
    assert.notEqual(deskTokensOf({ color: 'blue' }, false).fill, tokens[0]!.fill)
  })

  test('the grey is generated for both schemes, inverted, and readable on the desk ground', () => {
    assert.match(schemeVars('dark'), /--special-desk:oklch\(0\.74/)
    assert.match(schemeVars('light'), /--special-desk:oklch\(0\.42/)
    for (const scheme of ['dark', 'light'] as const) {
      const c = specialDeskColors(scheme)
      assert.ok(contrast(oklchLuminance(c.text), hexLuminance(deskBackground(scheme))) >= MIN_CONTRAST, `${scheme} text`)
    }
    assert.ok(specialDeskColors('dark').fill.l > specialDeskColors('light').fill.l)
  })
})

describe('the popup header\'s key chip: the first own key, else the default, else none', () => {
  test('own key F2, default Ctrl+K 2, none', () => {
    assert.equal(popupKeyLabel(['F2', 'F4'], 'Ctrl+K 2'), 'F2')
    assert.equal(popupKeyLabel([], 'Ctrl+K 2'), 'Ctrl+K 2')
    assert.equal(popupKeyLabel([], ''), '', 'the Browser with no key: no chip')
    assert.equal(popupKeyLabel(['F3'], ''), 'F3', 'the Browser with an own key')
  })
})
