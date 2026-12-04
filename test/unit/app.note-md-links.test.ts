// The links of the markdown note on the app's link piece (app/renderer/note-md-links.ts): what a note's text holds as links,
// which of them are links once the disk has answered, and what a mouse event on one asks for. The disk is a stub.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  cachedResolver, findNoteLinks, MAX_LINE, MAX_PER_LINE, noteLinkAct, noteLinkTip, pathCandidate, scanNoteLinks, wikilinkFile, type NoteLinkCandidate, type ResolvedFile,
} from '../../app/renderer/note-md-links.ts'

const LINE = '> Guia do agente: tether://tab/69ca600b'
const slice = (text: string, c: NoteLinkCandidate): string => text.slice(c.from, c.to)

test('scan: a tether:// link in a quote is a candidate at its own span, and no path is read inside it', () => {
  const found = scanNoteLinks(LINE, 'windows', [])
  assert.equal(found.length, 1)
  assert.equal(slice(LINE, found[0]!), 'tether://tab/69ca600b')
  assert.deepEqual(found[0], { from: LINE.indexOf('tether'), to: LINE.length, url: 'tether://tab/69ca600b' })
})

test('scan: offsets run over the whole text, line after line', () => {
  const text = `primeira\n${LINE}\nver https://example.com/x e depois`
  const found = scanNoteLinks(text, 'posix', [])
  assert.deepEqual(found.map(c => slice(text, c)), ['tether://tab/69ca600b', 'https://example.com/x'])
})

test('scan: #name only of a channel that exists, and never inside an address', () => {
  const text = 'veja #geral e #nada e https://x.y/#geral'
  const found = scanNoteLinks(text, 'posix', [{ id: 'c1', name: 'geral' }])
  const spans = found.map(c => slice(text, c))
  assert.ok(spans.includes('#geral'))
  assert.ok(!spans.includes('#nada'))
  assert.equal(spans.filter(s => s === '#geral').length, 1, 'the one inside the URL belongs to the URL')
  assert.ok(spans.includes('https://x.y/#geral'))
})

test('scan: paths are candidates with their :line:col, the limits of Monaco hold', () => {
  const text = 'abra src/app.ts:12:3 agora'
  const found = scanNoteLinks(text, 'posix', [])
  assert.deepEqual(found.map(c => 'path' in c ? c.path : undefined), ['src/app.ts:12:3'])
  assert.equal(slice(text, found[0]!), 'src/app.ts:12:3')
  // a line over the limit is not scanned
  assert.deepEqual(scanNoteLinks(`${'a '.repeat(MAX_LINE)} tether://tab/ab`, 'posix', []), [])
  // at most MAX_PER_LINE paths on one line
  const many = Array.from({ length: MAX_PER_LINE + 8 }, (_, i) => `d${i}/f${i}.ts`).join(' ')
  assert.ok(scanNoteLinks(many, 'posix', []).length <= MAX_PER_LINE)
})

const stubDisk = (existing: Record<string, ResolvedFile>) => {
  const asked: string[] = []
  return {
    asked,
    resolve: async (baseDir: string, written: string): Promise<ResolvedFile | null> => {
      asked.push(`${baseDir}|${written}`)
      return existing[written.replace(/:\d+(?::\d+)?$/, '')] ?? null
    },
  }
}

test('find: URLs are links as they are, a path only when the disk has it, with its position', async () => {
  const text = `${LINE}\nabra src/app.ts:12:3 e src/ausente.ts e https://example.com/x\n`
  const disk = stubDisk({ 'src/app.ts': { path: 'C:/notas/src/app.ts', isDirectory: false } })
  const links = await findNoteLinks(text, { baseDir: 'C:/notas', os: 'posix', channels: [], resolve: disk.resolve })
  const bySpan = new Map(links.map(l => [text.slice(l.from, l.to), l.ref]))
  assert.deepEqual(bySpan.get('tether://tab/69ca600b'), { kind: 'tether', url: 'tether://tab/69ca600b' })
  assert.deepEqual(bySpan.get('https://example.com/x'), { kind: 'external', url: 'https://example.com/x' })
  assert.deepEqual(bySpan.get('src/app.ts:12:3'), { kind: 'file', path: 'C:/notas/src/app.ts', isDirectory: false, position: { line: 12, column: 3 } })
  assert.equal(bySpan.has('src/ausente.ts'), false, 'no such file: no link')
  assert.ok(disk.asked.every(a => a.startsWith('C:/notas|')), 'a relative path is read against the folder of the note')
})

test('find: a channel name becomes the channel link; an answer for a text that moved on is not worth the disk', async () => {
  const text = 'no #geral'
  const links = await findNoteLinks(text, { baseDir: 'C:/n', os: 'posix', channels: [{ id: 'c1', name: 'geral' }], resolve: stubDisk({}).resolve })
  assert.deepEqual(links.map(l => l.ref), [{ kind: 'channel', id: 'c1' }])
  const disk = stubDisk({ 'a/b.ts': { path: 'C:/n/a/b.ts', isDirectory: false } })
  const none = await findNoteLinks('ver a/b.ts', { baseDir: 'C:/n', os: 'posix', channels: [], resolve: disk.resolve }, () => true)
  assert.deepEqual(none, [])
  assert.deepEqual(disk.asked, [])
})

test('cachedResolver: the same path asked again soon is answered from memory, later it asks the disk again', async () => {
  let t = 1000
  let calls = 0
  const resolve = cachedResolver(async () => { calls++; return null }, () => t)
  await resolve('d', 'a/b')
  await resolve('d', 'a/b')
  await resolve('other', 'a/b')
  assert.equal(calls, 2)
  t += 6000
  await resolve('d', 'a/b')
  assert.equal(calls, 3)
})

const ev = (o: Partial<{ type: string; button: number; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>) =>
  ({ type: 'mousedown', button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o })

test('gesture: Ctrl is the link key; a plain click belongs to the text', () => {
  assert.equal(noteLinkAct(ev({ ctrlKey: true }), false), 'open')
  assert.equal(noteLinkAct(ev({ ctrlKey: true, altKey: true }), false), 'peek')
  assert.equal(noteLinkAct(ev({ ctrlKey: true, shiftKey: true }), false), 'view')
  assert.equal(noteLinkAct(ev({}), false), undefined)
  assert.equal(noteLinkAct(ev({ altKey: true }), false), undefined)
  assert.equal(noteLinkAct(ev({ metaKey: true }), true), 'open')
  assert.equal(noteLinkAct(ev({ ctrlKey: true }), true), undefined, 'Ctrl+click is the right click on macOS')
})

test('gesture: the middle button opens outside, the context menu is the menu, whatever the keys', () => {
  assert.equal(noteLinkAct(ev({ type: 'auxclick', button: 1 }), false), 'external')
  assert.equal(noteLinkAct(ev({ type: 'contextmenu', button: 2 }), false), 'menu')
  assert.equal(noteLinkAct(ev({ type: 'contextmenu', button: 0 }), false), 'menu', 'the menu key')
})

test('tip: the gestures of a note link, the outside one only for what has an outside', () => {
  const tab = noteLinkTip({ kind: 'found', value: 'tether://tab/ab', ref: { kind: 'tether', url: 'tether://tab/ab' } }, false)
  assert.match(tab, /^Ctrl\+clique: abrir · Ctrl\+Alt\+clique: espiar · Ctrl\+Shift\+clique: visualizar · botão direito: menu$/)
  const web = noteLinkTip({ kind: 'url', value: 'https://example.com' }, false)
  assert.match(web, /botão do meio: abrir fora do tether/)
  assert.match(noteLinkTip({ kind: 'wikilink', value: 'nota' }, false), /botão do meio/)
})

test('wikilinks and destinations as before', () => {
  assert.equal(wikilinkFile('nota|apelido'), 'nota.md')
  assert.equal(wikilinkFile('pasta/nota.md#secao'), 'pasta/nota.md')
  assert.equal(wikilinkFile('  '), undefined)
  assert.equal(pathCandidate('<a%20b.md#x>'), 'a b.md')
  assert.equal(pathCandidate('#so-ancora'), undefined)
})
