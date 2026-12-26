// The note's commands with an input (an agent's): the file on a desk, behind; another path; the language; the tab's preferences.
// The editor itself is renderer.ts's (Monaco); here the acts run over notes of paper, wired as renderer.ts wires them.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NoteRead } from '../../app/shared/api.ts'
import { NOTE_PREF_DEFAULTS, NOTE_PREFS, type NotePrefs } from '../../app/shared/note-prefs.ts'
import { withInput } from '../../extensions/command-input.ts'
import { noteActs, type ActedNote } from '../../extensions/note/agent-acts.ts'
import { manifest } from '../../extensions/note/manifest.ts'
import { assertDeclared, failureOf, resultOf, windowOf } from './window-commands.ts'

function setup() {
  const w = windowOf(manifest)
  const did: string[] = []
  const paper = (id: string, path: string, over: Partial<ActedNote> = {}): ActedNote => {
    const own: Partial<NotePrefs> = {}
    let lang = 'markdown'
    return {
      id, path, isReady: true, isMarkdown: true, languageId: () => lang, setLanguage: l => { lang = l ?? 'markdown'; did.push(`language ${l}`) },
      setPrefOverride: (k, v) => { did.push(`${k} ${v}`); if (v === undefined) delete own[k]; else own[k] = v }, effectivePrefs: () => ({ ...NOTE_PREF_DEFAULTS, ...own }),
      text: '', dirty: false, conflictOpen: false, lastError: undefined, whenRead: async () => {}, onExternalChange: async () => {}, insertText: () => {}, settle: async () => true, ...over,
    }
  }
  const notes = new Map([['note:1', paper('note:1', 'C:\\x\\a.md')], ['note:2', paper('note:2', 'C:\\x\\b.ts', { isMarkdown: false })], ['note:3', paper('note:3', 'C:\\x\\c.md', { isReady: false })]])
  const files = new Set(['C:\\x\\a.md', 'C:\\x\\d.md'])
  const acts = noteActs({ panes: { refreshTab: () => {} } } as never, {
    note: pane => notes.get(pane),
    noteByPath: path => [...notes.values()].find(n => n.path.toLowerCase() === path.toLowerCase()),
    read: async (path): Promise<NoteRead> => (files.has(path) ? { ok: true, text: '', mtimeMs: 1 } : { ok: false, missing: !path.includes('locked'), message: 'EPERM' }),
    hasDesk: desk => desk === 'd2',
    create: async () => { throw new Error('no note is created here') },
    openOnDesk: (path, desk) => { if (desk !== 'd2') return undefined; did.push(`open ${path} ${desk}`); return { id: 'note:9' } },
    saveAs: async (pane, path) => { if (path.includes('fails')) return 'O disco está cheio.'; did.push(`save ${pane} ${path}`); return undefined },
    languages: () => ['plaintext', 'markdown', 'typescript'],
  })
  const box = (name: string) => () => { did.push(`box ${name}`) }
  w.commands.registerCommand('note.open', withInput(acts.open, box('open')))
  w.commands.registerCommand('note.save-as', withInput(acts.saveAs, box('save-as')))
  w.commands.registerCommand('note.language', withInput(acts.language, box('language')))
  w.commands.registerCommand('note.prefs', withInput(acts.prefs, box('prefs')))
  return { ...w, did }
}

test('note.open: behind, on the desk named; a file already shown stays where it is; no input, the box', async () => {
  const s = setup()
  assertDeclared(s.info('note.open'), { desk: 'desk' }, 'house')
  assert.deepEqual(resultOf(await s.agent('note.open', { path: 'C:/x/d.md', desk: 'd2' })), { path: 'C:\\x\\d.md', pane: 'note:9', opened: true, desk: 'd2' })
  assert.deepEqual(resultOf(await s.agent('note.open', { path: 'c:/X/a.md', desk: 'd2' })), { path: 'C:\\x\\a.md', pane: 'note:1', opened: false })
  assert.match(failureOf(await s.agent('note.open', { path: 'C:/x/nope.md', desk: 'd2' })), /no file/)
  assert.match(failureOf(await s.agent('note.open', { path: 'C:/x/locked.md', desk: 'd2' })), /could not be read/)
  assert.match(failureOf(await s.agent('note.open', { path: 'C:/x/d.md', desk: 'd9' })), /desk "d9"/)
  assert.match(failureOf(await s.agent('note.open', { path: 'x/d.md', desk: 'd2' })), /absolute/)
  assert.match(failureOf(await s.agent('note.open', { path: 'C:/x/../d.md', desk: 'd2' })), /"\.\."/)
  s.person('note.open')
  assert.deepEqual(s.did, ['open C:\\x\\d.md d2', 'box open'])
})

test('note.save-as: a file that exists is refused without `overwrite`; a failure is thrown; no input, the box', async () => {
  const s = setup()
  assertDeclared(s.info('note.save-as'), { pane: 'pane' }, 'house')
  assert.deepEqual(resultOf(await s.agent('note.save-as', { pane: 'note:1', path: 'C:/x/new.md' })), { pane: 'note:1', path: 'C:\\x\\new.md', was: 'C:\\x\\a.md' })
  assert.match(failureOf(await s.agent('note.save-as', { pane: 'note:1', path: 'C:/x/d.md' })), /exists already/)
  assert.match(failureOf(await s.agent('note.save-as', { pane: 'note:1', path: 'C:/x/locked.md' })), /exists already/)
  resultOf(await s.agent('note.save-as', { pane: 'note:1', path: 'C:/x/d.md', overwrite: true }))
  assert.match(failureOf(await s.agent('note.save-as', { pane: 'note:1', path: 'C:/x/fails.md' })), /disco está cheio/)
  assert.match(failureOf(await s.agent('note.save-as', { pane: 'nope', path: 'C:/x/new.md' })), /no note in a pane "nope"/)
  assert.match(failureOf(await s.agent('note.save-as', { pane: 'note:3', path: 'C:/x/new.md' })), /not read/)
  s.person('note.save-as')
  assert.deepEqual(s.did, ['save note:1 C:\\x\\new.md', 'save note:1 C:\\x\\d.md', 'box save-as'])
})

test('note.language: sets it, null goes back to the file name\'s; an unknown one or an unknown note is refused; no input, the box', async () => {
  const s = setup()
  assertDeclared(s.info('note.language'), { pane: 'pane' }, 'desk')
  assert.deepEqual(resultOf(await s.agent('note.language', { pane: 'note:1', language: 'typescript' })), { pane: 'note:1', language: 'typescript' })
  assert.deepEqual(resultOf(await s.agent('note.language', { pane: 'note:1', language: null })), { pane: 'note:1', language: 'markdown' })
  assert.match(failureOf(await s.agent('note.language', { pane: 'note:1', language: 'klingon' })), /no language "klingon"/)
  assert.match(failureOf(await s.agent('note.language', { pane: 'nope', language: 'typescript' })), /no note in a pane "nope"/)
  s.person('note.language')
  assert.deepEqual(s.did, ['language typescript', 'language undefined', 'box language'])
})

test('note.prefs: a field per preference of the list, null for the general one; an unknown note is refused; no input, the box', async () => {
  const s = setup()
  const info = s.info('note.prefs')
  assertDeclared(info, { pane: 'pane' }, 'desk')
  assert.deepEqual(Object.keys(info.input.properties as object), ['pane', ...NOTE_PREFS.map(d => d.id)])
  assert.deepEqual(resultOf(await s.agent('note.prefs', { pane: 'note:1', minimap: false, richWidth: 'wide', wordWrap: null })), { pane: 'note:1', prefs: { ...NOTE_PREF_DEFAULTS, minimap: false, richWidth: 'wide' } })
  assert.deepEqual(s.did, ['wordWrap undefined', 'minimap false', 'richWidth wide'])
  assert.match(failureOf(await s.agent('note.prefs', { pane: 'note:2', minimap: false, richFont: 'serif' })), /markdown/)
  assert.match(failureOf(await s.agent('note.prefs', { pane: 'note:1' })), /at least one/)
  assert.match(failureOf(await s.agent('note.prefs', { pane: 'nope', minimap: false })), /no note in a pane "nope"/)
  assert.equal(s.did.length, 3)
  s.person('note.prefs')
  assert.equal(s.did.at(-1), 'box prefs')
})
