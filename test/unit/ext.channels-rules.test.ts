// The channels' pure rules (extensions/channels/rules.ts): the roles derived from the channel's data (owner, member,
// muted, the person), what each may do in an open and in a closed channel, the desk channel, and the room names.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  agentOwnerOf, bornRoomOf, closeRefusal, deliveryRoleOf, deskChannelId, deskRoomName, endsOwnership, giveRefusal, isDeskChannel, isMember, isMuted, isOwner, isPlainDeskRoomName, isRemoved, isRoomName, joinRefusal, moderateRefusal, renameRefusal, mayClosePoll, pollOpenRefusal, reactRefusal,
  joinsByDesk, mayModerate, mayRead, maySay, ownerOf, reopenRefusal, roleIn, sayRefusal, slugOf, speakerRoleOf, USER, type Channel, type Member, type OpenPoll,
} from '../../extensions/channels/rules.ts'

const AT = '2026-11-22T12:00:00.000Z'
const member = (name: string, extra: Partial<Member> = {}): Member => ({ since: AT, by: 'self', name, ...extra })

/** a1 owns; b2 is a member; c3 is muted; d4 is outside. */
function channel(over: Partial<Channel> = {}): Channel {
  return {
    id: 'c_1', name: 'obra', title: 'obra', owner: { kind: 'agent', id: 'a1', name: 'claude · conferente' }, createdAt: AT, createdBy: 'a1',
    members: { a1: member('claude · conferente'), b2: member('soul · bancada'), c3: member('codex · conferência', { muted: { since: AT, by: USER } }) },
    seenByUser: 0, ...over,
  }
}

const live = channel()
const ended = (why: 'forgotten' | 'left' | 'removed') => ({ at: AT, name: 'claude · conferente', why })
const withoutA1 = { b2: member('soul · bancada'), c3: member('codex · conferência', { muted: { since: AT, by: USER } }) }
const forgotten = channel({ ownerEnded: ended('forgotten') })
const left = channel({ ownerEnded: ended('left'), members: withoutA1 })
/** The owner that left joined itself again: a member, never the owner again. */
const rejoined = channel({ ownerEnded: ended('left'), members: { ...withoutA1, a1: member('claude · conferente') } })
const removedOwner = channel({ ownerEnded: ended('removed'), members: withoutA1, removed: ['a1'] })
/** An invalid state (the owner gone with no mark): the person commands, all the same. */
const unmarked = channel({ members: withoutA1 })
const byUser = channel({ owner: { kind: 'user' }, createdBy: USER, members: { b2: member('soul · bancada', { by: USER }) } })
const closed = channel({ closed: { at: AT, by: 'a1' } })
const withHer = channel({ members: { ...live.members, [USER]: member('Guga') } })
const desk = channel({ id: deskChannelId('d1'), desk: 'd1', removed: ['e5'] })

describe('channels: roles', () => {
  const cases: Array<[string, Channel, string, ReturnType<typeof roleIn>, boolean, boolean]> = [
    // [case, channel, who, role, mayModerate, maySay]
    ['live agent owner: owner', live, 'a1', 'owner', true, true],
    ['live agent owner: member', live, 'b2', 'member', false, true],
    ['live agent owner: muted member hears and does not speak', live, 'c3', 'member', false, false],
    ['live agent owner: outsider', live, 'd4', undefined, false, false],
    ['live agent owner: the person is no owner, commands and speaks', live, USER, undefined, true, true],
    ['live agent owner: the person in the room is a member, and commands', withHer, USER, 'member', true, true],
    ['forgotten owner: the old owner (still listed) commands nothing', forgotten, 'a1', 'member', false, true],
    ['forgotten owner: the person owns', forgotten, USER, 'owner', true, true],
    ['owner left: not a member, not an owner', left, 'a1', undefined, false, false],
    ['owner left: the person owns', left, USER, 'owner', true, true],
    ['owner left and joined itself again: only a member', rejoined, 'a1', 'member', false, true],
    ['owner removed: not a member, not an owner', removedOwner, 'a1', undefined, false, false],
    ['owner gone with no mark: not an owner', unmarked, 'a1', undefined, false, false],
    ['user owner: member', byUser, 'b2', 'member', false, true],
    ['user owner: the person owns', byUser, USER, 'owner', true, true],
    ['closed: owner still moderates, nobody speaks', closed, 'a1', 'owner', true, false],
    ['closed: the person in a channel of another commands, and does not speak', closed, USER, undefined, true, false],
    ['closed: member', closed, 'b2', 'member', false, false],
    ['desk channel: owner', desk, 'a1', 'owner', true, true],
    ['desk channel: the person owns it too', desk, USER, 'owner', true, true],
  ]
  for (const [name, ch, who, role, moderates, says] of cases) {
    test(name, () => {
      assert.equal(roleIn(who, ch), role)
      assert.equal(mayModerate(who, ch), moderates)
      assert.equal(maySay(who, ch), says)
      assert.equal(mayRead(who, ch), true)
    })
  }

  test('ownerOf: the live agent; the person when the owner was forgotten, left, was removed, or never was an agent', () => {
    assert.deepEqual(ownerOf(live), { kind: 'agent', id: 'a1', name: 'claude · conferente' })
    assert.deepEqual(ownerOf(forgotten), { kind: 'user' })
    assert.deepEqual(ownerOf(left), { kind: 'user' })
    assert.deepEqual(ownerOf(rejoined), { kind: 'user' })
    assert.deepEqual(ownerOf(removedOwner), { kind: 'user' })
    assert.deepEqual(ownerOf(unmarked), { kind: 'user' })
    assert.deepEqual(ownerOf(byUser), { kind: 'user' })
    assert.deepEqual(ownerOf(closed), { kind: 'agent', id: 'a1', name: 'claude · conferente' })
    assert.equal(agentOwnerOf(live), 'a1')
    assert.equal(agentOwnerOf(forgotten), undefined)
  })

  test('endsOwnership: only the agent owner gives the channel up by leaving, being removed or forgotten', () => {
    assert.equal(endsOwnership(live, 'a1'), true)
    assert.equal(endsOwnership(live, 'b2'), false)
    assert.equal(endsOwnership(rejoined, 'a1'), false, 'given up already')
    assert.equal(endsOwnership(byUser, 'b2'), false)
  })

  test('the person owns what no agent owns and the desk channels; what she says is the person\'s in every channel, by her seat', () => {
    for (const ch of [forgotten, left, byUser, desk]) assert.equal(isOwner(USER, ch), true)
    for (const ch of [live, withHer, closed]) assert.equal(isOwner(USER, ch), false)
    assert.equal(isOwner('a1', desk), true, 'beside the owner of the desk')
    for (const ch of [live, withHer, forgotten, left, byUser, closed, desk]) {
      assert.equal(isMember(ch, USER), false, 'what binds a member never binds her')
      assert.equal(speakerRoleOf(USER, ch), 'moderator')
      assert.notEqual(speakerRoleOf('a1', ch), 'moderator')
    }
    assert.equal(speakerRoleOf('a1', live), 'owner')
    assert.equal(speakerRoleOf('b2', live), 'member')
    assert.equal(isMember(live, 'toString'), false, 'an inherited key is no member')
    assert.equal(isMuted(live, 'c3'), true)
    assert.equal(isMuted(live, 'b2'), false)
    assert.equal(isMuted(live, 'd4'), false)
  })

  test('sayRefusal names why', () => {
    assert.equal(sayRefusal('b2', live), undefined)
    assert.equal(sayRefusal('c3', live), 'muted')
    assert.equal(sayRefusal('d4', live), 'not-member')
    assert.equal(sayRefusal('b2', closed), 'closed')
    assert.equal(sayRefusal(USER, closed), 'closed')
  })

  test('the person muted or removed: what she may not do, and the take that is never refused', () => {
    const muted = channel({ members: { ...live.members, [USER]: member('Guga', { muted: { since: AT, by: 'a1' } }) } })
    const removed = channel({ removed: [USER] })
    assert.deepEqual([withHer, muted, removed].map((ch) => sayRefusal(USER, ch)), [undefined, 'muted', 'removed'])
    assert.equal(sayRefusal(USER, { ...withHer, quiet: { since: AT, by: 'a1' } }), undefined, 'a quiet channel does not silence her')
    assert.deepEqual([muted, removed].map((ch) => pollOpenRefusal(USER, ch, 0)), ['muted', 'removed'])
    assert.deepEqual([muted, removed].map((ch) => reactRefusal(USER, ch, { emoji: '👍', name: 'agree' })), [undefined, 'removed'])
    assert.equal(reactRefusal(USER, muted, { emoji: '🎉' }), 'muted')
    for (const ch of [muted, removed, { ...removed, closed: { at: AT, by: 'a1' } }, { ...muted, quiet: { since: AT, by: 'a1' } }]) assert.equal(giveRefusal(USER, ch, USER), undefined)
    assert.equal(joinRefusal(USER, removed), undefined, 'she comes back by herself')
    assert.equal(joinRefusal(USER, { ...removed, closed: { at: AT, by: 'a1' } }), 'closed')
    assert.equal(joinRefusal('a1', removed, USER), undefined)
  })

  test('muted or removed in a channel of hers: it is still hers, she commands it, does not speak, and comes back by herself', () => {
    for (const own of [byUser, desk]) {
      const muted = { ...own, members: { ...own.members, [USER]: member('Guga', { muted: { since: AT, by: 'a1' } }) } }
      const removed = { ...own, removed: [USER] }
      assert.deepEqual([muted, removed].map((ch) => sayRefusal(USER, ch)), ['muted', 'removed'])
      for (const ch of [muted, removed]) {
        assert.equal(roleIn(USER, ch), 'owner')
        assert.equal(moderateRefusal(USER, ch), undefined)
        assert.equal(joinRefusal(USER, ch, USER), undefined)
      }
    }
  })

  test('a poll closes early by its author or by who commands the channel, and by no other member', () => {
    const poll = { seq: 3, author: { id: 'b2', name: 'soul' } } as OpenPoll
    for (const who of ['b2', 'a1', USER]) assert.equal(mayClosePoll(who, live, poll), true, who)
    for (const who of ['c3', 'd4']) assert.equal(mayClosePoll(who, live, poll), false, who)
    assert.equal(mayClosePoll('d9', desk, poll, 'd9'), true, 'the owner of the desk')
    assert.equal(mayClosePoll('c3', desk, poll, 'd9'), false)
    assert.equal(mayClosePoll('d9', live, poll, 'd9'), false, 'a common channel has no desk')
    assert.equal(mayClosePoll('a1', forgotten, poll), false, 'it gave the channel up')
  })

  test('the live owner of the desk commands the channel of that desk, whoever owns it, and no common channel', () => {
    assert.equal(moderateRefusal('d9', desk, 'd9'), undefined, 'not a member of it')
    assert.equal(mayModerate('d9', desk, 'd9'), true)
    assert.equal(joinRefusal('d9', desk, 'e5', 'd9'), undefined)
    assert.equal(renameRefusal('d9', desk, 'd9'), undefined)
    assert.equal(roleIn('d9', desk), undefined, 'commanding gives no role')
    assert.equal(moderateRefusal('d9', desk), 'not-owner', 'the desk is not known to be its')
    assert.equal(moderateRefusal('b2', desk, 'd9'), 'not-owner')
    assert.equal(moderateRefusal('a1', desk, 'd9'), undefined, 'the owner of the channel goes on commanding')
    assert.equal(moderateRefusal('d9', live, 'd9'), 'not-owner', 'a common channel has no desk')
    assert.equal(renameRefusal('d9', live, 'd9'), 'not-owner')
    const out = channel({ ...desk, members: { ...desk.members, d9: member('mesa', { deafened: { since: AT, by: USER } }) } })
    assert.equal(moderateRefusal('d9', out, 'd9'), 'deafened', 'as the owner of the channel')
  })

  test('the envelope: an owner speaks as a member', () => {
    assert.equal(deliveryRoleOf('owner'), 'member')
    assert.equal(deliveryRoleOf('member'), 'member')
    assert.equal(deliveryRoleOf('moderator'), 'moderator')
    assert.equal(deliveryRoleOf('system'), 'system')
  })
})

describe('channels: joining, closing and reopening', () => {
  test('an agent joins itself to any open channel; joining another takes who commands it', () => {
    assert.equal(joinRefusal('d4', live), undefined)
    assert.equal(joinRefusal('d4', live, 'd4'), undefined)
    assert.equal(joinRefusal('b2', live, 'd4'), 'not-owner')
    assert.equal(joinRefusal('a1', live, 'd4'), undefined)
    assert.equal(joinRefusal(USER, live, 'd4'), undefined)
    assert.equal(joinRefusal(USER, byUser, 'd4'), undefined)
    assert.equal(joinRefusal('a1', forgotten, 'd4'), 'not-owner')
    assert.equal(joinRefusal(USER, forgotten, 'd4'), undefined)
    assert.equal(joinRefusal('d4', closed), 'closed')
    assert.equal(joinRefusal(USER, closed, 'd4'), 'closed')
  })

  test('a removed agent does not join itself again; who commands the channel joins it', () => {
    const removedCommon = channel({ removed: ['d4'] })
    for (const ch of [removedCommon, desk]) {
      const id = ch === desk ? 'e5' : 'd4'
      assert.equal(isRemoved(ch, id), true)
      assert.equal(joinRefusal(id, ch), 'removed')
      assert.equal(joinRefusal(id, ch, id), 'removed')
      assert.equal(joinRefusal('a1', ch, id), undefined)
      assert.equal(joinRefusal(USER, ch, id), undefined)
      assert.equal(joinRefusal('b2', ch, id), 'not-owner')
    }
    assert.equal(isRemoved(live, 'd4'), false)
    assert.equal(joinRefusal('a1', removedOwner), 'removed', 'the owner removed is removed like anyone')
  })

  test('close: the owner and the person, once; a desk channel never by hand', () => {
    assert.equal(closeRefusal('a1', live), undefined)
    assert.equal(closeRefusal(USER, live), undefined)
    assert.equal(closeRefusal(USER, byUser), undefined)
    assert.equal(closeRefusal('b2', live), 'not-owner')
    assert.equal(closeRefusal('a1', forgotten), 'not-owner')
    assert.equal(closeRefusal(USER, closed), 'closed')
    assert.equal(closeRefusal(USER, desk), 'desk')
    assert.equal(closeRefusal('a1', desk), 'desk')
  })

  test('reopen: a closed common channel by its owner or the person; a desk channel only follows its desk', () => {
    assert.equal(reopenRefusal('a1', closed), undefined)
    assert.equal(reopenRefusal(USER, closed), undefined)
    assert.equal(reopenRefusal('b2', closed), 'not-owner')
    assert.equal(reopenRefusal(USER, live), 'not-closed')
    const closedForgotten = channel({ closed: { at: AT, by: USER }, ownerEnded: ended('forgotten') })
    assert.equal(reopenRefusal('a1', closedForgotten), 'not-owner')
    assert.equal(reopenRefusal(USER, closedForgotten), undefined)
    const closedDesk = channel({ id: deskChannelId('d1'), desk: 'd1', closed: { at: AT, by: USER } })
    assert.equal(reopenRefusal(USER, closedDesk), 'desk')
    assert.equal(reopenRefusal('a1', closedDesk), 'desk')
    assert.equal(reopenRefusal(USER, desk), 'desk', 'open or closed, a desk channel follows its desk')
  })

  test('give: the owner on an open channel, and the person any channel to herself alone, a closed one too; not a member, not a closed one, never a desk channel', () => {
    assert.equal(giveRefusal('a1', live, 'b2'), undefined)
    assert.equal(giveRefusal(USER, live, 'b2'), 'not-owner', 'she takes it first')
    assert.equal(giveRefusal(USER, byUser, 'b2'), undefined)
    assert.equal(giveRefusal(USER, live, USER), undefined)
    assert.equal(giveRefusal('b2', live, 'b2'), 'not-owner')
    assert.equal(giveRefusal('d4', live, 'd4'), 'not-owner')
    assert.equal(giveRefusal(USER, closed, 'b2'), 'closed')
    assert.equal(giveRefusal(USER, closed, USER), undefined)
    assert.equal(giveRefusal('a1', closed, USER), 'closed')
    assert.equal(giveRefusal(USER, desk, USER), 'desk')
    assert.equal(giveRefusal(USER, desk, 'b2'), 'desk')
    assert.equal(giveRefusal('a1', desk, 'b2'), 'desk')
  })

  test('the desk channel: marked by `desk`, id desk_<deskId>; the desk brings in its panes, except the removed', () => {
    assert.equal(deskChannelId('d1'), 'desk_d1')
    assert.equal(isDeskChannel(desk), true)
    assert.equal(isDeskChannel(channel({ name: 'mesa-obra' })), false, 'the name says nothing')
    assert.equal(joinsByDesk(desk, 'd4'), true)
    assert.equal(joinsByDesk(desk, 'e5'), false)
    assert.equal(joinsByDesk(desk, 'b2'), false)
    assert.equal(joinsByDesk(live, 'd4'), false)
  })
})

describe('channels: room names', () => {
  test('isRoomName: lowercase letters, digits and hyphens, 1 to 40, no hyphen at the ends', () => {
    for (const ok of ['obra', 'a', 'mesa-cena', 'canal-2', '2-3', 'v16', 'a'.repeat(40)]) assert.equal(isRoomName(ok), true, ok)
    for (const bad of ['', 'Obra', 'obra cena', 'ação', '-obra', 'obra-', 'obra_cena', '#obra', 'a'.repeat(41), 'obra\n', '42', '16', '0']) assert.equal(isRoomName(bad), false, JSON.stringify(bad))
  })

  test('slugOf: accents dropped, spaces and symbols one hyphen, lowercase, cut to 40', () => {
    const cases: Array<[string, string]> = [
      ['obra', 'obra'],
      ['Conferência de Ação', 'conferencia-de-acao'],
      ['  São   João  ', 'sao-joao'],
      ['claude · conferente', 'claude-conferente'],
      ['Mesa—Cena #2!', 'mesa-cena-2'],
      ['ÇÃÕ', 'cao'],
      ['', 'canal'],
      ['2026', 'canal-2026'],
      ['#16', 'canal-16'],
      ['9'.repeat(50), 'canal-' + '9'.repeat(34)],
      ['···', 'canal'],
      ['x'.repeat(39) + ' y', 'x'.repeat(39)],
    ]
    for (const [text, slug] of cases) {
      assert.equal(slugOf(text), slug, text)
      assert.equal(isRoomName(slugOf(text)), true, text)
    }
  })

  test('slugOf: a taken name gets the first free suffix, and still fits in 40', () => {
    assert.equal(slugOf('Obra', new Set(['obra'])), 'obra-2')
    assert.equal(slugOf('Obra', new Set(['obra', 'obra-2', 'obra-3'])), 'obra-4')
    assert.equal(slugOf('Obra', new Set(['obra-2'])), 'obra')
    const long = 'a'.repeat(40)
    assert.equal(slugOf(long, new Set([long])), 'a'.repeat(38) + '-2')
    const cut = 'a'.repeat(36) + '-bcd'
    assert.equal(slugOf(cut, new Set([cut])), 'a'.repeat(36) + '-b-2')
    const edge = 'a'.repeat(38) + '-b'
    assert.equal(slugOf(edge, new Set([edge])), 'a'.repeat(38) + '-2', 'no hyphen pair where the base is cut')
  })

  test('deskRoomName: the slug of the desk and -desk, so it rarely meets an agent or a subject of the same name', () => {
    assert.equal(deskRoomName('Atrium'), 'atrium-desk')
    assert.equal(deskRoomName('Praça da Sé'), 'praca-da-se-desk')
    assert.equal(deskRoomName('!!!'), 'canal-desk', 'nothing to slug: the slug of an empty name')
    assert.equal(deskRoomName('Atrium', new Set(['atrium'])), 'atrium-desk', 'a common channel called atrium is no collision any more')
  })

  test('deskRoomName: a name that already ends in the word desk is kept; a word that only ends in the letters is not', () => {
    assert.equal(deskRoomName('Tether Desk'), 'tether-desk')
    assert.equal(deskRoomName('tether-desk'), 'tether-desk')
    assert.equal(deskRoomName('Desk'), 'desk')
    assert.equal(deskRoomName('Mydesk'), 'mydesk-desk')
    assert.equal(deskRoomName('Desk 2'), 'desk-2-desk')
  })

  test('deskRoomName: a long name is cut to leave room for -desk, with no hyphen pair where it is cut, and always a room name', () => {
    const long = deskRoomName('a'.repeat(60))
    assert.equal(long, 'a'.repeat(35) + '-desk')
    assert.equal(long.length, 40)
    const cut = deskRoomName('a'.repeat(34) + ' bcdef')
    assert.equal(cut, 'a'.repeat(34) + '-desk')
    for (const name of [long, cut, deskRoomName('x'.repeat(41) + '-desk')]) assert.equal(isRoomName(name), true, name)
    assert.equal(deskRoomName('x'.repeat(41) + ' desk'), 'x'.repeat(35) + '-desk', 'the slug is cut to 40 first, and no longer ends in desk: the suffix goes in')
  })

  test('deskRoomName: what is left of the collisions falls to -2, -3, still within 40', () => {
    assert.equal(deskRoomName('Atrium', new Set(['atrium-desk'])), 'atrium-desk-2')
    assert.equal(deskRoomName('Atrium', new Set(['atrium-desk', 'atrium-desk-2'])), 'atrium-desk-3')
    assert.equal(deskRoomName('Tether Desk', new Set(['tether-desk'])), 'tether-desk-2')
    const full = 'a'.repeat(35) + '-desk'
    const second = deskRoomName('a'.repeat(60), new Set([full]))
    assert.equal(second, 'a'.repeat(35) + '-de-2')
    assert.equal(isRoomName(second), true)
  })

  test('isPlainDeskRoomName: the room slugOf gave a desk before -desk (the slug, or with -2, -3...), nothing else', () => {
    assert.equal(isPlainDeskRoomName('atrium', 'Atrium'), true)
    assert.equal(isPlainDeskRoomName('atrium-2', 'Atrium'), true)
    assert.equal(isPlainDeskRoomName('atrium-17', 'Atrium'), true)
    assert.equal(isPlainDeskRoomName('atrium-1', 'Atrium'), false, 'a -1 is never given')
    assert.equal(isPlainDeskRoomName('atrium-desk', 'Atrium'), false)
    assert.equal(isPlainDeskRoomName('atrium-2-desk', 'Atrium'), false)
    assert.equal(isPlainDeskRoomName('outra', 'Atrium'), false)
    assert.equal(isPlainDeskRoomName('sprint-2', 'Sprint 2'), true, 'a desk whose own name ends in a number')
    const long = 'a'.repeat(60)
    assert.equal(isPlainDeskRoomName('a'.repeat(38) + '-2', long), true, 'the slug cut to take its suffix')
  })

  test('bornRoomOf: the room the desk channel\'s first line says it was born with', () => {
    assert.equal(bornRoomOf('#atrium-2 nasceu com a mesa · owner: dono'), 'atrium-2')
    assert.equal(bornRoomOf('#atrium-2 foi reaberto: a mesa é de dono'), undefined)
    assert.equal(bornRoomOf('atrium nasceu com a mesa'), undefined)
  })
})

describe('channels in both hosts', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const importsOf = (rel: string): string[] => [...readFileSync(join(root, rel), 'utf8').matchAll(/(?:from|import)\s+'([^']+)'/g)].map(m => m[1]!)

  test('rules.ts imports nothing; the renderer entry reaches no daemon code', () => {
    assert.deepEqual(importsOf('extensions/channels/rules.ts'), [])
    for (const spec of importsOf('extensions/channels/renderer.ts')) assert.ok(!/src\/|daemon/.test(spec), spec)
  })

  test('the indexes list channels in both hosts', () => {
    assert.ok(readFileSync(join(root, 'extensions/index.daemon.ts'), 'utf8').includes(`'./channels/daemon.ts'`))
    assert.ok(readFileSync(join(root, 'extensions/index.renderer.ts'), 'utf8').includes(`'./channels/renderer.ts'`))
  })
})
