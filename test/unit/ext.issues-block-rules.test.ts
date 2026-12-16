// The rules of the markdown blocks and attachments on the issue's tab (extensions/issues/renderer/block-rules.ts) and the one live
// editor of the window (blocks.ts `EditorSlot`, `Edit`): who may hold it, what is saved and when, where a pasted image goes.
// No DOM: the editor and the container are stubs.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { applyEvent } from '../../extensions/issues/renderer/doc-rules.ts'
import {
  carriesBlock, isItemGone, isOtherFile, itemName, orphanText, otherFile, attachGesture, attachHead, attachLine, attachLink, attachMoreText, attachOrder, attachSplit, attachSummary, attachTip, editorKey, hasPreview, howFor, handover, openAttachment, insertionOf, offsetOf, signTitle, splitFiles, TYPING_MS,
  blockTakerOf, descTakerOf, takenSeeText, textTaken, textTakenLine, bornBlocks, isField, opensBorn, scrollsBorn,
} from '../../extensions/issues/renderer/block-rules.ts'
import { Edit, EditorSlot, type EditorOptions, type LiveEditor } from '../../extensions/issues/renderer/blocks.ts'
import { rowOf } from '../../extensions/issues/renderer/view-rules.ts'
import { Scene } from './issues-screen-fixture.ts'

describe('the sign and the one editor', () => {
  test('the sign says what the next press does', () => {
    assert.equal(signTitle(false), 'Abrir o trecho')
    assert.equal(signTitle(true), 'Recolher o trecho')
  })

  test('the key is the issue and what is written; asking again closes nothing, another asks the holder out', () => {
    const a = editorKey('i1', 'p3')
    assert.equal(handover(undefined, a), undefined)
    assert.equal(handover(a, a), undefined)
    assert.equal(handover(a, editorKey('i1', 'p4')), a)
    assert.equal(handover(a, editorKey('i2', 'p3')), a)
  })
})

describe('where the cursor is and what a pasted image becomes', () => {
  test('offsetOf: 1-based line and column, clamped to the text', () => {
    assert.equal(offsetOf('abc\ndef', 1, 1), 0)
    assert.equal(offsetOf('abc\ndef', 2, 3), 6)
    assert.equal(offsetOf('abc\ndef', 9, 1), 7)
    assert.equal(offsetOf('abc', 1, 99), 3)
  })

  test('the link points at the file, with forward slashes, and its name has no brackets', () => {
    assert.equal(attachLink('Captura [1].png', 'C:\\casa\\anexos\\Captura [1].png'), '[Captura 1.png](<C:/casa/anexos/Captura [1].png>)')
  })

  test('the link goes on a line of its own', () => {
    assert.deepEqual(insertionOf('texto', 5, 'L'), { at: 5, insert: '\nL' })
    assert.deepEqual(insertionOf('', 0, 'L'), { at: 0, insert: 'L' })
    assert.deepEqual(insertionOf('a\nb', 2, 'L'), { at: 2, insert: 'L\n' })
    assert.deepEqual(insertionOf('a\nb', 1, 'L'), { at: 1, insert: '\nL' })
  })

  test('files go by path when they have one, an image by content when not, the rest cannot go', () => {
    const f = (name: string, type: string) => ({ name, type, size: 1 })
    const files = [f('a.txt', 'text/plain'), f('b.png', 'image/png'), f('c.pdf', 'application/pdf')]
    const split = splitFiles(files, (x) => (x.name === 'a.txt' ? 'C:\\a.txt' : ''))
    assert.deepEqual(split.withPath.map((x) => x.name), ['a.txt'])
    assert.deepEqual(split.images.map((x) => x.name), ['b.png'])
    assert.deepEqual(split.lost.map((x) => x.name), ['c.pdf'])
  })
})

describe('the attachments: order, "mais N", the gestures and the tip', () => {
  const at = (name: string, day: number) => ({ name, size: 1, at: `2026-12-${String(day).padStart(2, '0')}T10:00:00` })
  const ev = (init: object = {}) => ({ button: 0, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init })

  test('the newest first; a file with no readable time goes last; equals keep the folder order', () => {
    const list = [at('a', 3), { name: 'z', size: 1, at: 'x' }, at('b', 9), at('c', 3)]
    assert.deepEqual(attachOrder(list).map((a) => a.name), ['b', 'a', 'c', 'z'])
  })

  test('up to six all show; seven or more show five and "mais N"; opened, all show', () => {
    assert.deepEqual(attachSplit(6, false), { shown: 6, hidden: 0 })
    assert.deepEqual(attachSplit(7, false), { shown: 5, hidden: 2 })
    assert.deepEqual(attachSplit(12, false), { shown: 5, hidden: 7 })
    assert.deepEqual(attachSplit(7, true), { shown: 7, hidden: 0 })
    assert.equal(attachMoreText(2, false), 'mais 2')
    assert.equal(attachMoreText(0, true), 'Só os mais recentes')
  })

  test('the gestures are the app\'s table, and the plain click peeks', () => {
    assert.equal(attachGesture(ev(), false), 'peek')
    assert.equal(attachGesture(ev({ ctrlKey: true }), false), 'open')
    assert.equal(attachGesture(ev({ ctrlKey: true, altKey: true }), false), 'peek')
    assert.equal(attachGesture(ev({ ctrlKey: true, shiftKey: true }), false), 'view')
    assert.equal(attachGesture(ev({ button: 1 }), false), 'external')
    assert.equal(attachGesture(ev({ metaKey: true }), true), 'open', 'Cmd on a Mac')
    assert.equal(attachGesture(ev({ ctrlKey: true }), true), undefined, 'Ctrl on a Mac is the right click')
    assert.equal(attachGesture(ev({ shiftKey: true }), false), undefined)
    assert.equal(attachGesture(ev({ button: 2 }), false), undefined)
  })

  test('what has no preview opens through the app\'s plain open; the rest keeps the gesture', () => {
    assert.deepEqual(['a.zip', 'dados.XLSX', 'a.pdf'].map(hasPreview), [false, false, false])
    assert.deepEqual(['a.md', 'print.png', 'Makefile', 'x.ts'].map(hasPreview), [true, true, true, true])
    assert.equal(howFor('peek', false), 'open')
    assert.equal(howFor('external', false), 'open')
    assert.equal(howFor('peek', true), 'peek')
  })

  test('opening an attachment: the file of the issue, through the one door, the way the gesture asked; a refusal is said', async () => {
    const opened: string[] = []
    const said: string[] = []
    const ports = (fail?: string) => ({
      pathOf: (issue: string, name: string) => (fail ? Promise.reject(new Error(fail)) : Promise.resolve(`C:/issues/${issue}/${name}`)),
      open: (path: string, how: string) => { opened.push(`${how} ${path}`) },
      say: (text: string) => { said.push(text) },
    })
    await openAttachment(ports(), 'i_1', 'r.md')
    await openAttachment(ports(), 'i_1', 'r.md', 'open')
    await openAttachment(ports(), 'i_1', 'a.zip', 'peek')
    await openAttachment(ports('Não há esse anexo'), 'i_1', 'x.md', 'peek')
    assert.deepEqual(opened, ['peek C:/issues/i_1/r.md', 'open C:/issues/i_1/r.md', 'open C:/issues/i_1/a.zip'])
    assert.deepEqual(said, ['Não há esse anexo'])
  })

  test('the tip: name and size, then a line per gesture; with no preview, two lines', () => {
    assert.equal(attachTip('r.md', '2 KB', false), 'r.md · 2 KB\nClique: espiar\nCtrl+clique: abrir em guia\nCtrl+Shift+clique: visualizar\nbotão do meio: abrir fora do tether')
    assert.match(attachTip('r.md', '2 KB', true), /Cmd\+clique: abrir em guia\nCmd\+Shift\+clique: visualizar/)
    assert.equal(attachTip('a.zip', '1 MB', false), 'a.zip · 1 MB\nSem prévia no tether\nClique: abrir fora do tether')
  })
})

describe('the attachments as the section reads them', () => {
  test('a row: name, size, who and when; the signature changes with any of them', () => {
    const now = Date.parse('2026-12-12T15:00:00')
    const a = attachLine({ name: 'r.txt', size: 2048, at: '2026-12-12T14:10:00', by: 'a1', byName: 'ana' }, now)
    assert.deepEqual([a.name, a.size, a.who, a.when], ['r.txt', '2 KB', 'ana', 'hoje, 14:10'])
    assert.notEqual(a.sig, attachLine({ name: 'r.txt', size: 2049, at: '2026-12-12T14:10:00', by: 'a1', byName: 'ana' }, now).sig)
    assert.equal(attachLine({ name: 'x', size: 1, at: '2026-12-12T14:10:00' }, now).who, '', 'a file put there by hand has no author')
  })

  test('the head counts, and a refusal says its sentence after what went in', () => {
    assert.equal(attachHead(1), '1')
    assert.equal(attachHead(3), '3')
    assert.equal(attachSummary(2, []), undefined)
    assert.equal(attachSummary(1, ['.env: arquivo com nome de segredo.']), '1 anexado. .env: arquivo com nome de segredo.')
    assert.equal(attachSummary(0, ['a: x', 'b: y']), 'a: x b: y')
  })
})

describe('the row and the event carry what the screen needs', () => {
  test('an attachment carries a block by its own entry, whatever its name; an item by its flag; the mark is part of the row', () => {
    const doc = new Scene('um').document()
    const a = { name: 'p1', size: 1, at: '2026-12-12T14:10:00' }
    const withFiles = { ...doc, attachments: [{ ...a, block: true as const }, { ...a, name: 'x"].md' }] }
    assert.deepEqual(['file:p1', 'p1', 'file:x"].md', 'file:nao-tem'].map((k) => carriesBlock(withFiles, k)), [true, false, false, false])
    assert.equal(carriesBlock(doc, 'file:p1'), false)
    const now = Date.parse('2026-12-12T15:00:00')
    assert.deepEqual([attachLine(a, now).mark, attachLine({ ...a, mark: 'pronto' }, now).mark], ['', 'pronto'])
    assert.notEqual(attachLine(a, now).sig, attachLine({ ...a, mark: 'pronto' }, now).sig)
  })

  test('another file under the name: gone, or an id that differs, came or went; an item never is; with no id the name holds', () => {
    const a = { name: 'r.md', size: 1, at: '2026-12-14T10:00:00Z' }
    const now = (id?: string): Parameters<typeof otherFile>[0] => ({ attachments: [id === undefined ? a : { ...a, id }] })
    assert.deepEqual([otherFile(now('x'), 'file:r.md', 'x'), otherFile(now(), 'file:r.md', undefined), otherFile(now(), 'p1', undefined)], [false, false, false])
    assert.deepEqual([otherFile(now('y'), 'file:r.md', 'x'), otherFile(now(), 'file:r.md', 'x'), otherFile(now('x'), 'file:r.md', undefined), otherFile({}, 'file:r.md', undefined)], [true, true, true, true])
    assert.deepEqual([{ code: 'other-file' }, { code: 'no-attachment' }, { code: 'offline' }, new Error('x'), undefined].map(isOtherFile), [true, true, false, false, false])
    assert.deepEqual(['no-item', 'other-file', 'no-attachment', undefined].map((code) => [isItemGone({ code }), isOtherFile({ code })]), [[true, false], [false, true], [false, true], [false, false]])
    assert.equal(orphanText(itemName('Montar a prateleira')), '“Montar a prateleira” foi tirado da issue. O que você escreveu continua aqui: copie antes de fechar.')
    assert.deepEqual([itemName('x'.repeat(80)).length, itemName('x'.repeat(81))], [82, `“${'x'.repeat(79)}…”`])
    assert.equal(orphanText('relatorio.pdf'), 'relatorio.pdf foi tirado da issue. O que você escreveu continua aqui: copie antes de fechar.')
  })

  test('an item with a block says so in its row, and an event of the attachments asks for a reading', () => {
    const scene = new Scene('um\ndois')
    assert.equal('block' in rowOf(scene.document(), 'p1')!, false)
    const doc = scene.document()
    const withBlock = { ...doc, plan: doc.plan.map((p) => (p.id === 'p1' ? { ...p, block: true as const } : p)) }
    assert.equal(rowOf(withBlock, 'p1')!.block, true)
    assert.equal(rowOf(withBlock, 'p2')!.block, undefined)
    const later = { ...doc.summary, updated: new Date(Date.parse(doc.summary.updated) + 1000).toISOString() }
    assert.equal(applyEvent(doc, { id: doc.summary.id, rev: doc.rev, summary: later, attachments: true }).reread, true)
    assert.equal(applyEvent(doc, { id: doc.summary.id, rev: doc.rev, summary: doc.summary, attachments: true }).reread, false, 'an event that is not newer asks for nothing')
  })
})

/** An editor that is only a text and a cursor; `made` counts the live ones. */
function rig() {
  const made: { ed: LiveEditor; options: EditorOptions; live: boolean }[] = []
  const factory = (_parent: unknown, options: EditorOptions): Promise<LiveEditor> => {
    let text = options.text
    const entry = { options, live: true } as { ed: LiveEditor; options: EditorOptions; live: boolean }
    entry.ed = {
      text: () => text, cursor: () => text.length, insert: (at, t) => { text = text.slice(0, at) + t + text.slice(at) }, replace: (t) => { text = t }, focus: () => undefined,
      dispose: () => { entry.live = false },
    }
    ;(entry as { type?: (t: string) => void }).type = (t: string) => { text = t; options.onChange() }
    made.push(entry)
    return Promise.resolve(entry.ed)
  }
  const listeners: string[] = []
  const container = { addEventListener: (t: string) => listeners.push(t), removeEventListener: () => undefined, replaceChildren: () => undefined } as unknown as HTMLElement
  const saves: string[] = []
  const slot = new EditorSlot()
  const edit = (key: string, text: string, ends: string[] = []) => new Edit({
    key, slot, factory: factory as never, container, host: container, text, say: () => undefined, what: 'description',
    save: (t) => { saves.push(`${key}=${t}`); return Promise.resolve() }, onEnd: () => { ends.push(key) },
  })
  return { made, saves, slot, edit, live: () => made.filter((m) => m.live).length, type: (i: number, t: string) => (made[i] as unknown as { type(t: string): void }).type(t) }
}

describe('Edit and the slot: one live editor in the window', () => {
  test('a second editor asks the first out: it is saved and closed before the new one is made', async () => {
    const r = rig()
    const ends: string[] = []
    const one = r.edit('i1|p1', 'um', ends)
    await one.started
    assert.equal(r.live(), 1)
    r.type(0, 'um, mudado')
    const two = r.edit('i1|p2', 'dois', ends)
    await two.started
    assert.equal(r.live(), 1, 'one live editor')
    assert.deepEqual(r.saves, ['i1|p1=um, mudado'])
    assert.deepEqual(ends, ['i1|p1'])
    assert.equal(r.slot.holder, 'i1|p2')
  })

  test('blur saves at once; text equal to what is saved asks for nothing; no timer is left after the save', async () => {
    const r = rig()
    const e = r.edit('i1|p1', 'um')
    await e.started
    await e.flush()
    assert.deepEqual(r.saves, [], 'nothing changed, nothing asked')
    r.type(0, 'novo')
    await e.flush()
    assert.deepEqual(r.saves, ['i1|p1=novo'])
    await e.flush()
    assert.equal(r.saves.length, 1, 'saved text is not saved again')
    await e.finish()
    assert.equal(r.live(), 0)
    assert.equal(r.slot.live, 0)
  })

  test('typing saves by itself after the pause, and only once', async () => {
    const r = rig()
    const e = r.edit('i1|p1', 'um')
    await e.started
    r.type(0, 'a')
    r.type(0, 'ab')
    assert.deepEqual(r.saves, [])
    await new Promise((res) => setTimeout(res, TYPING_MS + 200))
    assert.deepEqual(r.saves, ['i1|p1=ab'])
    await e.finish()
  })
})

describe('a text somebody else changed while the person writes it', () => {
  test('taken only when the new text is neither her base nor what she has', () => {
    assert.equal(textTaken('a', 'ab', 'x'), true)
    assert.equal(textTaken('a', 'ab', 'a'), false, 'it went back to her base')
    assert.equal(textTaken('a', 'ab', 'ab'), false, 'it says what she wrote')
    assert.equal(textTaken('a', 'a', 'x'), true, 'nothing of hers unsaved still pauses: she chooses')
  })

  test('the line says who, what and how, for a block and for the description', () => {
    const kai = { by: 'a1', byName: 'Kai' }
    assert.equal(textTakenLine('block', 'um', 'dois', kai), 'Kai mudou o trecho enquanto você escrevia.')
    assert.equal(textTakenLine('description', 'um', 'dois', kai), 'Kai mudou a descrição enquanto você escrevia.')
    assert.equal(textTakenLine('block', '', 'dois', kai), 'Kai escreveu o trecho enquanto você escrevia.')
    assert.equal(textTakenLine('description', 'um', ' ', kai), 'Kai tirou a descrição enquanto você escrevia.')
    assert.equal(textTakenLine('description', 'um', 'dois', { by: 'user', byName: 'Guga' }), 'Você mudou a descrição noutra guia.')
    assert.equal(textTakenLine('block', 'um', 'dois', { by: 'user', byName: 'Guga' }), 'Você mudou o trecho noutra guia.')
    assert.equal(textTakenLine('block', 'um', 'dois', 'nobody'), 'Alguém mudou o trecho enquanto você escrevia.')
    assert.equal(textTakenLine('block', 'um', 'dois', undefined), 'O trecho foi mudado enquanto você escrevia.')
    assert.equal(textTakenLine('description', 'um', '', undefined), 'A descrição foi tirada enquanto você escrevia.')
    assert.equal(textTakenLine('description', '', 'dois', undefined), 'A descrição foi escrita enquanto você escrevia.')
    assert.deepEqual([takenSeeText(false), takenSeeText(true)], ['Ver o texto novo', 'Esconder o texto novo'])
  })

  test('who: the newest act on that text in the activity; the vision alone is not the description, another item or file is not the block', () => {
    const line = (act: string, text: string, by: string, item?: string) => ({ at: '', act, text, by, byName: by.toUpperCase(), n: 0, ...(item ? { item } : {}) })
    const lines = [
      line('describe', 'mudou a visão', 'v'),
      line('block', 'trocou o bloco de p2 “x” (3 caracteres)', 'b', 'p2'),
      line('block', 'trocou o bloco do anexo a.md.bak (3 caracteres)', 'f'),
      line('block', 'trocou o bloco do anexo a.md (3 caracteres)', 'g'),
      line('block', 'tirou o bloco do anexo b.md', 'h'),
      line('describe', 'mudou a visão e a descrição', 'd'),
      line('block', 'escreveu o bloco de p1 “y” (3 caracteres)', 'c', 'p1'),
    ]
    assert.deepEqual(descTakerOf(lines), { by: 'd', byName: 'D' })
    assert.deepEqual(blockTakerOf(lines, 'p1'), { by: 'c', byName: 'C' })
    assert.deepEqual(blockTakerOf(lines, 'p2'), { by: 'b', byName: 'B' })
    assert.deepEqual(blockTakerOf(lines, 'file:a.md'), { by: 'g', byName: 'G' })
    assert.deepEqual(blockTakerOf(lines, 'file:b.md'), { by: 'h', byName: 'H' })
    assert.equal(blockTakerOf(lines, 'p3'), undefined)
    assert.equal(descTakerOf([line('describe', 'mudou a visão', 'v')]), undefined)
  })
})

describe('a block new to its item', () => {
  test('only an item that was there without a block and has one now; not a new item, not a block that only changed', () => {
    const s = new Scene('a\nb\nc')
    const before = s.document()
    const [p1, p2, p3] = s.items.plan.map((p) => p.id) as [string, string, string]
    s.items = { ...s.items, plan: s.items.plan.map((p) => (p.id === p2 ? { ...p, block: true } : p)) } as never
    const mid = s.document()
    assert.deepEqual(bornBlocks(before, [p1, p2], mid), [p2])
    // The first reading has nothing to be new against.
    assert.deepEqual(bornBlocks(undefined, [p2], mid), [])
    // The block was there and changed: not new.
    assert.deepEqual(bornBlocks(mid, [p2], mid), [])
    // An item that came with its block is new to the issue, not to its block.
    s.item({ add: { section: 'yours', text: 'novo' } })
    const y = s.items.yours[0]!.id
    s.items = { ...s.items, yours: s.items.yours.map((x) => ({ ...x, block: true })), plan: s.items.plan.map((p) => (p.id === p3 ? { ...p, block: true } : p)) } as never
    assert.deepEqual(bornBlocks(mid, [y, p3], s.document()), [p3])
  })

  test('it opens by itself only from the channel she is in: the issue tied to it and turned to it, or the channel beside', () => {
    assert.equal(opensBorn({ tied: 'c1', turned: true, beside: false }), true)
    assert.equal(opensBorn({ tied: 'c1', turned: false, beside: true }), true)
    assert.equal(opensBorn({ tied: 'c1', turned: false, beside: false }), false, 'the channel is not where she is')
    assert.equal(opensBorn({ tied: undefined, turned: false, beside: true }), false, 'an issue with no channel')
  })

  test('it comes into view only with the issue in sight and nobody writing in it or in another of its fields', () => {
    assert.equal(scrollsBorn({ inSight: true, writing: false, inField: false }), true)
    assert.equal(scrollsBorn({ inSight: true, writing: true, inField: false }), false)
    assert.equal(scrollsBorn({ inSight: true, writing: false, inField: true }), false)
    assert.equal(scrollsBorn({ inSight: false, writing: false, inField: false }), false)
    assert.deepEqual(['INPUT', 'textarea', 'SELECT', 'IFRAME', 'BUTTON', 'DIV'].map((tagName) => isField({ tagName })), [true, true, true, true, false, false])
    assert.equal(isField({ tagName: 'DIV', isContentEditable: true }), true)
    assert.equal(isField(null), false)
  })
})
