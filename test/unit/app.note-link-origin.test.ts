// RED (diagnosis, not fixed): a file link followed from a note must be opened in the note's own pane group.
// The origin built by the note's links (note-md-links.ts noteMdLinks.gesture -> openMarkdownLink) names no pane (`slotId`),
// so main.ts linkFileOptions has no `reference` and openWithOpeners (main.ts:5906) falls back to the desk's ACTIVE panel,
// which is not the pane the person clicked in: the tab is born in another pane's group (maybe a collapsed accordion one).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileReferenceOf, setLinkHandler, type LinkOrigin } from '../../app/renderer/link-open.ts'
import { noteMdLinks } from '../../app/renderer/note-md-links.ts'

test('Ctrl+click on a file link of a note: the origin names the note\'s pane, so the tab opens beside it', () => {
  const origins: LinkOrigin[] = []
  setLinkHandler((_target, origin) => { origins.push(origin) })
  const links = noteMdLinks({ path: () => 'C:/atrium/.tether/notes/a.md', host: () => undefined, id: () => 'note-pane-1' } as Parameters<typeof noteMdLinks>[0])
  const target = { kind: 'found' as const, ref: { kind: 'file' as const, path: 'C:/atrium/.tether/notes/b.md', isDirectory: false } }
  const ev = { button: 0, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, clientX: 1, clientY: 1 } as MouseEvent
  assert.equal(links.gesture(target as never, ev), true)
  return new Promise<void>(resolve => setImmediate(resolve)).then(() => {
    assert.equal(origins.length, 1)
    assert.equal(origins[0]!.slotId, 'note-pane-1', 'the origin must carry the clicked note\'s pane (slotId), else the tab goes to the desk\'s active pane')
  })
})

test('the pad case: a note in a pad keeps its pane as the reference, a terminal in a pad still goes to the Foco de Mesa', () => {
  // a note (fromNote) in a pad: the file opens in the pad, beside the note
  assert.equal(fileReferenceOf({ slotId: 'note-pane-1', fromNote: true }, true), 'note-pane-1')
  // a note on a desk: the same
  assert.equal(fileReferenceOf({ slotId: 'note-pane-1', fromNote: true }, false), 'note-pane-1')
  // a terminal in a pad: the reference is dropped (the Foco de Mesa); on a desk it stays
  assert.equal(fileReferenceOf({ slotId: 'term-1' }, true), undefined)
  assert.equal(fileReferenceOf({ slotId: 'term-1' }, false), 'term-1')
  // no pane known: nothing
  assert.equal(fileReferenceOf({ fromNote: true }, true), undefined)
})

test('the note\'s origin says the link comes from a note, so the pad keeps it', async () => {
  const origins: LinkOrigin[] = []
  setLinkHandler((_t, o) => { origins.push(o) })
  const links = noteMdLinks({ path: () => 'C:/n/a.md', host: () => undefined, id: () => 'note-in-pad' })
  const target = { kind: 'found' as const, ref: { kind: 'file' as const, path: 'C:/n/b.md', isDirectory: false } }
  links.gesture(target as never, { button: 0, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, clientX: 0, clientY: 0 } as MouseEvent)
  await new Promise<void>(r => setImmediate(r))
  assert.equal(origins[0]?.fromNote, true)
  assert.equal(fileReferenceOf(origins[0]!, true), 'note-in-pad', 'in a pad, the tab is born in the pad beside the note')
})
