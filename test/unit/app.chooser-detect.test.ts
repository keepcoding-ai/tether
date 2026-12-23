// What the chooser recognizes in its field (app/renderer/chooser-detect.ts) and the rows the rail's types list
// (app/renderer/chooser-types.ts): a path or an address in the field, the viewer each file opens in, the row and the chip
// of a recognized text, a source's rows and the ids the core resolves (chooser-rules.ts choiceOf, withDetectedRow).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { baseName, detectPaste, dirName, extOf, viewerOf } from '../../app/renderer/chooser-detect.ts'
import { CHOOSER_SCREENS, detectedChip, detectedItem, scopeItems, scopeOfItem, sourceItemOf } from '../../app/renderer/chooser-types.ts'
import { chooserRows, choiceOf, withDetectedRow } from '../../app/renderer/chooser-rules.ts'

describe('paste detection', () => {
  test('a Windows path, a UNC share, a quoted "Copy as path" and a file:// URL are files', () => {
    assert.deepEqual(detectPaste('C:\\atrium\\mind\\HOME.md'), { type: 'file', path: 'C:\\atrium\\mind\\HOME.md', viewer: viewerOf('x.md') })
    assert.equal(detectPaste('d:/x/relatorio.pdf')?.type, 'file')
    assert.equal(detectPaste('\\\\server\\share\\a.txt')?.type, 'file')
    const quoted = detectPaste('"C:\\Users\\g\\Pictures\\Captura de tela.png"')
    assert.equal(quoted?.type === 'file' && quoted.path, 'C:\\Users\\g\\Pictures\\Captura de tela.png')
    const url = detectPaste('file:///C:/a%20b/c.html')
    assert.equal(url?.type === 'file' && url.path, 'C:\\a b\\c.html')
  })

  test('http(s), www., localhost and a domain are addresses', () => {
    for (const t of ['https://github.com/x', 'http://a.b', 'www.example.com', 'localhost:8765', 'localhost:8765/nova-guia.html', 'github.com', 'docs.anthropic.com/en', 'example.com:8080/x'])
      assert.deepEqual(detectPaste(t), { type: 'web', url: t }, t)
    assert.deepEqual(detectPaste('  github.com  '), { type: 'web', url: 'github.com' })
  })

  test('words, file names and sentences are nothing', () => {
    for (const t of ['', '   ', 'claude', 'nota.md', 'relatorio.pdf', 'chooser.ts', 'abrir github.com', 'a.b c', 'localhost'])
      assert.equal(detectPaste(t), undefined, t)
  })
})

describe('the viewer of a file', () => {
  test('markdown to a note, text and source to the editor, an image to its viewer', () => {
    assert.deepEqual([viewerOf('a.md').id, viewerOf('a.md').short], ['note', 'Nota'])
    for (const p of ['a.ts', 'b.json', 'c.txt', 'Makefile', 'd.ps1']) assert.deepEqual([viewerOf(p).id, viewerOf(p).short], ['note', 'Editor'], p)
    for (const p of ['a.png', 'b.JPG', 'c.svg']) assert.equal(viewerOf(p).id, 'image', p)
  })

  test('an .html and a .pdf to the preview; the rest to the system (the person\'s browser tabs open http(s) only)', () => {
    assert.deepEqual([viewerOf('x.html').id, viewerOf('x.htm').short], ['preview', 'Prévia'])
    assert.deepEqual([viewerOf('x.pdf').id, viewerOf('x.pdf').short], ['preview', 'Prévia'])
    for (const p of ['a.xlsx', 'b.docx', 'c.zip']) assert.deepEqual([viewerOf(p).id, viewerOf(p).short], ['system', 'Sistema'], p)
  })

  test('names and folders of a path', () => {
    assert.equal(extOf('C:\\a\\b.TAR.GZ'), 'gz')
    assert.equal(extOf('C:\\a\\.gitignore'), 'gitignore')
    assert.equal(baseName('C:\\a\\b\\c.md'), 'c.md')
    assert.equal(dirName('C:\\a\\b\\c.md'), 'C:\\a\\b')
    assert.equal(dirName('d:/x/y.pdf'), 'd:/x')
  })
})

describe('the recognized row and chip', () => {
  const file = detectPaste('C:\\docs\\relatorio.pdf')
  const web = detectPaste('github.com')

  test('a path: "Abrir <nome>" with the viewer tag, in Tudo and in Arquivos only', () => {
    const it = detectedItem(file, 'all')!
    assert.equal(it.name, 'Abrir relatorio.pdf')
    assert.equal(it.tag, 'Prévia')
    assert.equal(it.detected, true)
    assert.equal(scopeOfItem(it), 'file')
    assert.ok(detectedItem(file, 'file'))
    assert.equal(detectedItem(file, 'web'), undefined)
    assert.equal(detectedItem(file, 'profile'), undefined)
    assert.deepEqual(choiceOf(it.id, []), { kind: 'paste:file', ref: 'C:\\docs\\relatorio.pdf' })
  })

  test('an address: "Abrir <endereço>" in Tudo and in Navegador', () => {
    const it = detectedItem(web, 'all')!
    assert.equal(it.name, 'Abrir github.com')
    assert.equal(it.tag, 'Navegador')
    assert.equal(scopeOfItem(it), 'web')
    assert.ok(detectedItem(web, 'web'))
    assert.equal(detectedItem(web, 'file'), undefined)
    assert.deepEqual(choiceOf(it.id, []), { kind: 'paste:web', ref: 'github.com' })
  })

  test('the dashed chip only while no type is chosen', () => {
    assert.equal(detectedChip(file, 'all'), 'arquivo detectado')
    assert.equal(detectedChip(web, 'all'), 'endereço detectado')
    assert.equal(detectedChip(web, 'web'), undefined)
    assert.equal(detectedChip(undefined, 'all'), undefined)
  })

  test('the recognized row comes first and the digits are renumbered', () => {
    const a = sourceItemOf('channel', { id: 'c1', name: '#tether', hint: '', icon: 'chats-circle', section: { label: 'Canais', icon: 'chats-circle' } })
    const rows = withDetectedRow(chooserRows([a], '', []), detectedItem(web, 'all'))
    const items = rows.flatMap(r => (r.kind === 'item' ? [[r.item.id, r.n]] : []))
    assert.deepEqual(items, [['paste:web:github.com', 1], ['src:channel:c1', 2]])
    assert.equal(withDetectedRow(rows, undefined).length, rows.length)
  })
})

describe('the sources\' rows', () => {
  const channel = sourceItemOf('channel', { id: 'abc', name: '#tether', hint: '2 mensagens novas', icon: 'chats-circle', section: { label: 'Canais', icon: 'chats-circle' }, badge: '2' })
  const create = sourceItemOf('channel', { id: 'new', name: 'Criar canal…', hint: '', icon: 'plus', section: { label: 'Novo', icon: 'plus' }, primary: true, button: { verb: 'create', name: 'canal…' } })
  const recentFile = sourceItemOf('file', { id: 'C:\\a\\b.md', name: 'b.md', hint: 'C:\\a', icon: 'note-pencil', section: { label: 'Arquivos recentes', icon: 'clock-counter-clockwise' }, tag: 'Nota' })

  test('the row id names its type and its source id (a path with colons included)', () => {
    assert.equal(channel.id, 'src:channel:abc')
    assert.equal(scopeOfItem(channel), 'channel')
    assert.deepEqual(choiceOf(channel.id, []), { kind: 'src:channel', ref: 'abc' })
    assert.deepEqual(choiceOf(recentFile.id, []), { kind: 'src:file', ref: 'C:\\a\\b.md' })
    assert.equal(choiceOf('src:channel:', []), undefined)
    assert.equal(choiceOf('src:', []), undefined)
  })

  test('each type lists its sources\' rows; Tudo only the "começar" ones until searched', () => {
    const items = [channel, create, recentFile]
    assert.deepEqual(scopeItems(items, 'channel').map(i => i.id), [channel.id, create.id])
    assert.deepEqual(scopeItems(items, 'file').map(i => i.id), [recentFile.id])
    assert.deepEqual(scopeItems(items, 'all').map(i => i.id), [create.id])
    assert.equal(scopeItems(items, 'all', 'tether').length, 3)
  })

  test('the rows are listed under their source\'s heading, numbered as shown', () => {
    const rows = chooserRows([channel, create], '', [])
    assert.deepEqual(rows.map(r => (r.kind === 'sep' ? `# ${r.label}` : `${r.n} ${r.item.name}`)), ['# Canais', '1 #tether', '# Novo', '2 Criar canal…'])
  })

  test('the screens offered are the ones that open as a tab today', () => {
    assert.deepEqual(CHOOSER_SCREENS.map(s => s.type), ['settings', 'keybindings', 'perf', 'extensions', 'quick-actions'])
  })
})
