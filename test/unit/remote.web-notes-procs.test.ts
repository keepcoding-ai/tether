// The pocket app's notes, previews and processes on the web (tether de bolso, M5 5b2): the pure rules
// (remote/web/src/notes-rules.ts, procs-rules.ts), read over bodies the real portal projects (src/remote/projection.ts
// resultBody), the rows of "Itens" that open them (bolso-rules.ts, items-rules.ts), and their lists over a made-up session
// (items-lists.ts). No DOM, no wire.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { opByName, RES_STATUS } from '../../src/remote/index.ts'
import { NOTE_FILE_MAX } from '../../src/remote/items.ts'
import { IMAGE_TYPES } from '../../src/remote/files.ts'
import { resultBody, type ResultSource } from '../../src/remote/projection.ts'
import type { OpName } from '../../src/remote/scopes.ts'
import { itemRowsOf, openNow } from '../../remote/web/src/bolso-rules.ts'
import { createItemLists } from '../../remote/web/src/items-lists.ts'
import { kindOfRow, kindOfThing, listsOfChange, ROW_OF_KIND, touches } from '../../remote/web/src/items-rules.ts'
import {
  isConflict, NOTE_BYTES_MAX, noteDocOf, noteRefusal, noteSaveOf, notesOf, noteSub, onNoteChanged, PREVIEW_IMAGE_TYPES, previewOf, rowsOfList, writtenBaseOf,
} from '../../remote/web/src/notes-rules.ts'
import {
  authorText, portsText, procActsOf, procEventText, procInfoOf, procsOf, procsRefusal, procStatusText, procSub,
} from '../../remote/web/src/procs-rules.ts'
import type { Reply } from '../../remote/web/src/live.ts'

const projected = <K extends OpName>(op: K, answer: unknown): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(resultBody(op, { answer, home: 'C:\\Users\\pessoa' } as ResultSource<K>))) as Record<string, unknown>
const BASE = 'a'.repeat(64)
const entry = (extension: string, id: string, title?: string) => ({ extension, kind: 'paneType' as const, id, use: 'item' as const, ...(title ? { title, icon: 'eye' } : {}) })

describe('5b2: the rows of "Itens" that open the notes, the previews and the processes', () => {
  test('the note extension gives two rows, "Notas" and "Prévias"; each row opens its list; an unknown row has none', () => {
    const rows = itemRowsOf([
      entry('note', 'html-preview', 'Prévias'), entry('note', 'image-preview', 'Prévias'), entry('note', 'md-preview', 'Prévias'), entry('note', 'note', 'Notas'),
      entry('processes', 'process', 'Processos'), entry('remote', 'remote.devices', 'Aparelhos'),
    ])
    assert.deepEqual(rows.map(r => [r.key, r.title]), [['item:note.previews', 'Prévias'], ['item:note', 'Notas'], ['item:processes', 'Processos'], ['item:remote', 'Aparelhos']])
    assert.deepEqual(rows.map(r => kindOfRow(r.key)), ['previews', 'notes', 'procs', undefined])
    assert.equal(kindOfRow('item:issues'), 'issues')
    for (const [k, row] of Object.entries(ROW_OF_KIND)) assert.equal(kindOfRow(row), k)
    assert.equal(kindOfThing('preview'), 'previews')
    assert.equal(kindOfThing('proc'), 'procs')
  })

  test('a note, a preview or a process says itself when it is gone; a note change touches only its own pane and makes no list old', () => {
    for (const kind of ['note', 'preview', 'proc'] as const) assert.equal(openNow({ kind, id: 'x' }, undefined, []), 'there')
    assert.equal(touches({ kind: 'note', id: 'note:n1' }, { kind: 'note', id: 'note:n1' }), true)
    assert.equal(touches({ kind: 'note', id: 'note:n1' }, { kind: 'note', id: 'note:n2' }), false)
    assert.equal(touches({ kind: 'preview', id: 'preview:p1' }, { kind: 'note', id: 'preview:p1' }), true)
    assert.equal(touches({ kind: 'note', id: 'note:n1' }, { kind: 'issue', id: 'note:n1' }), false)
    assert.equal(touches({ kind: 'proc', id: 'api' }, { kind: 'note', id: 'api' }), false)
    assert.deepEqual(listsOfChange({ kind: 'note', id: 'note:n1' }), [])
  })
})

describe('5b2: the notes and the previews', () => {
  const listed = projected('notes.list', {
    notes: [
      { paneId: 'note:n1', type: 'note', title: 'plano.md', desk: { id: 'd1', name: 'Obra' } },
      { paneId: 'preview:p1', type: 'md-preview', title: 'Prévia: plano.md' },
      { paneId: 'preview:h1', type: 'html-preview', title: 'C:\\Users\\pessoa\\site\\index.html' },
      { paneId: 'terminal:t1', type: 'note', title: 'x' },
      { paneId: 'note:n2', type: 'web', title: 'x' },
    ],
    total: 5,
  })

  test('the list over the portal: a row without its pane or with an odd type is dropped; split by type; no path in a title', () => {
    const l = notesOf(listed)!
    assert.deepEqual(l.rows.map(r => r.id), ['note:n1', 'preview:p1', 'preview:h1'])
    assert.deepEqual(rowsOfList(l.rows, 'notes').map(r => r.id), ['note:n1'])
    assert.deepEqual(rowsOfList(l.rows, 'previews').map(r => r.id), ['preview:p1', 'preview:h1'])
    assert.equal(noteSub(l.rows[0]!), 'Nota · mesa Obra')
    assert.equal(noteSub(l.rows[2]!), 'HTML')
    assert.doesNotMatch(l.rows[2]!.title, /pessoa/)
    assert.equal(notesOf({}), undefined)
  })

  test('a read: a text with its base; an image with its bytes; a body without its base is no read', () => {
    const t = noteDocOf(projected('notes.read', { paneId: 'note:n1', type: 'note', title: 'plano.md', kind: 'text', text: '# Plano\n', base: BASE, size: 8 }))!
    assert.equal(t.kind, 'text')
    assert.equal(t.kind === 'text' && t.text, '# Plano\n')
    assert.equal(t.base, BASE)
    const i = noteDocOf(projected('notes.read', { paneId: 'preview:i1', type: 'image-preview', title: 'foto.png', kind: 'image', mime: 'image/png', data: 'iVBORw0KGgo', base: BASE, size: 8 }))!
    assert.deepEqual(previewOf(i), { show: 'image', mime: 'image/png', data: 'iVBORw0KGgo' })
    assert.equal(noteDocOf({ paneId: 'note:n1', type: 'note', kind: 'text', text: 'x' }), undefined)
    assert.equal(writtenBaseOf(projected('notes.write', { paneId: 'note:n1', base: BASE, size: 3 })), BASE)
    assert.equal(writtenBaseOf({}), undefined)
  })

  test('what a preview draws: markdown, HTML (to its sandbox), an image only of the types the page draws', () => {
    const doc = (type: string, text = 'x') => noteDocOf({ paneId: 'preview:p', type, title: 't', kind: 'text', text, base: BASE, size: 1 })!
    assert.deepEqual(previewOf(doc('md-preview', '**a**')), { show: 'markdown', text: '**a**' })
    assert.deepEqual(previewOf(doc('html-preview', '<p>oi</p>')), { show: 'html', html: '<p>oi</p>' })
    const odd = noteDocOf({ paneId: 'preview:i', type: 'image-preview', title: 't', kind: 'image', mime: 'application/octet-stream', data: 'AA', base: BASE, size: 1 })!
    assert.equal(previewOf(odd).show, 'none')
    assert.deepEqual([...PREVIEW_IMAGE_TYPES], [...IMAGE_TYPES])
  })

  test('a save: nothing when the text is the same; too large past the ceiling; else the text over the base it read', () => {
    assert.equal(NOTE_BYTES_MAX, NOTE_FILE_MAX)
    const held = { text: 'a', base: BASE }
    assert.equal(noteSaveOf('note:n1', held, 'a'), 'nothing')
    assert.deepEqual(noteSaveOf('note:n1', held, 'ab'), { paneId: 'note:n1', text: 'ab', base: BASE })
    assert.equal(noteSaveOf('note:n1', held, 'é'.repeat(NOTE_BYTES_MAX / 2 + 1)), 'too-large', 'counted in UTF-8 bytes')
  })

  test('a change at the PC: read again without edits; kept as typed with them (the save will meet the conflict)', () => {
    assert.equal(onNoteChanged(false), 'reload')
    assert.equal(onNoteChanged(true), 'keep')
  })

  test('the refusals in words: the conflict, the pane gone, the file gone, too large, a preview written to', () => {
    assert.equal(isConflict({ error: 'conflict' }), true)
    assert.equal(isConflict({ error: 'failed' }), false)
    assert.match(noteRefusal(RES_STATUS.failed, { error: 'conflict' }), /mudou no computador/)
    assert.match(noteRefusal(RES_STATUS.notFound, { error: 'no-pane' }), /não está mais aberta/)
    assert.match(noteRefusal(RES_STATUS.notFound, { error: 'no-file' }), /não existe mais/)
    assert.match(noteRefusal(RES_STATUS.failed, { error: 'too-large' }), /grande demais/)
    assert.match(noteRefusal(RES_STATUS.failed, { error: 'read-only' }), /só se lê/)
    assert.match(noteRefusal(RES_STATUS.noScope, {}), /permissão/)
  })
})

describe('5b2: the processes', () => {
  const card = { command: 'npm run serve', cwd: 'C:\\Users\\pessoa\\api', ports: [3000], createdAt: '2026-12-14T10:00:00.000Z', description: 'a API' }
  const proc = (o: Record<string, unknown> = {}) => ({ name: 'api', status: 'running', run: 2, pid: 99, card, ports: [{ port: 3000, listening: true }], memoryMB: 120.4, startedAt: '2026-12-14T10:00:00.000Z', startedBy: { kind: 'agent', name: 'dono', agent: 'claude' }, ...o })

  test('the list and the info over the portal; the history newest first; no env value, no path of the cwd shown', () => {
    const l = procsOf(projected('procs.list', { procs: [proc(), proc({ name: 'db', status: 'stopped', ports: undefined })] }))!
    assert.deepEqual(l.rows.map(p => [p.name, p.status]), [['api', 'running'], ['db', 'stopped']])
    assert.equal(procSub(l.rows[0]!), 'rodando · :3000 escutando')
    assert.equal(procSub(l.rows[1]!), 'parado · :3000 fechada', 'the card\'s ports when it does not run')
    const info = procInfoOf(projected('procs.info', { proc: proc(), events: [
      { kind: 'started', ts: '2026-12-14T10:00:00.000Z', run: 2, by: { kind: 'app' } },
      { kind: 'ended', ts: '2026-12-14T11:00:00.000Z', run: 2, cause: 'requested', code: 0 },
    ] }))!
    assert.equal(info.proc.command, 'npm run serve')
    assert.deepEqual(info.events.map(e => e.kind), ['ended', 'started'])
    assert.equal(procEventText(info.events[0]!), 'parou a pedido (execução 2), código 0')
    assert.equal(authorText(info.events[1]!.by), 'você (pelo app)')
    assert.equal(authorText(info.proc.startedBy), 'dono (claude)')
    assert.equal(procInfoOf({}), undefined)
    assert.equal(procsOf({}), undefined)
  })

  test('the acts: only with manage:procs; start what does not run, stop or restart what runs, nothing while it stops', () => {
    assert.deepEqual(procActsOf({ status: 'running' }, false), [])
    assert.deepEqual(procActsOf({ status: 'running' }, true), ['restart', 'stop'])
    assert.deepEqual(procActsOf({ status: 'exited' }, true), ['start'])
    assert.deepEqual(procActsOf({ status: 'stopping' }, true), [])
  })

  test('the words: the state, the ports, a refusal of the read', () => {
    assert.equal(procStatusText({ status: 'exited', external: false, exitCode: 1 }), 'encerrou sozinho (1)')
    assert.equal(procStatusText({ status: 'running', external: true }), 'externo (adotado)')
    assert.equal(portsText([{ port: 80, listening: false }]), ':80 fechada')
    assert.match(procsRefusal(RES_STATUS.noScope, {}), /permissão para ver processos/)
    assert.match(procsRefusal(RES_STATUS.notFound, { error: 'unknown-proc' }), /não existe mais/)
  })
})

describe('5b2: the lists of notes and processes over a session', () => {
  const fake = (answers: Record<number, Reply[]>) => {
    const asked: number[] = []
    return { asked, session: { request: async (op: number): Promise<Reply> => { asked.push(op); return answers[op]?.shift() ?? { status: RES_STATUS.ok, body: {} } } } }
  }
  const settle = (): Promise<void> => new Promise(r => setTimeout(r, 0))
  const NOTES = opByName('notes.list')!.code
  const PROCS = opByName('procs.list')!.code

  test('the notes and the previews share one reading; entering a list again reads it again (no notice keeps it fresh); showing does not', async () => {
    const body = { notes: [{ paneId: 'note:n1', type: 'note', title: 'a' }, { paneId: 'preview:p1', type: 'md-preview', title: 'b' }], total: 2 }
    const f = fake({ [NOTES]: [{ status: RES_STATUS.ok, body }, { status: RES_STATUS.ok, body }] })
    const lists = createItemLists(f.session)
    lists.entered('notes')
    lists.show('notes')
    await settle()
    lists.show('previews')
    lists.show('notes')
    await settle()
    assert.equal(lists.reads().notes, 1, 'one reading for both lists, a repaint reads nothing')
    assert.equal(lists.notes.rows.length, 2)
    lists.entered('previews')
    lists.show('previews')
    await settle()
    assert.equal(lists.reads().notes, 2)
    lists.changed({ kind: 'note', id: 'note:n1' }, 'notes')
    await settle()
    assert.equal(lists.reads().notes, 2, 'a file written makes no list old')
    lists.dispose()
  })

  test('the processes: refused without manage:procs, in words; what passes one answer is counted', async () => {
    const f = fake({ [PROCS]: [{ status: RES_STATUS.noScope, body: {} }, { status: RES_STATUS.ok, body: { procs: [{ name: 'api', status: 'running', card: {} }], more: 3 } }] })
    const lists = createItemLists(f.session)
    lists.show('procs')
    await settle()
    assert.match(lists.procs.problem ?? '', /permissão para ver processos/)
    lists.entered('procs')
    lists.show('procs')
    await settle()
    assert.equal(lists.procs.problem, undefined)
    assert.deepEqual(lists.procs.rows.map(p => p.name), ['api'])
    assert.equal(lists.procs.beyond, 3)
    lists.dispose()
  })
})
