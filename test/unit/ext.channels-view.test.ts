// The channel pane's view model (extensions/channels/renderer/view-model.ts, slice U1a): pure functions, no DOM, no daemon.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentHue } from '../../app/shared/agent-color.ts'
import type { Line } from '../../extensions/channels/rules.ts'
import type { ChannelSummary, MemberInfo } from '../../extensions/channels/daemon/requests.ts'
import { channelIdOfPane, channelPaneId, manifest } from '../../extensions/channels/manifest.ts'
import {
  HELD_TEXT, heldSpeech, agentLinkOf, applyLine, barredText, applyPage, emptyTimeline, FOLD_MARKS, foldAria, foldOf, headerOf, idByName, isNearBottom, memberAria, memberRows, mergeNewest, muteBar, nameYou, olderCursor, rowsOf, dayLabel, NO_DESK_WAIT_HINT, WAIT_HINT,
  type MembersAnswer, type SayRow, rowShown, seenProbes, seenUpTo,
} from '../../extensions/channels/renderer/view-model.ts'

test('seen: a row is probed at three points of its middle line, inside the part in view; out of view, none', () => {
  const view = { left: 0, top: 100, width: 600, height: 400 }
  assert.deepEqual(seenProbes({ left: 0, top: 200, width: 600, height: 40 }, view), [{ x: 100, y: 220 }, { x: 300, y: 220 }, { x: 500, y: 220 }])
  assert.deepEqual(seenProbes({ left: 0, top: 80, width: 600, height: 40 }, view).map(p => p.y), [110, 110, 110], 'clipped at the top: the visible part')
  assert.deepEqual(seenProbes({ left: 0, top: 500, width: 600, height: 40 }, view), [], 'below the view')
  assert.deepEqual(seenProbes({ left: 0, top: 40, width: 600, height: 40 }, view), [], 'above the view')
})

test('seen: a row is shown when most probes find the conversation on top (the docked card covering 60% hides it)', () => {
  assert.equal(rowShown([true, true, true]), true)
  assert.equal(rowShown([true, true, false]), true, 'a corner under something')
  assert.equal(rowShown([true, false, false]), false, 'the docked card over the right of the row')
  assert.equal(rowShown([false, false, false]), false, 'a modal over everything')
  assert.equal(rowShown([]), false, 'no probe: not in view')
})

test('seen: at the end, up to the line before the first covered new row; nothing covered, up to the last', () => {
  assert.equal(seenUpTo(20, 10, [{ seq: 15, shown: true }, { seq: 20, shown: true }]), 20, 'nothing covered: as before')
  assert.equal(seenUpTo(20, 10, [{ seq: 17, shown: false }, { seq: 15, shown: true }, { seq: 20, shown: true }]), 16, 'the covered line and those below wait')
  assert.equal(seenUpTo(20, 10, [{ seq: 18, shown: false }, { seq: 12, shown: false }]), 11, 'the first covered one counts, in any order')
  assert.equal(seenUpTo(20, 10, [{ seq: 11, shown: false }]), 10, 'the newest unseen covered: nothing more is seen')
  assert.equal(seenUpTo(20, 10, [{ seq: 8, shown: false }]), 20, 'an old line under the card holds nothing back')
  assert.equal(seenUpTo(20, 10, []), 20, 'rows scrolled away above the view count as read')
})

const at = (h: number, m = 0): string => new Date(2026, 10, 23, h, m).toISOString()
const say = (seq: number, id: string, name: string, role: 'owner' | 'member' | 'moderator', body: string, extra: Partial<Line> = {}): Line =>
  ({ seq, at: at(14, seq), kind: 'message', from: { seat: id, id, name, role }, body, ...extra })
const notice = (seq: number, type: NonNullable<Line['event']>['type'], body: string): Line =>
  ({ seq, at: at(14, seq), kind: 'notice', from: { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, body, event: { type } })

const summary = (extra: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id: 'c1', name: 'obra', title: 'Obra', owner: { kind: 'agent', id: 'a1', name: 'Atrium' }, members: 3, seenByUser: 0, createdAt: at(13), ...extra,
})
const member = (id: string, name: string, extra: Partial<MemberInfo> = {}): MemberInfo =>
  ({ id, name, muted: false, since: at(13), by: 'user', alive: true, path: 'inside', ...extra })
const answer = (extra: Partial<MembersAnswer> = {}): MembersAnswer => ({
  channel: summary(),
  members: [member('b2', 'claude · conferente'), member('a1', 'Atrium'), member('c3', 'codex · conferência', { muted: true, path: 'wait' })],
  removed: [],
  ...extra,
})

test('the pane type: id channel:<id>, params carry the channel id', () => {
  assert.equal(channelPaneId('c1'), 'channel:c1')
  assert.equal(channelIdOfPane('channel:c1'), 'c1')
  const t = manifest.contributes!.paneTypes![0]!
  assert.equal(t.idPrefix, 'channel:')
  const o = t.optionsOf({ id: 'channel:c9', title: '#obra', params: {} })
  assert.equal(o.title, '#obra')
  assert.deepEqual(o.params, { channelId: 'c9' })
})

test('rows: a say and a system notice are drawn apart; a day separator opens the list', () => {
  const now = new Date(2026, 10, 23, 18)
  const rows = rowsOf([
    notice(1, 'create', 'Atrium criou o canal'),
    say(2, 'a1', 'Atrium', 'owner', 'oi', { to: ['claude · conferente'] }),
    notice(3, 'mute', 'Atrium calou codex'),
    say(4, 'user', 'usuário', 'moderator', 'ok', { to: ['Atrium'] }),
  ], { idByName: new Map([['Atrium', 'a1'], ['claude · conferente', 'b2']]), now })
  assert.deepEqual(rows.map(r => r.kind), ['day', 'notice', 'say', 'notice', 'say'])
  assert.equal((rows[0] as { label: string }).label, 'hoje')
  const n = rows[1] as { glyph: string; text: string; time: string }
  assert.equal(n.glyph, 'create')
  assert.equal(n.text, 'Atrium criou o canal')
  assert.match(n.time, /^\d\d:\d\d$/)
  assert.equal((rows[3] as { glyph: string }).glyph, 'mute')
  const owner = rows[2] as SayRow
  assert.deepEqual([owner.name, owner.role, owner.crown, owner.mine, owner.hue], ['Atrium', 'dono', true, false, agentHue('a1')])
  assert.deepEqual(owner.to, [{ name: 'claude · conferente', you: false, hue: agentHue('b2') }])
  const me = rows[4] as SayRow
  assert.deepEqual([me.name, me.role, me.mine, me.crown, me.hue], ['Você', '', true, false, undefined])
})

test('rows: "dono" and the crown are of who owns the channel now; the role of each line counts only where the owner is not known', () => {
  const poll = (seq: number, id: string, role: 'owner' | 'member'): Line => ({ ...say(seq, id, id, role, ''), kind: 'poll', poll: { type: 'ok', question: 'Fecho?', options: ['ok', 'não ok'], to: [], closesAt: at(15) } as unknown as NonNullable<Line['poll']> })
  const lines = [say(1, 'a1', 'Atrium', 'owner', 'um'), poll(2, 'a1', 'owner'), say(3, 'b2', 'conferente', 'member', 'dois'), poll(4, 'b2', 'member'), say(5, 'user', 'usuário', 'moderator', 'três')]
  const marked = (ownerId?: string | null): number[] => rowsOf(lines, ownerId === undefined ? {} : { ownerId }).flatMap(r => {
    if (r.kind !== 'say' && r.kind !== 'poll') return []
    assert.equal(r.role === 'dono', r.crown, `#${r.seq}: the badge and the crown go together`)
    return r.crown ? [r.seq] : []
  })
  assert.deepEqual(marked('a1'), [1, 2])
  assert.deepEqual(marked('b2'), [3, 4], 'given to another: its lines from before too, and none of the old owner')
  assert.deepEqual(marked(null), [], 'the person took it: nobody wears it')
  assert.deepEqual(marked(), [1, 2], 'the owner is not known: as each line was written')
})

test('rows: "para todos" has no addressee, "usuário" in `to` reads "você"; same author, same addressees: one header', () => {
  const rows = rowsOf([
    say(1, 'b2', 'claude · conferente', 'member', 'um'),
    say(2, 'b2', 'claude · conferente', 'member', 'dois'),
    say(3, 'b2', 'claude · conferente', 'member', 'três', { to: ['usuário'] }),
    say(4, 'a1', 'Atrium', 'owner', 'quatro'),
    notice(5, 'join', 'entrou'),
    say(6, 'a1', 'Atrium', 'owner', 'cinco'),
  ])
  const says = rows.filter((r): r is SayRow => r.kind === 'say')
  assert.deepEqual(says.map(s => s.continued), [false, true, false, false, false], 'a notice or another author breaks the group')
  assert.deepEqual(says[0]!.to, [])
  assert.deepEqual(says[2]!.to, [{ name: 'você', you: true }])
  assert.equal(says[0]!.role, '')
})

test('rows: a day change opens a separator; ontem and a date', () => {
  const now = new Date(2026, 10, 23, 9)
  const old: Line = { ...say(1, 'b2', 'x', 'member', 'a'), at: new Date(2026, 10, 22, 23, 50).toISOString() }
  const older: Line = { ...say(2, 'b2', 'x', 'member', 'b'), at: new Date(2026, 9, 3, 10).toISOString() }
  const rows = rowsOf([older, old, say(3, 'b2', 'x', 'member', 'c')], { now })
  assert.deepEqual(rows.filter(r => r.kind === 'day').map(r => (r as { label: string }).label), ['03/10', 'ontem', 'hoje'])
  assert.equal(dayLabel(new Date(2025, 0, 2).toISOString(), now), '02/01/2025')
})

test('timeline: the newest page, then older pages by `before`, never a repeat', () => {
  const page1 = { lines: [say(3, 'b2', 'x', 'member', 'c'), say(4, 'b2', 'x', 'member', 'd')], more: true, last: 4 }
  let t = applyPage(emptyTimeline(), page1, false)
  assert.deepEqual(t.lines.map(l => l.seq), [3, 4])
  assert.equal(olderCursor(t), 3)
  t = applyPage(t, { lines: [say(1, 'b2', 'x', 'member', 'a'), say(2, 'b2', 'x', 'member', 'b'), say(3, 'b2', 'x', 'member', 'c')], more: false, last: 4 }, true)
  assert.deepEqual(t.lines.map(l => l.seq), [1, 2, 3, 4])
  assert.equal(olderCursor(t), undefined, 'nothing older: no cursor')
  assert.equal(t.last, 4)
})

test('timeline: a new line appends; a repeat is ignored; a hole asks for the newest page again', () => {
  let t = applyPage(emptyTimeline(), { lines: [say(1, 'b2', 'x', 'member', 'a'), say(2, 'b2', 'x', 'member', 'b')], more: false, last: 2 }, false)
  const next = applyLine(t, say(3, 'b2', 'x', 'member', 'c'))
  assert.deepEqual([next.added, next.gap, next.timeline.last, next.timeline.lines.length], [true, false, 3, 3])
  t = next.timeline
  const again = applyLine(t, say(3, 'b2', 'x', 'member', 'c'))
  assert.deepEqual([again.added, again.timeline === t], [false, true])
  const hole = applyLine(t, say(6, 'b2', 'x', 'member', 'f'))
  assert.deepEqual([hole.added, hole.gap], [true, true])
})

test('timeline: the newest page over what is held fills the end; a page that does not touch it replaces', () => {
  const held = applyPage(emptyTimeline(), { lines: [say(3, 'b2', 'x', 'member', 'c'), say(4, 'b2', 'x', 'member', 'd')], more: true, last: 4 }, false)
  const filled = mergeNewest(held, { lines: [say(4, 'b2', 'x', 'member', 'd'), say(5, 'b2', 'x', 'member', 'e')], more: true, last: 5 })
  assert.deepEqual(filled.lines.map(l => l.seq), [3, 4, 5])
  assert.equal(olderCursor(filled), 3, 'the held older end is kept')
  const far = mergeNewest(held, { lines: [say(9, 'b2', 'x', 'member', 'i'), say(10, 'b2', 'x', 'member', 'j')], more: true, last: 10 })
  assert.deepEqual(far.lines.map(l => l.seq), [9, 10])
  assert.deepEqual(mergeNewest(emptyTimeline(), { lines: [], more: false, last: 0 }).lines, [])
})

test('members: the owner first, the state of each, muted marked', () => {
  const rows = memberRows(answer())
  assert.deepEqual(rows.map(r => r.name), ['Atrium', 'claude · conferente', 'codex · conferência'])
  assert.deepEqual(rows.map(r => r.role), ['dono', '', ''])
  assert.deepEqual(rows.map(r => r.crown), [true, false, false])
  assert.deepEqual(rows.map(r => r.muted), [false, false, true])
  assert.deepEqual(rows.map(r => r.tone), ['on', 'on', 'wait'])
  assert.equal(rows[0]!.state, 'ouvindo')
  assert.equal(rows[2]!.state, 'não ouve agora · falas em espera')
  assert.match(rows[2]!.hint!, /^A guia deste agente está com você e ele não recebe falas por dentro\. As falas ficam na fila até a guia ser dada a um agente\.$/)
  assert.equal(rows[0]!.hint, undefined, 'only the route that does not hear carries a hint')
  const away = memberRows(answer({ members: [member('b2', 'a-away', { path: 'away', alive: false }), member('t', 'b-term', { path: 'terminal' })] }))
  assert.deepEqual(away.map(r => [r.state, r.tone]), [['parado', 'off'], ['ouve pelo terminal', 'on']])
})

test('members: a being says whether it is connected; away, it does not look like it hears, and its lines are kept', () => {
  const rows = memberRows(answer({ members: [
    member('being-luz', 'Luz', { type: 'soul', online: true }), member('being-noite', 'Noite', { type: 'soul', online: false }), member('p1', 'painel'),
  ] }))
  assert.deepEqual(rows.map(r => [r.name, r.state, r.tone, r.offline, r.route]), [
    ['Luz', 'ouvindo', 'on', undefined, 'inside'], ['Noite', 'fora do ar', 'off', true, 'inside'], ['painel', 'ouvindo', 'on', undefined, 'inside'],
  ])
  assert.equal(rows[1]!.hint, 'Fora do ar: as falas ficam guardadas e chegam quando voltar.')
  assert.equal(memberAria(rows[1]!), 'Noite, fora do ar')
})

test('members: a waiting member with no pane gets the no-desk hint; one that hears inside has none', () => {
  const rows = memberRows(answer({ members: [member('l1', 'a-solto', { path: 'wait' }), member('l2', 'b-dentro', { path: 'inside' }), member('d1', 'c-guia', { path: 'wait' })] }), undefined, id => id.startsWith('l'))
  assert.deepEqual(rows.map(r => r.noDesk), [true, true, false])
  assert.equal(rows[0]!.hint, NO_DESK_WAIT_HINT)
  assert.equal(NO_DESK_WAIT_HINT, 'Este agente está sem mesa e não ouve por dentro: as falas ficam em espera e chegam juntas quando ele puder ouvir.')
  assert.equal(rows[1]!.hint, undefined)
  assert.equal(rows[2]!.hint, WAIT_HINT, 'a member with a pane keeps the old hint')
})

test('members: the emblem the reader gives rides on the row; a member without one has no field', () => {
  const deploy = { name: 'Deploy', color: 'teal', icon: 'rocket-launch' } as const
  const plain = memberRows(answer())
  assert.ok(plain.every(r => !('emblem' in r)))
  const worn = memberRows(answer(), id => (id === 'a1' ? deploy : undefined))
  assert.deepEqual(worn[0]!.emblem, deploy)
  assert.ok(worn.slice(1).every(r => !('emblem' in r)))
  assert.deepEqual(worn.map(r => r.name), plain.map(r => r.name), 'order and the rest are as before')
})

test('header: a broadcast shows the `!` of its tab, never the `#`', () => {
  assert.equal(headerOf(answer({ channel: summary({ kind: 'broadcast', name: 'todos' }) })).title, '!todos')
  assert.equal(headerOf(answer({ channel: summary({ name: 'todos' }) })).title, '#todos')
})

test('the person counts where she is in the channel, and the place of the box says who took her voice or her place', () => {
  const sub = (person?: ChannelSummary['person']): string => headerOf(answer({ channel: summary(person ? { person } : {}) })).sub.split(' · ')[0]!
  assert.deepEqual([sub(), sub({ state: 'muted' }), sub({ state: 'removed' }), sub({ state: 'out' })], ['4 membros', '4 membros', '3 membros', '4 membros'])
  assert.equal(barredText('muted', 'Atrium'), 'Atrium silenciou você neste canal.')
  assert.equal(barredText('removed', 'Atrium'), 'Atrium tirou você deste canal. Você ainda pode ler.')
  assert.equal(barredText('removed', undefined), 'Tiraram você deste canal. Você ainda pode ler.')
})

test('header: title with #, count, owner, closed; the person owns: "Você"', () => {
  const h = headerOf(answer())
  assert.equal(h.title, '#obra')
  assert.equal(h.sub, '4 membros · dono: Atrium')
  assert.equal(h.mutedCount, 1)
  assert.equal(h.ownerHue, agentHue('a1'))
  const mine = headerOf(answer({ channel: summary({ owner: { kind: 'user' }, closed: { at: at(15), by: 'user' } as ChannelSummary['closed'] }), members: [member('b2', 'x')] }))
  assert.equal(mine.sub, '2 membros · dono: Você · encerrado')
  assert.equal(mine.closed, true)
  assert.equal(mine.ownerHue, undefined)
})

test('mute bar and the name → id map', () => {
  assert.equal(muteBar(answer()), '1 calado neste canal: codex · conferência. Ouve tudo e não fala.')
  assert.equal(muteBar(answer({ members: [member('a', 'x')] })), '')
  assert.equal(idByName(answer()).get('Atrium'), 'a1')
})

test('fold (G7): the narrow strip says how many, who is muted and who does not hear now; the owner leads the emblems', () => {
  const f = foldOf(answer())
  assert.equal(f.count, 3)
  assert.equal(f.label, '4 membros')
  assert.equal(f.muted, 1)
  assert.equal(f.waiting, 1, 'the muted one is also on the wait route')
  assert.deepEqual(f.marks.map(m => [m.id, m.crown]), [['a1', true], ['b2', false], ['c3', false]])
  assert.equal(f.marks[0]!.hue, agentHue('a1'))
  assert.equal(foldAria(f, false), '4 membros, 1 calado, 1 não ouve agora. Mostrar membros')
  assert.equal(foldAria(f, true), '4 membros, 1 calado, 1 não ouve agora. Recolher membros')
  // Nobody muted, everybody hears: the label alone. The count has the person too: one agent makes two.
  const calm = foldOf(answer({ members: [member('b2', 'x')] }))
  assert.deepEqual([calm.count, calm.muted, calm.waiting, calm.label], [1, 0, 0, '2 membros'])
  assert.equal(foldAria(calm, false), '2 membros. Mostrar membros')
  // Many members: the emblems stop at FOLD_MARKS, the count does not.
  const many = foldOf(answer({ members: Array.from({ length: 7 }, (_, i) => member(`m${i}`, `m${i}`)) }))
  assert.equal(many.count, 7)
  assert.equal(many.marks.length, FOLD_MARKS)
  assert.equal(foldOf(answer({ members: [member('a', 'x', { muted: true }), member('b', 'y', { muted: true })] })).muted, 2)
})

test('fold and header (canais-surdo step 5): the calados count the deafened and those out of the reserved conversation too', () => {
  const a = answer({ members: [member('a', 'a', { muted: true }), member('b', 'b', { deafened: true }), member('c', 'c', { outside: true }), member('d', 'd')] })
  assert.equal(foldOf(a).muted, 3)
  assert.equal(headerOf(a).mutedCount, 3)
  const rows = memberRows(a)
  assert.deepEqual(rows.map(r => [r.id, r.deafened, r.outside]), [['a', false, false], ['b', true, false], ['c', false, true], ['d', false, false]])
})

test('scroll: near the bottom only inside the slack', () => {
  assert.equal(isNearBottom(900, 100, 1000), true)
  assert.equal(isNearBottom(880, 100, 1000), true)
  assert.equal(isNearBottom(500, 100, 1000), false)
})

test('P12: a system line calls the person "Você", never her moderator name', () => {
  const rows = rowsOf([
    notice(1, 'create', 'usuário abriu #obra'),
    notice(2, 'mute', 'codex foi calado em #obra por usuário'),
    notice(3, 'owner-ended', 'Atrium deixou de ser o owner de #obra; quem o comanda agora é usuário'),
    notice(4, 'info' as never, 'usuário-bot entrou em #usuário'),
    notice(5, 'mute', 'usuário silenciou codex em #obra'),
    notice(6, 'mute', 'Atrium silenciou usuário em #obra'),
    notice(7, 'remove', 'Atrium tirou usuário de #obra'),
  ], { moderatorName: 'usuário' })
  assert.deepEqual(rows.filter(r => r.kind === 'notice').map(r => (r as { text: string }).text), [
    'Você abriu #obra',
    'codex foi calado em #obra por você',
    'Atrium deixou de ser o dono de #obra; quem o comanda agora é você',
    'usuário-bot entrou em #usuário',
    'Você silenciou codex em #obra',
    'Atrium silenciou você em #obra',
    'Atrium tirou você de #obra',
  ])
  assert.equal(nameYou('Guga abriu #obra. Guga calou x', 'Guga'), 'Você abriu #obra. Você calou x')
  assert.equal(nameYou('nada a trocar', ''), 'nada a trocar')
})

test('P12: the record keeps "owner" for the agents; the screen says "dono"', () => {
  const lines = [
    notice(1, 'create', '#obra nasceu com a mesa · owner: Atrium'),
    notice(2, 'owner-ended', 'owner-bot deixou de ser o owner de #obra; quem o comanda agora é usuário'),
    notice(3, 'join', 'owner: entrou em #obra'),
  ]
  const texts = rowsOf(lines, { moderatorName: 'usuário' }).filter(r => r.kind === 'notice').map(r => (r as { text: string }).text)
  assert.deepEqual(texts, [
    '#obra nasceu com a mesa · dono: Atrium',
    'owner-bot deixou de ser o dono de #obra; quem o comanda agora é você',
    'owner: entrou em #obra',
  ])
  for (const t of texts) assert.doesNotMatch(t, /\b(members?|muted|moderator)\b/)
})

test('rows: "novas para você · hora" goes right before the first unseen line to her, and breaks a run of the same author', () => {
  const lines = [
    say(1, 'a1', 'Atrium', 'owner', 'oi', { to: ['usuário'] }),
    say(2, 'a1', 'Atrium', 'owner', 'tudo bem?', { to: ['usuário'] }),
    say(3, 'a1', 'Atrium', 'owner', 'e aí', { to: ['usuário'] }),
  ]
  const rows = rowsOf(lines, { moderatorName: 'usuário', firstToMe: 2, now: new Date(2026, 10, 23, 18) })
  assert.deepEqual(rows.map(r => r.kind), ['day', 'say', 'unseen', 'say', 'say'])
  assert.deepEqual(rows[2], { kind: 'unseen', seq: 2, label: `novas para você · 14:02` })
  assert.equal((rows[3] as SayRow).continued, false)
  assert.equal((rows[4] as SayRow).continued, true)
  assert.deepEqual(rowsOf(lines, { moderatorName: 'usuário' }).map(r => r.kind), ['day', 'say', 'say', 'say'])
})

test('rows: a reply carries the quote of the speech it answers (who, first words, colour), the same for the person and an agent', () => {
  const lines = [
    say(1, 'a1', 'Atrium', 'owner', 'O **plano** tem três partes'),
    say(2, 'user', 'usuário', 'moderator', 'qual é a primeira?', { replyTo: 1 }),
    say(3, 'a1', 'Atrium', 'owner', 'a mesa', { replyTo: 2 }),
    say(4, 'a1', 'Atrium', 'owner', 'e a de antes', { replyTo: 99 }),
  ]
  const rows = rowsOf(lines, { moderatorName: 'usuário' }).filter((r): r is SayRow => r.kind === 'say')
  assert.equal(rows[0]!.quote, undefined, 'a speech that answers nothing has no quote')
  assert.deepEqual(rows[1]!.quote, { seq: 1, held: true, who: 'Atrium', snippet: 'O plano tem três partes', mine: false, authorId: 'a1', hue: agentHue('a1') })
  assert.equal(rows[1]!.replyTo, 1)
  assert.deepEqual(rows[2]!.quote, { seq: 2, held: true, who: 'você', snippet: 'qual é a primeira?', mine: true, authorId: 'user' }, 'the person\'s own speech is "você", without a hue')
  assert.deepEqual(rows[3]!.quote, { seq: 99, held: false }, 'a speech the pane does not hold: only its number')
})

test('memberAria: one sentence per row (who, role, muted, how it hears); the dot is never the only source', () => {
  const rows = memberRows(answer())
  const by = (name: string) => rows.find(r => r.name === name)!
  assert.equal(memberAria(by('claude · conferente')), 'claude · conferente, ouvindo')
  assert.equal(memberAria(by('Atrium')), 'Atrium, dono, ouvindo')
  assert.equal(memberAria(by('codex · conferência')), 'codex · conferência, calado, não ouve agora · falas em espera')
})

test('an agent name is a tether://tab link by its pane id; the person, the tether and a being have none', () => {
  assert.equal(agentLinkOf('921e9d3e'), 'tether://tab/921e9d3e')
  assert.equal(agentLinkOf('user'), undefined)
  assert.equal(agentLinkOf('tether'), undefined)
  assert.equal(agentLinkOf(undefined), undefined)
  assert.equal(agentLinkOf('being-ana'), undefined)
  const rows = rowsOf([say(1, '921e9d3e', 'Atrium', 'member', 'oi'), say(2, 'user', 'usuário', 'moderator', 'oi')])
  const says = rows.filter((r): r is SayRow => r.kind === 'say')
  assert.deepEqual(says.map(r => agentLinkOf(r.authorId)), ['tether://tab/921e9d3e', undefined])
})

test('the header names the owner agent id, and none when the person owns the channel', () => {
  assert.equal(headerOf(answer()).ownerId, 'a1')
  assert.equal(headerOf(answer({ channel: summary({ owner: { kind: 'user' } }) })).ownerId, undefined)
})

test('the person\'s speech says "guardada" while the tether\'s pause holds whom it is for, from before it (#46)', () => {
  const since = '2026-12-15T19:49:00.000Z'
  const members = [{ name: 'ink', pausedSince: since }, { name: 'rivet' }]
  const row = (at: string, to: string[] = [], mine = true) => ({ mine, at, to: to.map(name => ({ name, you: false })) })
  assert.equal(heldSpeech(row('2026-12-15T19:50:00.000Z'), members), true, 'to everyone: ink is held')
  assert.equal(heldSpeech(row('2026-12-15T19:50:00.000Z', ['rivet']), members), false, 'only to rivet, who is not held')
  assert.equal(heldSpeech(row('2026-12-15T19:50:00.000Z', ['ink']), members), true)
  assert.equal(heldSpeech(row('2026-12-15T19:40:00.000Z'), members), false, 'said before the pause')
  assert.equal(heldSpeech(row('2026-12-15T19:50:00.000Z', [], false), members), false, 'an agent\'s speech')
  assert.equal(heldSpeech(row('2026-12-15T19:50:00.000Z'), [{ name: 'ink' }]), false, 'the pause let go')
  assert.equal(HELD_TEXT.mark, 'guardada')
})
