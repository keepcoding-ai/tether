// The note extension's daemon half (tether de bolso, item 6): the notes and previews open in the app's panes, reached by the
// pane's id. Proved here, over a temp folder: list (no path), read (text, image bytes, `base`, `too-large`), write (only a note,
// only over the right `base`, atomic, `conflict` without writing), the clear refusals (unknown pane, another type, a preview
// written to, a file gone), the person-only gate, `saved` from the app, the event per pane of the file, and the index built
// once per map.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { wire } from '../../extensions/note/daemon.ts'
import { baseOf } from '../../extensions/note/daemon/notes.ts'
import { NOTE_FILE_MAX } from '../../src/remote/items.ts'
import type { DeskMap } from '../../src/daemon/protocol.ts'
import type { ExtRequestContext, ExtRequestHandler } from '../../src/daemon/door/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'tether-note-daemon-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3])
const notePath = join(dir, 'plano.md')
const otherPath = join(dir, 'outra.md')
const htmlPath = join(dir, 'pagina.html')
const imgPath = join(dir, 'foto.png')
const bigPath = join(dir, 'grande.md')
const gonePath = join(dir, 'sumiu.md')
writeFileSync(notePath, 'olá, nota\n')
writeFileSync(otherPath, 'outra')
writeFileSync(htmlPath, '<p>oi</p>')
writeFileSync(imgPath, PNG)
writeFileSync(bigPath, 'x'.repeat(NOTE_FILE_MAX + 1))

function mapOf(): DeskMap {
  return {
    desks: [
      { id: 'd1', name: 'Obra', kind: 'queue', panes: [
        { id: 'slot-a', type: 'terminal', title: 'knot' },
        { id: 'note:n1', type: 'note', title: 'plano.md', file: notePath },
        { id: 'preview:p1', type: 'md-preview', title: 'Prévia: plano.md', file: notePath },
        { id: 'preview:h1', type: 'html-preview', title: 'Prévia: pagina.html', file: htmlPath },
        { id: 'note:big', type: 'note', title: 'grande.md', file: bigPath },
        { id: 'note:gone', type: 'note', title: 'sumiu.md', file: gonePath },
        { id: 'note:nofile', type: 'note', title: 'sem arquivo' },
      ] },
      { id: 'sys', name: 'Sistema', kind: 'system', panes: [{ id: 'preview:i1', type: 'image-preview', title: 'Prévia: foto.png', file: imgPath }] },
    ],
    drawer: [{ id: 'note:n2', type: 'note', title: 'outra.md', file: otherPath }],
  }
}

function fake() {
  const handlers = new Map<string, ExtRequestHandler>()
  const events: { name: string; payload: unknown; to?: string }[] = []
  let map: DeskMap | undefined = mapOf()
  const api = {
    requests: { handle: (name: string, h: ExtRequestHandler) => { handlers.set(name, h); return { dispose: () => handlers.delete(name) } }, onConnClosed: () => ({ dispose() {} }) },
    desks: { map: () => map },
    events: { emit: (name: string, payload?: unknown, opts?: { to?: 'person' }) => { events.push({ name, payload, ...(opts?.to ? { to: opts.to } : {}) }) } },
  }
  wire(api as never)
  const call = async (name: string, args: unknown, client = 'remote'): Promise<any> => handlers.get(name)!(args, { client } as ExtRequestContext)
  const refusal = async (name: string, args: unknown, client = 'remote'): Promise<string> => {
    try { await call(name, args, client) } catch (e) { return (e as { code: string }).code }
    throw new Error(`${name} ${JSON.stringify(args)}: expected a refusal`)
  }
  return { call, refusal, events, setMap: (m: DeskMap | undefined) => { map = m } }
}

describe('the note daemon: list and read', () => {
  test('list: the note and preview panes with a file, by pane, type, title and desk (the drawer named), never a path', async () => {
    const { call } = fake()
    const out = await call('list', {})
    assert.deepEqual(out.notes.map((n: { paneId: string }) => n.paneId), ['note:n1', 'preview:p1', 'preview:h1', 'note:big', 'note:gone', 'preview:i1', 'note:n2'])
    assert.deepEqual(out.notes[0], { paneId: 'note:n1', type: 'note', title: 'plano.md', desk: { id: 'd1', name: 'Obra' } })
    assert.deepEqual(out.notes[6].desk, { id: 'drawer', name: 'Gaveta' })
    assert.equal(out.total, 7)
    assert.equal(JSON.stringify(out).includes(dir.replace(/\\/g, '\\\\')), false, 'no path in the list')
    assert.equal(JSON.stringify(out).includes('tether-note-daemon'), false)
  })

  test('read: text with its base (the SHA-256 of the bytes); an image as base64url with its type; never the path', async () => {
    const { call } = fake()
    const note = await call('read', { paneId: 'note:n1' })
    assert.deepEqual(note, { paneId: 'note:n1', type: 'note', title: 'plano.md', kind: 'text', text: 'olá, nota\n', base: baseOf(readFileSync(notePath)), size: Buffer.byteLength('olá, nota\n') })
    const html = await call('read', { paneId: 'preview:h1' })
    assert.deepEqual([html.kind, html.text], ['text', '<p>oi</p>'])
    const img = await call('read', { paneId: 'preview:i1' })
    assert.deepEqual([img.kind, img.mime, img.size, img.base], ['image', 'image/png', PNG.length, baseOf(PNG)])
    assert.deepEqual(Uint8Array.from(Buffer.from(img.data, 'base64url')), PNG)
    for (const a of [note, html, img]) assert.equal(JSON.stringify(a).includes('tether-note-daemon'), false)
  })

  test('the refusals are clear: too-large unread, a pane unknown or of another type, a file gone or never said', async () => {
    const { refusal } = fake()
    assert.equal(await refusal('read', { paneId: 'note:big' }), 'too-large')
    assert.equal(await refusal('read', { paneId: 'note:nada' }), 'no-pane')
    assert.equal(await refusal('read', { paneId: 'slot-a' }), 'wrong-type')
    assert.equal(await refusal('read', { paneId: 'note:gone' }), 'no-file')
    assert.equal(await refusal('read', { paneId: 'note:nofile' }), 'no-file')
    assert.equal(await refusal('read', {}), 'bad-arg')
  })

  test('only the person asks: the app or a remote client; a cli or an agent is refused; saved is the app\'s alone', async () => {
    const { refusal } = fake()
    for (const client of ['cli', 'test', 'agent']) {
      assert.equal(await refusal('list', {}, client as string), 'not-moderator')
      assert.equal(await refusal('read', { paneId: 'note:n1' }, client as string), 'not-moderator')
    }
    assert.equal(await refusal('saved', { path: notePath }, 'remote'), 'not-moderator')
  })
})

describe('the note daemon: write', () => {
  test('a note over the right base is written whole (no temp left), answers the new base, and tells each pane of the file', async () => {
    writeFileSync(notePath, 'antes')
    const { call, events } = fake()
    const read = await call('read', { paneId: 'note:n1' })
    const out = await call('write', { paneId: 'note:n1', text: 'depois ✓', base: read.base })
    assert.equal(readFileSync(notePath, 'utf8'), 'depois ✓')
    assert.deepEqual(out, { paneId: 'note:n1', base: baseOf(readFileSync(notePath)), size: Buffer.byteLength('depois ✓') })
    assert.equal(readdirSync(dir).some((n) => n.endsWith('.tmp')), false, 'no temp file left')
    assert.deepEqual(events, [{ name: 'note', payload: { id: 'note:n1' }, to: 'person' }, { name: 'note', payload: { id: 'preview:p1' }, to: 'person' }], 'the note and its preview')
  })

  test('a stale base is a conflict and nothing is written; a preview is read-only; a text over the ceiling is too-large', async () => {
    writeFileSync(notePath, 'v1')
    const { call, refusal, events } = fake()
    const read = await call('read', { paneId: 'note:n1' })
    writeFileSync(notePath, 'v2 (o app gravou)')
    assert.equal(await refusal('write', { paneId: 'note:n1', text: 'de longe', base: read.base }), 'conflict')
    assert.equal(readFileSync(notePath, 'utf8'), 'v2 (o app gravou)', 'nothing written')
    assert.deepEqual(events, [])
    const fresh = await call('read', { paneId: 'note:n1' })
    assert.equal(await refusal('write', { paneId: 'preview:p1', text: 'x', base: fresh.base }), 'read-only')
    assert.equal(await refusal('write', { paneId: 'note:n1', text: 'é'.repeat(NOTE_FILE_MAX / 2 + 1), base: fresh.base }), 'too-large', 'counted in UTF-8 bytes')
    assert.equal(await refusal('write', { paneId: 'note:n1', text: 'x', base: 'nope' }), 'bad-arg')
    assert.equal(await refusal('write', { paneId: 'note:gone', text: 'x', base: fresh.base }), 'no-file')
    assert.equal(await refusal('write', { paneId: 'slot-a', text: 'x', base: fresh.base }), 'wrong-type')
  })

  test('saved (the app wrote a note): the panes of that file hear of it, the path in any case on Windows', async () => {
    const { call, events } = fake()
    await call('saved', { path: process.platform === 'win32' ? otherPath.toUpperCase() : otherPath }, 'app')
    assert.deepEqual(events, [{ name: 'note', payload: { id: 'note:n2' }, to: 'person' }])
    events.length = 0
    await call('saved', { path: join(dir, 'ninguem.md') }, 'app')
    assert.deepEqual(events, [], 'a file no pane shows tells nobody')
  })

  test('the index is built once per map: requests on the same map look up; a new map rebuilds it', async () => {
    const f = fake()
    // Reach the Notes through the module: the index counts its builds.
    const { Notes } = await import('../../extensions/note/daemon/notes.ts')
    let map: DeskMap = mapOf()
    const notes = new Notes({ map: () => map, disk: (await import('../../extensions/note/daemon/notes.ts')).nodeNoteDisk, changed: () => {} })
    notes.list(); await notes.read({ paneId: 'note:n1' }); await notes.read({ paneId: 'preview:i1' }); notes.saved({ path: notePath })
    assert.equal(notes.index.builds, 1)
    map = mapOf()
    notes.list()
    assert.equal(notes.index.builds, 2)
    f.setMap(undefined)
    assert.deepEqual((await f.call('list', {})).notes, [], 'no map yet: no notes')
  })
})
