// Editing and deleting one's own speech (extensions/channels): the pure rules (what may be refused and why, the fold of the edit
// and deletion notices over the speeches) and the record (store.ts) that only ever grows: the reads fold, the files keep what was said.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openStore, type ChannelStore } from '../../extensions/channels/daemon/store.ts'
import { AMEND_WINDOW, amendRefusal, foldAmends, spokeAfter, USER, type Channel, type Line } from '../../extensions/channels/rules.ts'
import { amendWhy, AMEND_TEXT, removeSpeechDialog } from '../../extensions/channels/renderer/texts.ts'
import { applyLine, applyPage, emptyTimeline, foldedTimeline, mergeNewest, rowsOf, type SayRow } from '../../extensions/channels/renderer/view-model.ts'

const A = 'a1b2c3d4'
const at = (n: number): string => new Date(Date.UTC(2026, 11, 6, 12, 0, n)).toISOString()
const mine = (seq: number, body: string, extra: Partial<Line> = {}): Line => ({ seq, at: at(seq), kind: 'message', from: { seat: USER, id: USER, name: 'Guga', role: 'moderator' }, body, ...extra })
const theirs = (seq: number, body = 'resposta'): Line => ({ seq, at: at(seq), kind: 'message', from: { seat: A, id: A, name: 'claude', role: 'member' }, body })
const amend = (seq: number, target: number, type: 'edit' | 'delete', body?: string): Line => ({
  seq, at: at(seq), kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, body: `Guga ${type === 'edit' ? 'editou' : 'apagou'} a fala #${target}`,
  event: { type, by: USER }, amend: { seq: target, ...(body !== undefined ? { body } : {}) },
})
const channel = (closed = false): Channel => ({
  id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'user' }, createdAt: at(0), createdBy: USER, members: {}, seenByUser: 0, ...(closed ? { closed: { at: at(0), by: USER } } : {}),
})

describe('foldAmends: the notices over the speeches', () => {
  test('an edit gives the speech its new text and the time of the edit; the latest edit wins; the others are the same objects', () => {
    const lines = [mine(1, 'um'), theirs(2), mine(3, 'três')]
    const out = foldAmends(lines, [amend(4, 1, 'edit', 'um, certo'), amend(5, 1, 'edit', 'um, certíssimo')])
    assert.equal(out[0]!.body, 'um, certíssimo')
    assert.equal(out[0]!.editedAt, at(5))
    assert.equal(out[1], lines[1])
    assert.equal(out[2], lines[2])
    assert.equal(lines[0]!.body, 'um', 'the line read from the record is never changed')
  })

  test('a deletion leaves a tombstone: no body, no files, `deletedAt`; what comes after it is ignored', () => {
    const files = [{ name: 'a.png', path: '/x/a.png', size: 3, type: 'image/png' }]
    const out = foldAmends([mine(1, 'segredo', { files })], [amend(2, 1, 'delete'), amend(3, 1, 'edit', 'de volta')])
    assert.equal(out[0]!.body, '')
    assert.equal(out[0]!.deletedAt, at(2))
    assert.equal(out[0]!.files, undefined)
    assert.equal(out[0]!.editedAt, undefined)
  })

  test('only the person\'s own messages are touched; a notice of the page itself counts; no notice at all is the same list', () => {
    const lines = [theirs(1), mine(2, 'dois'), amend(3, 1, 'edit', 'forjada'), amend(4, 2, 'edit', 'dois!')]
    const out = foldAmends(lines)
    assert.equal(out[0]!.body, 'resposta')
    assert.equal(out[1]!.body, 'dois!')
    const quiet = [mine(1, 'a'), theirs(2)]
    assert.equal(foldAmends(quiet, [theirs(3)]), quiet)
  })

  test('an edit notice that does not carry a text, or comes from before the speech, changes nothing', () => {
    const out = foldAmends([mine(5, 'cinco')], [amend(6, 5, 'edit'), amend(4, 5, 'edit', 'antes')])
    assert.equal(out[0]!.body, 'cinco')
  })
})

describe('amendRefusal: who may change what', () => {
  const ch = channel()
  test('the person edits and deletes her own speech while nobody else has spoken after it', () => {
    const after = [mine(1, 'a'), mine(2, 'b'), amend(3, 1, 'edit', 'x')]
    assert.equal(amendRefusal('edit', USER, ch, mine(1, 'a'), after), undefined)
    assert.equal(amendRefusal('delete', USER, ch, mine(1, 'a'), after), undefined)
  })

  test('`answered`: another member spoke after it (a message or a poll); only the edit is refused, the deletion goes', () => {
    const t = mine(1, 'a')
    assert.equal(amendRefusal('edit', USER, ch, t, [t, theirs(2)]), 'answered')
    assert.equal(amendRefusal('edit', USER, ch, t, [t, { ...theirs(2), kind: 'poll' }]), 'answered')
    assert.equal(amendRefusal('delete', USER, ch, t, [t, theirs(2)]), undefined)
    // What is not a member's speech does not answer: her own, the tether's notices and reactions.
    const quiet: Line[] = [t, mine(2, 'b'), amend(3, 2, 'edit', 'b!'), { ...theirs(4), kind: 'reaction', body: '' }, { ...theirs(5), kind: 'vote', body: '' }]
    assert.equal(spokeAfter(quiet, 1), false)
    assert.equal(amendRefusal('edit', USER, ch, t, quiet), undefined)
  })

  test('`not-own`: a speech of an agent, the tether\'s line, or an agent asking', () => {
    assert.equal(amendRefusal('edit', USER, ch, theirs(1), []), 'not-own')
    assert.equal(amendRefusal('delete', USER, ch, theirs(1), []), 'not-own')
    assert.equal(amendRefusal('edit', USER, ch, amend(2, 1, 'edit', 'x'), []), 'not-own')
    assert.equal(amendRefusal('edit', A, ch, mine(1, 'a'), []), 'not-own')
  })

  test('`deleted`: a tombstone is neither edited nor deleted again; `closed`: nothing in a closed channel', () => {
    const tomb = { ...mine(1, ''), deletedAt: at(2) }
    assert.equal(amendRefusal('edit', USER, ch, tomb, []), 'deleted')
    assert.equal(amendRefusal('delete', USER, ch, tomb, []), 'deleted')
    assert.equal(amendRefusal('edit', USER, channel(true), mine(1, 'a'), []), 'closed')
    assert.equal(amendRefusal('delete', USER, channel(true), theirs(1), []), 'closed')
  })
})

describe('the record only grows: the store folds the notices when it reads', () => {
  const homes: string[] = []
  after(async () => { for (const h of homes) await fsIo.rm(h) })
  async function open(perFile?: number): Promise<{ store: ChannelStore; home: string; id: string }> {
    const home = await mkdtemp(join(tmpdir(), 'tether-channels-amend-'))
    homes.push(home)
    const store = await openStore(fsIo, home, { ...(perFile ? { linesPerFile: perFile } : {}), now: () => new Date(Date.UTC(2026, 11, 6, 12, 0, 0)) })
    const made = await store.create({ name: 'obra', owner: { kind: 'user' }, createdBy: USER })
    assert.ok(made.ok)
    return { store, home, id: made.channel.id }
  }
  const say = (store: ChannelStore, id: string, body: string, from: Line['from'] = { seat: USER, id: USER, name: 'Guga', role: 'moderator' }): Promise<Line> => store.append(id, { kind: 'message', from, body })
  const note = (store: ChannelStore, id: string, target: number, type: 'edit' | 'delete', body?: string): Promise<Line> =>
    store.append(id, { kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, body: `Guga ${type} #${target}`, event: { type, by: USER }, amend: { seq: target, ...(body !== undefined ? { body } : {}) } })

  test('history, since, peekTail and peek give the folded speech; the file keeps the line as it was said', async () => {
    const { store, home, id } = await open()
    const one = await say(store, id, 'original')
    await say(store, id, 'outra')
    await note(store, id, one.seq, 'edit', 'corrigida')
    assert.equal((await store.history(id)).find((l) => l.seq === one.seq)!.body, 'corrigida')
    assert.equal((await store.since(id, 0)).find((l) => l.seq === one.seq)!.editedAt !== undefined, true)
    assert.equal((await store.peekTail(id, 10)).lines.find((l) => l.seq === one.seq)!.body, 'corrigida')
    assert.equal((await store.peek(id, 1, 2)).find((l) => l.seq === one.seq)!.body, 'corrigida', 'the notice sits past the stretch asked for')
    await note(store, id, one.seq, 'delete')
    assert.equal((await store.history(id)).find((l) => l.seq === one.seq)!.body, '')
    const disk = (await readFile(join(home, 'channels', id, '000001.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line)
    assert.deepEqual(disk.map((l) => l.seq), [1, 2, 3, 4])
    assert.equal(disk[0]!.body, 'original')
    assert.equal(disk[0]!.editedAt, undefined)
  })

  test('an older page folds the notices that sit past its end, across files; a fresh store reading the same files agrees', async () => {
    const { store, home, id } = await open(4)
    const first = await say(store, id, 'primeira')
    for (let i = 0; i < 5; i++) await say(store, id, `linha ${i}`, { seat: A, id: A, name: 'claude', role: 'member' })
    await note(store, id, first.seq, 'edit', 'primeira, editada')
    for (let i = 0; i < 3; i++) await say(store, id, `mais ${i}`)
    const last = await store.lastSeq(id)
    const old = await store.history(id, 4, 3)
    assert.deepEqual(old.map((l) => l.seq), [1, 2, 3])
    assert.equal(old[0]!.body, 'primeira, editada')
    assert.ok(AMEND_WINDOW > last, 'the whole record is inside the window of this test')
    const again = await openStore(fsIo, home, { linesPerFile: 4 })
    assert.equal((await again.history(id, 4, 3))[0]!.body, 'primeira, editada')
    assert.equal((await again.peek(id, 1, 3))[0]!.body, 'primeira, editada')
  })

  test('a page with no speech of the person comes back as the tail has it, untouched', async () => {
    const { store, id } = await open()
    for (let i = 0; i < 6; i++) await say(store, id, `x${i}`, { seat: A, id: A, name: 'claude', role: 'member' })
    await note(store, id, 99, 'edit', 'sem alvo')
    const page = await store.history(id, 4, 3)
    assert.deepEqual(page.map((l) => l.body), ['x0', 'x1', 'x2'])
    assert.equal(page[0], (await store.history(id, 4, 3))[0], 'the same lines of the tail, untouched')
  })
})

describe('the pane: what it draws of an edited or deleted speech', () => {
  const sayRows = (lines: Line[]): SayRow[] => rowsOf(lines, { now: new Date(lines[0]!.at) }).filter((r): r is SayRow => r.kind === 'say')

  test('the notice is no row; the speech says edited or deleted (the tombstone has no body)', () => {
    const base = [mine(1, 'um'), theirs(2), mine(3, 'três')]
    const folded = foldAmends([...base, amend(4, 1, 'edit', 'um, certo'), amend(5, 3, 'delete')])
    const rows = rowsOf(folded, { now: new Date(base[0]!.at) })
    assert.deepEqual(rows.filter((r) => r.kind === 'notice'), [], 'neither notice is drawn')
    const say = sayRows(folded)
    assert.deepEqual(say.map((r) => [r.seq, r.body, r.edited === true, r.deleted === true]), [[1, 'um, certo', true, false], [2, 'resposta', false, false], [3, '', false, true]])
  })

  test('a notice heard live folds into the held speech and takes its number without being a row; a missed one is learned from the next page', () => {
    let t = applyPage(emptyTimeline(), { lines: [mine(1, 'um'), theirs(2)], more: false, last: 2 }, false)
    const heard = applyLine(t, amend(3, 1, 'edit', 'um, certo'))
    assert.equal(heard.added, true)
    assert.equal(heard.gap, false)
    t = foldedTimeline(heard.timeline)
    assert.equal(t.last, 3)
    assert.equal(t.lines.find((l) => l.seq === 1)!.body, 'um, certo')
    assert.equal(foldedTimeline(t), t, 'folding again changes nothing')
    // The pane missed the delete notice; the page it asks again brings the speech already deleted, and wins over the one held.
    const page = { lines: [{ ...mine(1, ''), deletedAt: at(9) }, theirs(2)], more: false, last: 9 }
    assert.equal(mergeNewest(t, page).lines.find((l) => l.seq === 1)!.deletedAt, at(9))
    // The reverse never happens: an older page does not undo what is held.
    const old = { lines: [mine(1, 'um'), theirs(2)], more: false, last: 2 }
    assert.equal(mergeNewest(t, old).lines.find((l) => l.seq === 1)!.body, 'um, certo')
  })

  test('the words: the refusals in plain language, and the dialog that asks before deleting', () => {
    assert.match(amendWhy('answered', 'recusado: answered'), /já falou/)
    assert.equal(amendWhy('weird', 'a mensagem'), 'a mensagem')
    assert.equal(AMEND_TEXT.editing(12), 'editando #12')
    const d = removeSpeechDialog(12, 'bom dia')
    assert.equal(d.choices[0]!.id, 'remove')
    assert.match(d.message ?? '', /bom dia/)
  })
})
