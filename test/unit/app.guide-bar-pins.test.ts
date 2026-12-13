// Every guide's bar with a "⋮" reads the guide's tab menu after its own rows, by one rule (ActionBarOptions.tabRows, resolved by
// bar-menu-rows.ts barRowsOf): any row the person pins in the "⋮" becomes a button of the bar, with the row's icon and the row's
// action, and with nothing written Espiar comes pinned (Link and the close of the tab menu do not). The bar's own rows keep their
// pins. The "⋮" opens the very rows the bar resolves, so the menu cannot show a pin the bar does not draw.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { barMenuRows, barRowsOf, barStrip } from '../../app/renderer/bar-menu-rows.ts'
import type { ContextMenuEntry, ContextMenuItem } from '../../app/renderer/ext-api.ts'

const run = (): void => {}
const written = (surface: string, ids: string[]) => ({ version: 1 as const, menus: { [surface]: { pins: ids.map(id => ({ id })) } } })
const ids = (rows: readonly { id: string }[]): string[] => rows.map(r => r.id).sort()
const src = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')

/** The rows every guide's tab menu carries (main.ts tabMenuData): Renomear…, Espiar and the link pinned by the app, the close. */
const rename: ContextMenuItem = { id: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run: () => {} }
const peek: ContextMenuItem = { id: 'tab.peek', icon: 'eye', label: 'Espiar', pin: 'icon', run }
const link: ContextMenuItem = { id: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', pin: 'icon', run }

/** A browser tab: its bar's rows (browser tabMenuEntries with the bar's pins) and the guide's tab menu, which repeats them. */
const BROWSER_SURFACE = 'ext:browser:bar'
const browserOwn: ContextMenuEntry[] = [
  { id: 'browser.take', icon: 'hand-grabbing', label: 'Assumir', group: 'agent', pin: 'highlight', run },
  'sep',
  { id: 'browser.copy-pane-link', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', pin: 'icon', run },
  'sep',
  { id: 'browser.close-tab', sameAs: 'pane.close', icon: 'x', label: 'Fechar guia', pin: 'primary', run },
]
const browserTab: ContextMenuEntry[] = [
  rename,
  { id: 'browser.take', icon: 'hand-grabbing', label: 'Assumir', group: 'agent', pin: 'primary', run },
  { id: 'browser.copy-pane-link', sameAs: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', run },
  peek,
  { id: 'browser.move', sameAs: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run },
  'sep',
  { id: 'browser.close-tab', sameAs: 'pane.close', icon: 'x', label: 'Fechar guia', pin: 'primary', run },
]

/** A terminal's (or an agent's) status bar: its three rows, and the slot's tab menu in groups (main.ts slotGroupedEntries). */
const TERMINAL_SURFACE = 'panel-status'
const terminalOwn: ContextMenuEntry[] = [
  { id: 'pane.switch-profile', icon: 'swap', label: 'Trocar perfil', pin: 'icon', run },
  { id: 'pane.open-folder', icon: 'folder-open', label: 'Abrir pasta', pin: 'icon', run },
  { id: 'pane.copy-folder', icon: 'copy', label: 'Copiar pasta', pin: 'icon', run },
]
const terminalTab: ContextMenuEntry[] = [
  rename,
  { id: 'pane.restart', icon: 'arrow-clockwise', label: 'Reiniciar', run },
  { id: 'tab.group.folder', icon: 'folder', label: 'Pasta e link', children: [link, { id: 'pane.copy-folder', icon: 'copy', label: 'Copiar pasta', run }, { id: 'pane.open-folder', icon: 'folder-open', label: 'Abrir pasta no Explorer', run }], run },
  peek,
  'sep',
  { id: 'pane.close', icon: 'x', label: 'Fechar painel…', pin: 'primary', run },
]

/** A note's strip: its own rows, then the tab's (note-strip.ts menuRows, the same rule). */
const NOTE_SURFACE = 'ext:note:note-strip'
const noteOwn: ContextMenuEntry[] = [{ id: 'note.strip-language', icon: 'translate', label: 'Linguagem', pin: 'icon', run }]
const noteTab: ContextMenuEntry[] = [rename, peek, link, 'sep', { id: 'tab.close', icon: 'x', label: 'Fechar nota', pin: 'primary', run }]

/** A channel's tab before its channel loads: no pinned rows of its own yet (ext.channels-bar-pins.test.ts has them), the tab menu is all its "⋯" carries. */
const CHANNEL_SURFACE = 'ext:channels:pane-bar'
const channelTab: ContextMenuEntry[] = [
  rename,
  { id: 'channels.rename', icon: 'pencil-simple', label: 'Renomear canal…', run },
  peek,
  link,
  'sep',
  { id: 'pane.close', icon: 'x', label: 'Fechar painel…', pin: 'primary', run },
]

const GUIDES = [
  { name: 'channel', surface: CHANNEL_SURFACE, rows: barRowsOf({ entries: () => [], tabRows: () => channelTab }), preset: [] as string[] },
  { name: 'browser', surface: BROWSER_SURFACE, rows: barRowsOf({ entries: () => browserOwn, tabRows: () => browserTab }), preset: ['browser.close-tab', 'browser.copy-pane-link', 'browser.take'] },
  { name: 'terminal', surface: TERMINAL_SURFACE, rows: barRowsOf({ entries: () => terminalOwn, tabRows: () => terminalTab }), preset: ['pane.copy-folder', 'pane.open-folder', 'pane.switch-profile'] },
  { name: 'note', surface: NOTE_SURFACE, rows: barMenuRows(noteOwn, noteTab), preset: ['note.strip-language'] },
]

for (const g of GUIDES) {
  test(`${g.name}: a row pinned in the "⋮" becomes a button of the bar, with the row's icon and action`, () => {
    const strip = barStrip(g.rows, written(g.surface, ['pane.rename']), g.surface).strip
    assert.deepEqual(ids(strip), ['pane.rename', ...g.preset, 'tab.peek'].sort(), 'the written pin, plus the preset pins the person never unpinned')
    const pinned = strip.find(r => r.id === 'pane.rename')!
    assert.equal(pinned.item.icon, 'pencil-simple')
    assert.equal(pinned.item.run, rename.run, 'the very action of the menu\'s row')
    const only = barStrip(g.rows, { version: 1 as const, menus: { [g.surface]: { pins: [{ id: 'pane.rename' }], unpinned: [...g.preset, 'tab.peek'] } } }, g.surface).strip
    assert.deepEqual(ids(only), ['pane.rename'], 'with the preset ids unpinned, only the written pin is left')
  })

  test(`${g.name}: with nothing written the bar shows its own preset and Espiar; the tab menu's Link and close are not pinned`, () => {
    const pins = ids(barStrip(g.rows, { version: 1 }, g.surface).strip)
    assert.deepEqual(pins, [...g.preset, 'tab.peek'].sort())
  })
}

test('a bar that is no guide\'s (no tabRows) keeps only its own rows', () => {
  assert.deepEqual(barRowsOf({ entries: () => terminalOwn }), terminalOwn)
})

test('the action bar reads its rows through barRowsOf and its "⋮" opens those very rows on a guide\'s bar', () => {
  const s = src('app/renderer/action-bar.ts')
  assert.match(s, /const entries = barRowsOf\(o\)/)
  assert.match(s, /o\.openMenu\(\.\.\.at\(more\), more, o\.tabRows \? barRowsOf\(o\) : undefined\)/)
})

test('every guide\'s bar with a "⋮" declares the guide\'s tab menu', () => {
  assert.match(src('extensions/browser/renderer.ts'), /surface: \{ id: 'ext:browser:bar'[^\n]*\n\s*entries: \(\) => this\.barEntries\(\),\r?\n\s*tabRows: /)
  assert.match(src('app/renderer/panel.ts'), /tabRows: \(\) => \(this\.slotId \? this\.host\.tabEntries\(this\.slotId\) : \[\]\)/)
  assert.match(src('extensions/boards/renderer/board-pane.ts'), /tabRows: \(\) => /)
  assert.match(src('extensions/issues/renderer/issue-pane.ts'), /tabRows: \(\) => /)
  assert.match(src('extensions/processes/renderer.ts'), /tabRows: /)
  const channel = src('extensions/channels/renderer/channel-pane.ts')
  assert.match(channel, /moreClass: 'ch-act ch-more',\s*entries: \(\) => this\.barRows\(paneId\)[^\n]*,\s*tabRows: \(\) => host\.tabRows\?\.\(paneId\) \?\? \[\],/, 'the channel tab\'s "⋯" is an action bar with its pinned rows and the tab menu')
  assert.match(src('extensions/channels/renderer/local-panes.ts'), /tabRows: paneId => ui\.panes\.tabMenuEntries\(paneId\)/)
})

test('one "⋯" per guide carries the tab menu: the browser\'s navigation lists only its own rows', () => {
  const s = src('extensions/browser/renderer.ts')
  assert.match(s, /rows \?\? this\.navEntries\(\), opener, barMenu\('nav'\)/)
  assert.doesNotMatch(s, /\.\.\.this\.navEntries\(\), 'sep', \.\.\.wholeTabMenu/)
})
