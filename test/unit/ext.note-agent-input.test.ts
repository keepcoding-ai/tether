// The note's commands with an input (an agent's): the file on a desk, behind; another path; the language; the tab's preferences.
// The editor itself is renderer.ts's (Monaco); here the acts run over notes of paper, wired as renderer.ts wires them.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { NoteRead } from '../../app/shared/api.ts'
import { NOTE_PREF_DEFAULTS, NOTE_PREFS, type NotePrefs } from '../../app/shared/note-prefs.ts'
import { CODE_MODES, NOTE_MODES, nextNoteMode, type NoteMode } from '../../app/shared/notes.ts'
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
    let mode: NoteMode = 'formatted'
    const modes = (): readonly NoteMode[] => (path.endsWith('.md') ? NOTE_MODES : path.endsWith('.txt') ? ['raw'] : CODE_MODES)
    return {
      id, path, isReady: true, isMarkdown: true, languageId: () => lang, setLanguage: l => { lang = l ?? 'markdown'; did.push(`language ${l}`) },
      setPrefOverride: (k, v) => { did.push(`${k} ${v}`); if (v === undefined) delete own[k]; else own[k] = v }, effectivePrefs: () => ({ ...NOTE_PREF_DEFAULTS, ...own }),
      text: '', dirty: false, conflictOpen: false, lastError: undefined, whenRead: async () => {}, onExternalChange: async () => {}, insertText: () => {}, settle: async () => true,
      modes, mode: () => mode, setMode: m => { mode = m; did.push(`mode ${m}`) }, cycleMode: () => { mode = nextNoteMode(modes(), mode); did.push(`mode ${mode}`) }, ...over,
    }
  }
  const notes = new Map([['note:1', paper('note:1', 'C:\\x\\a.md')], ['note:2', paper('note:2', 'C:\\x\\b.ts', { isMarkdown: false })], ['note:3', paper('note:3', 'C:\\x\\c.md', { isReady: false })], ['note:4', paper('note:4', 'C:\\x\\e.txt')]])
  const desks = new Map([['note:1', 'd2'], ['note:2', 'd2'], ['note:4', 'd2'], ['preview:1', 'd2'], ['preview:2', 'd5']])
  const previews = new Map([['preview:1', 'C:\\x\\s.html'], ['preview:2', 'C:\\x\\a.md'], ['preview:3', 'C:\\x\\p.pdf']])
  const on = (files: Iterable<[string, string]>, path: string, desk: string): string | undefined => [...files].find(([id, p]) => p === path && desks.get(id) === desk)?.[0]
  const files = new Set(['C:\\x\\a.md', 'C:\\x\\d.md'])
  const acts = noteActs({ panes: { refreshTab: () => {} } } as never, {
    note: pane => notes.get(pane),
    noteByPath: path => [...notes.values()].find(n => n.path.toLowerCase() === path.toLowerCase()),
    read: async (path): Promise<NoteRead> => (files.has(path) ? { ok: true, text: '', mtimeMs: 1 } : { ok: false, missing: !path.includes('locked'), message: 'EPERM' }),
    hasDesk: desk => desk === 'd2',
    create: async () => { throw new Error('no note is created here') }, born: async () => undefined, locate: async () => { throw new Error('no note is located here') },
    openOnDesk: (path, desk) => { if (desk !== 'd2') return undefined; did.push(`open ${path} ${desk}`); return { id: 'note:9' } },
    saveAs: async (pane, path) => { if (path.includes('fails')) return 'O disco está cheio.'; did.push(`save ${pane} ${path}`); return undefined },
    deskOf: pane => desks.get(pane), previewFile: pane => previews.get(pane),
    previewOn: (path, desk) => on(previews, path, desk), noteOn: (path, desk) => on([...notes].map(([id, n]) => [id, n.path]), path, desk),
    openPreview: (path, desk, reference, side) => { did.push(`preview ${path} ${desk} ${reference} ${side}`); desks.set('preview:9', desk); previews.set('preview:9', path); return { id: 'preview:9' } },
    languages: () => ['plaintext', 'markdown', 'typescript'],
  })
  const box = (name: string) => () => { did.push(`box ${name}`) }
  w.commands.registerCommand('note.open', withInput(acts.open, box('open')))
  w.commands.registerCommand('note.save-as', withInput(acts.saveAs, box('save-as')))
  w.commands.registerCommand('note.language', withInput(acts.language, box('language')))
  w.commands.registerCommand('note.prefs', withInput(acts.prefs, box('prefs')))
  for (const [id, act] of NAMED) w.commands.registerCommand(id, withInput(acts[act], box(id)))
  return { ...w, did, notes, paper }
}

const NAMED = [
  ['markdown.preview', 'preview'], ['markdown.preview.side', 'previewSide'], ['markdown.source', 'source'], ['note.save', 'save'],
  ['note.mode.raw', 'modeRaw'], ['note.mode.formatted', 'modeFormatted'], ['note.mode.rich', 'modeRich'], ['note.mode.cycle', 'modeCycle'],
] as const

test('the preview, the source, the save and the modes: declared with their targets; no input, the person\'s way', async () => {
  const s = setup()
  for (const [id] of NAMED) {
    assertDeclared(s.info(id), id.startsWith('markdown.') ? { pane: 'pane', desk: 'desk' } : { pane: 'pane' }, 'desk')
    assert.match(failureOf(await s.agent(id, { pane: 'nope', ...(id.startsWith('markdown.') ? { desk: 'd2' } : {}) })), /in a pane "nope"/)
    s.person(id)
  }
  assert.deepEqual(s.did, NAMED.map(([id]) => `box ${id}`))
})

test('markdown.preview: born by the note, on its desk; one already there is answered, one on another desk is not told', async () => {
  for (const [id, side] of [['markdown.preview', false], ['markdown.preview.side', true]] as const) {
    const s = setup()
    const ask = { pane: 'note:1', desk: 'd2' }
    assert.deepEqual(resultOf(await s.agent(id, ask)), { path: 'C:\\x\\a.md', pane: 'preview:9', opened: true })
    assert.deepEqual(resultOf(await s.agent(id, ask)), { path: 'C:\\x\\a.md', pane: 'preview:9', opened: false })
    assert.match(failureOf(await s.agent(id, { pane: 'note:1', desk: 'd5' })), /not on the desk "d5"/)
    assert.match(failureOf(await s.agent(id, { pane: 'note:2', desk: 'd2' })), /has no preview/)
    assert.deepEqual(s.did, [`preview C:\\x\\a.md d2 note:1 ${side}`])
  }
})

test('markdown.source: the file of a preview opens as a note, behind; one already on that desk is answered', async () => {
  const s = setup()
  assert.deepEqual(resultOf(await s.agent('markdown.source', { pane: 'preview:1', desk: 'd2' })), { path: 'C:\\x\\s.html', pane: 'note:9', opened: true })
  assert.deepEqual(resultOf(await s.agent('markdown.source', { pane: 'preview:2', desk: 'd2' })), { path: 'C:\\x\\a.md', pane: 'note:1', opened: false })
  assert.match(failureOf(await s.agent('markdown.source', { pane: 'preview:3', desk: 'd2' })), /no text to open/)
  assert.match(failureOf(await s.agent('markdown.source', { pane: 'preview:1', desk: 'd9' })), /desk "d9"/)
  assert.deepEqual(s.did, ['open C:\\x\\s.html d2'])
})

test('note.save: saves what is pending; a file changed outside, or a disk that refuses, is said and nothing is written over it', async () => {
  const s = setup()
  const put = (over: Partial<ActedNote>): void => { s.notes.set('note:1', s.paper('note:1', 'C:\\x\\a.md', over)) }
  const save = () => s.agent('note.save', { pane: 'note:1' })
  assert.deepEqual(resultOf(await save()), { pane: 'note:1', path: 'C:\\x\\a.md', saved: true, wrote: false })
  put({ dirty: true })
  assert.deepEqual(resultOf(await save()), { pane: 'note:1', path: 'C:\\x\\a.md', saved: true, wrote: true })
  let settled = 0
  put({ dirty: true, conflictOpen: true, settle: async () => { settled++; return true } })
  assert.match(failureOf(await save()), /changed outside/)
  assert.equal(settled, 0, 'an open conflict is not saved over')
  let found = false
  put({ dirty: true, settle: async () => { found = true; return false } })
  Object.defineProperty(s.notes.get('note:1'), 'conflictOpen', { get: () => found })
  assert.match(failureOf(await save()), /changed outside/)
  put({ dirty: true, lastError: 'EPERM', settle: async () => false })
  assert.match(failureOf(await save()), /not saved.*EPERM/)
})

test('note.mode.*: the mode of the note named, which answers the one in force; one the file does not offer is refused', async () => {
  const s = setup()
  const run = async (id: string, pane: string) => resultOf(await s.agent(id, { pane }))
  assert.deepEqual(await run('note.mode.rich', 'note:1'), { pane: 'note:1', mode: 'rich', modes: ['raw', 'formatted', 'rich'] })
  assert.deepEqual(await run('note.mode.cycle', 'note:1'), { pane: 'note:1', mode: 'raw', modes: ['raw', 'formatted', 'rich'] })
  assert.deepEqual(await run('note.mode.raw', 'note:2'), { pane: 'note:2', mode: 'raw', modes: ['raw', 'formatted'] })
  assert.match(failureOf(await s.agent('note.mode.rich', { pane: 'note:2' })), /it offers raw, formatted/)
  assert.match(failureOf(await s.agent('note.mode.cycle', { pane: 'note:4' })), /one mode only/)
  assert.deepEqual(s.did, ['mode rich', 'mode raw', 'mode raw'])
})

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
