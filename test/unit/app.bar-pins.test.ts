// Every row the person pins in a bar's "⋮" becomes a button of that bar, whatever the row (app/renderer/bar-menu-rows.ts):
// the bar resolves its pins against the same rows its "⋮" lists. The note's strip runs for real (support/note-panel-rig.ts);
// the pins are resolved as the action bar resolves them (`barStrip`).
import { afterEach, beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { liveBarList, Rig } from './support/note-panel-rig.ts'
import { barMenuRows, barStrip } from '../../app/renderer/bar-menu-rows.ts'
import type { ContextMenuEntry } from '../../app/renderer/ext-api.ts'

const NOTE_STRIP_SURFACE = 'ext:note:note-strip'
const run = (): void => {}
/** The note's tab menu as main hands it to the extension: Renomear…, Espiar (pinned by the app), Mover…, the close. */
const TAB_ROWS: ContextMenuEntry[] = [
  { id: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run },
  { id: 'tab.emblem', icon: 'tag', label: 'Emblema…', run },
  { id: 'tab.peek', icon: 'eye', label: 'Espiar', pin: 'icon', run },
  { id: 'pane.move', icon: 'arrow-square-out', label: 'Mover…', run },
  { id: 'pane.copy-link', icon: 'link', label: 'Copiar link', pin: 'icon', run },
  'sep',
  { id: 'tab.close', icon: 'x', label: 'Fechar nota', pin: 'primary', run },
]
const written = (surface: string, ids: string[], unpinned?: string[]) => ({ version: 1 as const, menus: { [surface]: { pins: ids.map(id => ({ id })), ...(unpinned ? { unpinned } : {}) } } })
const ids = (rows: readonly { id: string }[]): string[] => rows.map(r => r.id)

let rig: Rig
beforeEach(() => { mock.timers.enable({ apis: ['setTimeout'] }); rig = new Rig(); rig.tabRows = TAB_ROWS })
afterEach(() => { rig.closeAll(); mock.timers.reset(); mock.restoreAll() })

test('a note: Renomear… and Espiar pinned in the strip\'s "⋮" become buttons of the strip, beside its own', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  await rig.note()
  const bar = liveBarList().at(-1)!
  const entries = bar.entries() as ContextMenuEntry[]
  const pins = ids(barStrip(entries, written(NOTE_STRIP_SURFACE, ['note.strip-language', 'pane.rename', 'tab.peek']), NOTE_STRIP_SURFACE).strip)
  assert.deepEqual(pins.sort(), ['note.strip-language', 'note.strip-prefs', 'note.strip-toc', 'pane.rename', 'tab.peek'], 'the preset pins never taken off still show')
})

test('a note: the "⋮" lists the very rows the bar resolves its pins against', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  await rig.note()
  const bar = liveBarList().at(-1)!
  bar.openMenu(0, 0, {})
  const menu = rig.barMenus.at(-1)!
  assert.equal(menu.rows, undefined)
  const label = (e: unknown): string => (typeof e === 'string' ? e : (e as { label: string }).label)
  assert.deepEqual(menu.all.map(label), (bar.entries() as unknown[]).map(label))
  assert.ok(menu.all.some(e => label(e) === 'Renomear…'), 'the tab menu\'s rows are in the "⋮"')
})

test('with nothing written, the note\'s bar shows its own preset and Espiar; Link and the close stay in the menu', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  await rig.note()
  const entries = liveBarList().at(-1)!.entries() as ContextMenuEntry[]
  const pins = ids(barStrip(entries, { version: 1 }, NOTE_STRIP_SURFACE).strip)
  assert.ok(pins.includes('tab.peek'), `Espiar comes pinned: ${pins.join(', ')}`)
  assert.ok(pins.includes('note.strip-language'), `the strip's own preset stays: ${pins.join(', ')}`)
  assert.ok(!pins.includes('pane.copy-link') && !pins.includes('tab.close'), `Link and the close are not pinned: ${pins.join(', ')}`)
})

test('a preset pin the person unpinned stays out, whatever else is written; the ones never touched still show', async () => {
  rig.disk.set(rig.path, '# título\n\ntexto')
  await rig.note()
  const entries = liveBarList().at(-1)!.entries() as ContextMenuEntry[]
  const strip = (doc: ReturnType<typeof written>) => ids(barStrip(entries, doc, NOTE_STRIP_SURFACE).strip)
  assert.deepEqual(strip(written(NOTE_STRIP_SURFACE, ['pane.rename'], ['tab.peek'])), ['pane.rename', 'note.strip-language', 'note.strip-toc', 'note.strip-prefs'])
  assert.deepEqual(strip(written(NOTE_STRIP_SURFACE, ['pane.rename'])), ['pane.rename', 'note.strip-language', 'note.strip-toc', 'note.strip-prefs', 'tab.peek'], 'Espiar never unpinned: it shows')
  assert.deepEqual(strip(written(NOTE_STRIP_SURFACE, ['pane.rename'], ['tab.peek', 'note.strip-language', 'note.strip-toc', 'note.strip-prefs'])), ['pane.rename'])
})

test('any bar built on barMenuRows draws any pinned tab row (the previews\' strips)', () => {
  const own: ContextMenuEntry[] = [{ id: 'note.html-reload', icon: 'arrow-clockwise', label: 'Recarregar a página', pin: 'icon', run }]
  const rows = barMenuRows(own, TAB_ROWS)
  const surface = 'ext:note:html-preview'
  assert.deepEqual(ids(barStrip(rows, written(surface, ['pane.rename', 'tab.emblem', 'pane.move'], ['note.html-reload', 'tab.peek']), surface).strip).sort(), ['pane.move', 'pane.rename', 'tab.emblem'])
  assert.deepEqual(ids(barStrip(rows, { version: 1 }, surface).strip).sort(), ['note.html-reload', 'tab.peek'], 'the preview\'s own preset and Espiar')
})

test('the strips of the note, the HTML preview and the image preview read their bar and their "⋮" from barMenuRows', () => {
  const src = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
  for (const f of ['app/renderer/note-strip.ts', 'app/renderer/html-preview-panel.ts', 'app/renderer/image-preview-panel.ts']) {
    const s = src(f)
    assert.match(s, /entries: \(\) => this\.menuRows\(\)/, `${f}: the bar reads the menu's rows`)
    assert.match(s, /barMenuRows\(this\.barEntries\(\)/, `${f}: the menu's rows are the own rows and the tab's`)
  }
  assert.match(src('app/renderer/action-bar.ts'), /barStrip\(entries, written, surface\)/, 'the action bar resolves its pins through barStrip')
})
