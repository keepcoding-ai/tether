// The note's preferences as one declarative list (app/shared/note-prefs.ts): the list itself, the value in force, what makes a
// tab differ from the general settings, the resets, the params that carry the new tab choices (app/shared/notes.ts), and the
// settings screen's four sections of the note's manifest.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  differingPrefs, effectivePrefs, isNotePrefValue, NOTE_PREF_DEFAULTS, NOTE_PREF_GROUP_TITLES, NOTE_PREFS, notePrefActs, notePrefChoices,
  notePrefDef, resetAllPrefs, resetPref, tabDiffers, type NotePrefs,
} from '../../app/shared/note-prefs.ts'
import { NOTE_RICH_WIDTH_PX, noteParams, withNote } from '../../app/shared/notes.ts'
import { manifest } from '../../extensions/note/manifest.ts'
import { sectionsOf } from '../../extensions/settings-screen/rules.ts'
import type { SettingEntry } from '../../app/shared/api.ts'

const general: NotePrefs = { ...NOTE_PREF_DEFAULTS }

describe('the list', () => {
  test('every preference once, with a group, a label, and options for a choice that include its default', () => {
    assert.equal(new Set(NOTE_PREFS.map(d => d.id)).size, NOTE_PREFS.length)
    for (const d of NOTE_PREFS) {
      assert.ok(d.label && d.modes.length > 0, d.id)
      assert.ok(d.group in NOTE_PREF_GROUP_TITLES, d.id)
      if (d.kind === 'choice') assert.ok(d.options.some(o => o.value === d.default), `${d.id}: default among the options`)
      else assert.equal(typeof d.default, 'boolean', d.id)
    }
  })

  test('the defaults are what the code had fixed before: bigger headings, the interface font, the 820 px column', () => {
    assert.equal(NOTE_PREF_DEFAULTS.bigHeadings, true)
    assert.equal(NOTE_PREF_DEFAULTS.richFont, 'ui')
    assert.equal(NOTE_RICH_WIDTH_PX[NOTE_PREF_DEFAULTS.richWidth], 820)
    assert.deepEqual(notePrefChoices('richWidth').values, ['narrow', 'medium', 'wide', 'full'])
    assert.equal(NOTE_RICH_WIDTH_PX.full, null, 'whole width')
  })

  test('the values a preference takes', () => {
    assert.equal(isNotePrefValue('bigHeadings', false), true)
    assert.equal(isNotePrefValue('bigHeadings', 'yes'), false)
    assert.equal(isNotePrefValue('richFont', 'serif'), true)
    assert.equal(isNotePrefValue('richFont', 'mono'), false)
  })

  test('where each acts: language and mode', () => {
    const md = (mode: 'raw' | 'formatted' | 'rich') => ({ markdown: true, mode })
    const code = { markdown: false, mode: 'formatted' as const }
    assert.equal(notePrefActs('bigHeadings', md('formatted')), true)
    assert.equal(notePrefActs('bigHeadings', md('rich')), false)
    assert.equal(notePrefActs('bigHeadings', code), false)
    assert.equal(notePrefActs('richWidth', md('rich')), true)
    assert.equal(notePrefActs('richWidth', md('raw')), false)
    assert.equal(notePrefActs('collapseFrontmatter', md('rich')), true)
    assert.equal(notePrefActs('collapseFrontmatter', md('formatted')), false)
    assert.equal(notePrefActs('collapseFrontmatter', md('raw')), false)
    assert.equal(notePrefActs('collapseFrontmatter', code), false)
    assert.equal(notePrefActs('minimap', code), true)
    assert.equal(notePrefActs('minimap', md('raw')), true, 'the markdown editor has its own minimap')
    assert.equal(notePrefActs('minimap', md('formatted')), true)
    assert.equal(notePrefActs('minimap', md('rich')), false, 'the rich mode never has a minimap')
    assert.equal(notePrefActs('lineNumbers', md('rich')), false, 'the rich mode never has line numbers')
    assert.equal(notePrefActs('lineNumbers', md('raw')), true)
    assert.equal(notePrefActs('outline', md('rich')), true)
    assert.equal(notePrefActs('outline', code), false)
    assert.equal(notePrefActs('wordWrap', code), true)
  })
})

describe('what is in force and what differs', () => {
  test('the tab\'s own value over the general one, per preference', () => {
    const eff = effectivePrefs({ bigHeadings: false, richWidth: 'wide' }, { ...general, richFont: 'serif' })
    assert.equal(eff.bigHeadings, false)
    assert.equal(eff.richWidth, 'wide')
    assert.equal(eff.richFont, 'serif', 'no own value: the general one')
    assert.equal(eff.wordWrap, true)
  })

  test('a false own value still wins over a true general one', () => {
    assert.equal(effectivePrefs({ wordWrap: false }, general).wordWrap, false)
  })

  test('the tab differs only where its own value is not the general one', () => {
    assert.equal(tabDiffers({}, general), false)
    assert.equal(tabDiffers({ bigHeadings: true }, general), false, 'equal to the general value is no difference')
    assert.equal(tabDiffers({ richFont: 'serif' }, general), true)
    assert.equal(tabDiffers({ richFont: 'serif' }, { ...general, richFont: 'serif' }), false, 'the general setting moved to it')
    assert.deepEqual(differingPrefs({ richFont: 'serif', minimap: false, wordWrap: true }, general), ['minimap', 'richFont'])
  })

  test('the mode and the language do not count', () => {
    assert.equal(tabDiffers({ mode: 'raw', lang: 'typescript', path: 'a.md' } as never, general), false)
  })
})

describe('resets', () => {
  const tab = { path: 'a.md', mode: 'raw', lang: 'json', bigHeadings: false, richFont: 'serif', outline: 'side' } as const

  test('one preference goes, the rest of the tab stays', () => {
    const next = resetPref(tab, 'richFont')
    assert.deepEqual(next, { path: 'a.md', mode: 'raw', lang: 'json', bigHeadings: false, outline: 'side' })
    assert.equal('richFont' in tab, true, 'the input is not changed')
  })

  test('all of them go; the path, the mode and the language stay', () => {
    assert.deepEqual(resetAllPrefs(tab), { path: 'a.md', mode: 'raw', lang: 'json' })
    assert.equal(tabDiffers(resetAllPrefs(tab), general), false)
  })
})

describe('the tab\'s params', () => {
  test('bigHeadings, richFont and richWidth are read when valid, kept by withNote, set and cleared', () => {
    const own = { bigHeadings: false, richFont: 'serif', richWidth: 'full' }
    assert.deepEqual(noteParams({ note: { path: 'a.md', ...own } }), { path: 'a.md', ...own })
    assert.deepEqual(noteParams({ note: { path: 'a.md', bigHeadings: 'no', richFont: 'mono', richWidth: 900 } }), { path: 'a.md' }, 'invalid values read as absent')
    const set = withNote({ details: true }, { path: 'a.md', ...own } as never)
    assert.deepEqual(set, { details: true, note: { path: 'a.md', ...own } })
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md' })), { path: 'a.md', ...own }, 'absent keeps')
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md', richFont: null })), { path: 'a.md', bigHeadings: false, richWidth: 'full' }, 'null clears one')
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md', bigHeadings: null, richFont: null, richWidth: null })), { path: 'a.md' })
  })

  test('fitNarrow is read when a boolean, kept by withNote, set and cleared', () => {
    assert.deepEqual(noteParams({ note: { path: 'a.md', fitNarrow: false } }), { path: 'a.md', fitNarrow: false })
    assert.deepEqual(noteParams({ note: { path: 'a.md', fitNarrow: 'no' } }), { path: 'a.md' })
    const set = withNote(undefined, { path: 'a.md', fitNarrow: false })
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md' })), { path: 'a.md', fitNarrow: false }, 'absent keeps')
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md', fitNarrow: null })), { path: 'a.md' }, 'null clears')
  })

  test('collapseFrontmatter is collapsed by default, read when a boolean, kept by withNote, set and cleared', () => {
    assert.equal(NOTE_PREF_DEFAULTS.collapseFrontmatter, true)
    assert.deepEqual(noteParams({ note: { path: 'a.md', collapseFrontmatter: false } }), { path: 'a.md', collapseFrontmatter: false })
    assert.deepEqual(noteParams({ note: { path: 'a.md', collapseFrontmatter: 'no' } }), { path: 'a.md' })
    const set = withNote(undefined, { path: 'a.md', collapseFrontmatter: false })
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md' })), { path: 'a.md', collapseFrontmatter: false }, 'absent keeps')
    assert.deepEqual(noteParams(withNote(set, { path: 'a.md', collapseFrontmatter: null })), { path: 'a.md' }, 'null clears')
  })
})

describe('the settings screen', () => {
  const entries = Object.entries(manifest.contributes!.settings!).map(([key, schema]): SettingEntry => ({ key: `extensions.note.${key}`, node: 'note', nodeTitle: 'Nota', schema, value: schema.default, configured: false }) as SettingEntry)
  const sorted = [...entries].sort((a, b) => (a.schema.order ?? Infinity) - (b.schema.order ?? Infinity))
  const sections = sectionsOf(sorted)
  const keysOf = (title: string): string[] => sections.find(s => s.title === title)!.entries.map(e => e.key.replace('extensions.note.', ''))

  test('four sections, in this order', () => {
    assert.deepEqual(sections.map(s => s.title), ['Geral', 'Markdown', 'Markdown › Formatado', 'Markdown › Rico'])
  })

  test('each setting is in its section', () => {
    assert.deepEqual(keysOf('Geral'), ['openIn', 'lineNumbers', 'wordWrap', 'minimap', 'modeSwitcher', 'personalFolder'])
    assert.deepEqual(keysOf('Markdown'), ['markdownOpenIn', 'outline', 'outlineSide'])
    assert.deepEqual(keysOf('Markdown › Formatado'), ['bigHeadings'])
    assert.deepEqual(keysOf('Markdown › Rico'), ['richFont', 'richWidth', 'fitNarrow', 'collapseFrontmatter'])
  })

  test('the settings that a tab can set agree with the list: same type, default and options', () => {
    const settings = manifest.contributes!.settings!
    for (const d of NOTE_PREFS) {
      const s = settings[d.id]!
      assert.equal(s.default, d.default, d.id)
      assert.equal(s.type, d.kind === 'switch' ? 'boolean' : 'string', d.id)
      if (d.kind === 'choice') assert.deepEqual(s.type === 'string' ? s.enum : [], d.options.map(o => o.value), d.id)
    }
  })

  test('the section of each preference in the list names the group the manifest puts it in', () => {
    const settings = manifest.contributes!.settings!
    for (const d of NOTE_PREFS) assert.equal(settings[d.id]!.section, NOTE_PREF_GROUP_TITLES[d.group], d.id)
    assert.equal(notePrefDef('richWidth').group, 'rich')
  })
})
