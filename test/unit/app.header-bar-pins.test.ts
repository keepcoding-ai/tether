// The pane header's bar (app/renderer/tab-strip.ts) follows the rule of every guide's bar: any row pinned in its "⋯" is a button,
// with nothing written Espiar shows and Link and the close do not, and its "⋯" (the pane's whole menu, other rows than the bar's)
// lights only what the bar draws: the menu takes the bar's own preset (ActionBar.preset, main.ts MenuSurface.preset).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { barSeen, StripRig } from './support/tab-strip-rig.ts'
import { barStrip } from '../../app/renderer/bar-menu-rows.ts'
import type { ContextMenuEntry } from '../../app/renderer/ext-api.ts'

const run = (): void => {}
const SURFACE = 'pane-header'
const written = (ids: string[], unpinned?: string[]) => ({ version: 1 as const, menus: { [SURFACE]: { pins: ids.map(id => ({ id })), ...(unpinned ? { unpinned } : {}) } } })
const ids = (rows: readonly { id: string }[]): string[] => rows.map(r => r.id).sort()
const src = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')

/** The pane's whole menu as main gives it (paneMenuEntries): Renomear…, Espiar, the link and the close pinned by the app. */
const PANE_ROWS: ContextMenuEntry[] = [
  { id: 'pane.rename', icon: 'pencil-simple', label: 'Renomear…', run },
  { id: 'tab.peek', icon: 'eye', label: 'Espiar', pin: 'icon', run },
  { id: 'pane.copy-link', icon: 'link', label: 'Copiar link do painel', pin: 'icon', run },
  'sep',
  { id: 'pane.close', icon: 'x', label: 'Fechar painel…', pin: 'primary', run },
]

const header = async (): Promise<{ entries: () => ContextMenuEntry[]; openMenu: (...a: unknown[]) => void; menus: unknown[][] }> => {
  const menus: unknown[][] = []
  await StripRig.open(400, 'a', [['a', 80, 40]], {
    paneEntries: () => PANE_ROWS,
    paneMenu: (...a: unknown[]) => { menus.push(a) },
    toggleDetails: () => {},
    peek: { offered: () => true, open: () => {} },
  })
  const o = barSeen.options as { entries: () => ContextMenuEntry[]; openMenu: (...a: unknown[]) => void }
  return { entries: o.entries, openMenu: o.openMenu, menus }
}

test('the header: a row pinned in the "⋯" becomes a button, with the row\'s icon', async () => {
  const { entries } = await header()
  const strip = barStrip(entries(), written(['pane.rename'], ['pane.details', 'tab.peek']), SURFACE).strip
  assert.deepEqual(ids(strip), ['pane.rename'])
  assert.equal(strip[0]!.item.icon, 'pencil-simple')
})

test('the header: with nothing written Espiar shows; Link and the close are not pinned', async () => {
  const { entries } = await header()
  const pins = ids(barStrip(entries(), { version: 1 }, SURFACE).strip)
  assert.ok(pins.includes('tab.peek'), pins.join(', '))
  assert.ok(!pins.includes('pane.copy-link') && !pins.includes('pane.close'), pins.join(', '))
})

test('the header\'s "⋯" gives the menu the bar\'s preset, so nothing is lit there that the bar does not draw', async () => {
  const { openMenu, menus } = await header()
  const preset = [{ id: 'tab.peek' }]
  barSeen.preset = preset
  openMenu(0, 0, {})
  assert.equal(menus.at(-1)?.[6], preset)
  assert.match(src('app/renderer/action-bar.ts'), /preset: \(\) => preset/, 'the bar answers the preset barStrip resolved')
  const main = src('app/renderer/main.ts')
  assert.match(main, /preset: bar\.preset \?\? true/, 'the header\'s menu takes it')
  assert.match(main, /preset = givenPreset \? \[\.\.\.givenPreset\] : withPreset \? presetPins\(given\) : undefined/, 'a given preset wins over the rows\' own pins')
})

test('the header: the rows that lead the "⋯" (the board\'s collapse and maximize) are rows of the bar, so a pin of one is drawn', async () => {
  const menus: unknown[][] = []
  await StripRig.open(400, 'a', [['a', 80, 40]], {
    paneEntries: () => PANE_ROWS,
    paneMenu: (...a: unknown[]) => { menus.push(a) },
    toggleDetails: () => {},
    peek: { offered: () => true, open: () => {} },
    board: { act: () => {}, peek: () => undefined, view: () => undefined },
  })
  const o = barSeen.options as { entries: () => ContextMenuEntry[]; openMenu: (...a: unknown[]) => void }
  o.openMenu(0, 0, {})
  const lead = (menus.at(-1)?.[5] as { id: string }[] | undefined)?.map(r => r.id) ?? []
  assert.ok(lead.includes('frame.toggle-collapse') && lead.includes('frame.toggle-maximize'), `the "⋯" leads with the board's rows (${lead.join(', ')})`)
  const pinned = ids(barStrip(o.entries(), written(['frame.toggle-collapse', 'frame.toggle-maximize'], ['pane.details', 'tab.peek']), SURFACE).strip)
  assert.deepEqual(pinned, ['frame.toggle-collapse', 'frame.toggle-maximize'], 'every lead row the "⋯" offers to pin is a button once pinned')
})
