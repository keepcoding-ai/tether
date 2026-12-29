// Pinning speeches (extensions/channels): the pure rules (what the person may pin and why she may not, the fold of the notices into the
// pinned set) and the store that keeps the set in the index (the record is never rewritten).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { foldPins, pinOf, pinRefusal, pinViewOf, PINS_MAX, USER, type Channel, type Line } from '../../extensions/channels/rules.ts'

const A = 'a1b2c3d4'
const at = (n: number): string => new Date(Date.UTC(2026, 11, 6, 12, 0, n)).toISOString()
const mine = (seq: number, body = 'minha', extra: Partial<Line> = {}): Line => ({ seq, at: at(seq), kind: 'message', from: { seat: USER, id: USER, name: 'Guga', role: 'moderator' }, body, ...extra })
const theirs = (seq: number, body = 'resposta'): Line => ({ seq, at: at(seq), kind: 'message', from: { seat: A, id: A, name: 'claude', role: 'member' }, body })
const note = (seq: number, type: 'pin' | 'unpin', target: number): Line => ({
  seq, at: at(seq), kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, body: `Guga fixou a fala #${target}`, event: { type, by: USER }, pin: { seq: target },
})
const channel = (pins: number[] = [], closed = false): Channel => ({
  id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'user' }, createdAt: at(0), createdBy: USER, members: {}, seenByUser: 0,
  ...(pins.length ? { pins } : {}), ...(closed ? { closed: { at: at(0), by: USER } } : {}),
})

describe('foldPins: the notices over the pinned set', () => {
  test('pin adds in the order it came, unpin takes away, a repeat changes nothing and the same list comes back', () => {
    const lines = [note(5, 'pin', 2), note(6, 'pin', 1), note(7, 'pin', 2), note(8, 'unpin', 2), note(9, 'unpin', 7)]
    assert.deepEqual(foldPins([], lines), [1])
    const set: number[] = [3]
    assert.equal(foldPins(set, [theirs(4), mine(5)]), set, 'no notice: the same array')
    assert.deepEqual(foldPins([3], [note(5, 'pin', 4)]), [3, 4])
  })

  test('pinOf reads only the pin and unpin notices', () => {
    assert.deepEqual(pinOf(note(5, 'pin', 2)), { seq: 2, type: 'pin' })
    assert.equal(pinOf(mine(1)), undefined)
    assert.equal(pinOf({ ...note(5, 'pin', 2), event: { type: 'edit' } }), undefined)
  })
})

describe('pinRefusal: who may pin what', () => {
  test('any speech, hers or an agent\'s', () => {
    assert.equal(pinRefusal('pin', USER, channel(), mine(1)), undefined)
    assert.equal(pinRefusal('pin', USER, channel(), theirs(2)), undefined)
  })

  const seat = (name: string, extra = {}) => ({ since: at(0), by: 'self', name, ...extra })
  const his = { ...channel([1]), owner: { kind: 'agent', id: A, name: 'claude' }, members: { [A]: seat('claude'), b2: seat('soul'), d9: seat('mesa') } } as unknown as Channel

  test('in a channel of another: any speech, pinned and unpinned, by the person (removed from it too) and by its owner', () => {
    for (const ch of [his, { ...his, removed: [USER] }]) for (const who of [USER, A]) {
      assert.equal(pinRefusal('pin', who, ch, mine(3)), undefined, who)
      assert.equal(pinRefusal('pin', who, ch, theirs(2)), undefined, who)
      assert.equal(pinRefusal('unpin', who, ch, mine(1)), undefined, who)
    }
  })

  test('the owner of the desk, in the channel of the desk only; one that commands and does not hear now waits', () => {
    const desk = { ...his, id: 'desk_d1', desk: 'd1' }
    for (const op of ['pin', 'unpin'] as const) {
      const line = op === 'pin' ? theirs(2) : mine(1)
      assert.equal(pinRefusal(op, 'd9', desk, line, 'd9'), undefined, op)
      assert.equal(pinRefusal(op, 'd9', desk, line), 'not-owner', op)
      assert.equal(pinRefusal(op, 'd9', his, line, 'd9'), 'not-owner', op)
      const out = { ...desk, members: { ...desk.members, d9: seat('mesa', { deafened: { since: at(1), by: USER } }) } } as Channel
      assert.equal(pinRefusal(op, 'd9', out, line, 'd9'), 'deafened', op)
    }
  })

  test('any other member pins only its own and unpins nothing; a stranger, nothing', () => {
    const its = { ...theirs(5), from: { ...theirs(5).from, seat: 'b2' } }
    assert.equal(pinRefusal('pin', 'b2', his, its), undefined)
    assert.equal(pinRefusal('pin', 'b2', his, theirs(2)), 'not-owner')
    assert.equal(pinRefusal('pin', 'b2', his, mine(3)), 'not-owner')
    assert.equal(pinRefusal('unpin', 'b2', { ...his, pins: [5] }, its), 'not-owner')
    assert.equal(pinRefusal('pin', 'z9', his, its), 'not-owner')
  })

  test('not-a-message, deleted, already-pinned, not-pinned, too-many-pins, closed, not-owner', () => {
    assert.equal(pinRefusal('pin', USER, channel(), note(3, 'pin', 1)), 'not-a-message')
    assert.equal(pinRefusal('pin', USER, channel(), { ...theirs(2), kind: 'poll' }), 'not-a-message')
    assert.equal(pinRefusal('pin', USER, channel(), mine(1, '', { deletedAt: at(2) })), 'deleted')
    assert.equal(pinRefusal('pin', USER, channel([1]), mine(1)), 'already-pinned')
    assert.equal(pinRefusal('unpin', USER, channel(), mine(1)), 'not-pinned')
    assert.equal(pinRefusal('unpin', USER, channel([1]), mine(1)), undefined)
    const full = Array.from({ length: PINS_MAX }, (_, i) => i + 1)
    assert.equal(pinRefusal('pin', USER, channel(full), theirs(50)), 'too-many-pins')
    assert.equal(pinRefusal('unpin', USER, channel(full), theirs(1)), undefined, 'a full strip still unpins')
    assert.equal(pinRefusal('pin', USER, channel([], true), mine(1)), 'closed')
    assert.equal(pinRefusal('unpin', USER, channel([1], true), mine(1)), 'closed')
    assert.equal(pinRefusal('pin', { kind: 'agent', id: A } as never, channel(), mine(1)), 'not-owner')
  })
})

describe('pinViewOf: the strip row', () => {
  test('author and the first non-empty line, cut short; a speech of files only says the file', () => {
    assert.deepEqual(pinViewOf(theirs(3, '\n  primeira  \nsegunda')), { seq: 3, author: 'claude', authorId: 'a1b2c3d4', text: 'primeira', at: at(3) })
    assert.equal(pinViewOf(theirs(3, 'x'.repeat(300))).text.length, 120)
    assert.equal(pinViewOf(mine(4, '', { files: [{ name: 'a.png', path: '/x/a.png', size: 3, type: 'image/png' }] as never })).text, 'a.png')
  })
})

describe('the store keeps the set in the index', () => {
  const homes: string[] = []
  after(() => { homes.length = 0 })
  test('setPinned writes once, says unchanged on a repeat, survives a reopen and drops the field when empty', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ch-pins-'))
    homes.push(home)
    const store = await openStore(fsIo, home)
    const made = await store.create({ name: 'obra', title: 'Obra', owner: { kind: 'user' }, createdBy: USER })
    assert.ok(made.ok)
    const id = made.channel.id
    const first = await store.setPinned(id, 4, true)
    assert.ok(first.ok && first.changed)
    assert.ok((await store.setPinned(id, 4, true) as { changed: boolean }).changed === false)
    await store.setPinned(id, 2, true)
    assert.deepEqual((await openStore(fsIo, home)).get(id)!.pins, [4, 2])
    await store.setPinned(id, 4, false)
    await store.setPinned(id, 2, false)
    assert.equal((await openStore(fsIo, home)).get(id)!.pins, undefined)
    assert.ok((await store.setPinned(id, 9, false) as { changed: boolean }).changed === false)
  })
})
