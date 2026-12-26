// The lines of a channel between machines (extensions/channels/travel-*.ts): the format letter by letter, there and back, and the same
// conversation whatever the order of arrival. Another run of the random part: TRAVEL_SEED=<n>.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { HIDDEN } from '../../app/shared/records/secret-rules.ts'
import { AMEND_WINDOW, type Channel, type Line, type LineFile } from '../../extensions/channels/rules.ts'
import { Book } from '../../extensions/channels/travel-book.ts'
import { localId, marksOf, paneIn, paneOut, travelId, type JournalLine, type Me } from '../../extensions/channels/travel-names.ts'
import { addFar, ERA_MS, farOf, foldPinState, foldTravelled, inOrder, nextMoment, pinnedIn, seesLine, type Far } from '../../extensions/channels/travel-order.ts'
import { channelIn, partsIn, partsOut, peopleIn, peopleOut, recordOut, roomHere, type ChannelPart, type ChannelRecord } from '../../extensions/channels/travel-parts.ts'
import { endOf, nextEnd, PIECE_BYTES, PIECE_LINES, pieceName, unread, type PieceEnd } from '../../extensions/channels/travel-pieces.ts'
import { bodyOf, lineOut, lineText, readLine, releaseOut, sentUpTo, takeIn, travelFileName, type Held, type LinePlace, type TravelLine } from '../../extensions/channels/travel-rules.ts'
import { linesFrom } from '../../src/daemon/records/positions.ts'

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
const C = 'cccccccc-0000-4000-8000-000000000003'
const MARKS: Record<string, string> = { [A]: 'aa1', [B]: 'k3x', [C]: 'c0c' }
const me = (machine: string): Me => ({ machine, home: A, mark: MARKS[machine]! })
const place = (machine: string, o: Partial<LinePlace> = {}): LinePlace => ({
  book: new Book(me(machine)), marks: MARKS, deskName: (d) => (d === 'desk-2' ? 'Site' : undefined),
  fileOut: (f) => ({ file: `u1-${f.name}`, sha256: 'f00d' }), fileIn: (f) => `C:/here/${f}`, ...o,
})
const at = (s: number, ms = 0): string => new Date(Date.UTC(2026, 11, 26, 14, 0, s, ms)).toISOString()
const USER = { id: 'user', name: 'Guga', role: 'moderator' } as const
const AGENT = { id: '1a2b3c4d', name: 'knot', role: 'member' } as const
const OWNER = { id: '5e6f7a8b', name: 'nic', role: 'owner' } as const
const TETHER = { id: 'tether', name: 'tether', role: 'system' } as const
const L = (seq: number, o: Partial<JournalLine> & Record<string, unknown>): JournalLine => ({ seq, at: at(seq), kind: 'message', from: USER, body: '', ...o }) as JournalLine
const FILE: LineFile = { name: 'contrato.pdf', path: 'C:/a/contrato.pdf', size: 12, type: 'application/pdf' }

/** One line of each kind the journal has, as a journal. */
const EVERY: JournalLine[] = [
  L(1, { kind: 'notice', from: TETHER, body: 'Guga abriu #obra', event: { type: 'create', by: 'user' } }),
  L(2, { kind: 'notice', from: TETHER, body: 'knot entrou em #obra', event: { type: 'join', who: AGENT.id, by: 'user' } }),
  L(3, { body: 'Posso subir?', from: AGENT, to: ['Guga'], files: [FILE] }),
  L(4, { body: 'Pode subir.', replyTo: 3, afar: true }),
  L(5, { kind: 'reaction', from: AGENT, react: { seq: 4, emoji: '✅', op: 'add' } }),
  L(6, { kind: 'poll', from: OWNER, poll: { type: 'ok', question: 'Fechamos?', options: ['ok', 'não ok'], to: [{ id: AGENT.id, name: 'knot' }, { id: 'user', name: 'Guga' }], closesAt: at(600) } }),
  L(7, { kind: 'vote', from: AGENT, vote: { poll: 6, option: 1, reason: 'está bom' } }),
  L(8, { kind: 'notice', from: TETHER, body: 'Enquete obra#6 fechou: encerrada por Guga.\nok 1: knot ("#6 é bom") · sem resposta 1: Guga (não respondeu)', event: { type: 'poll-close', by: 'user' },
    result: { poll: 6, by: 'author', closer: { id: 'user', name: 'Guga' }, tally: [{ option: 1, text: 'ok', voters: [{ id: AGENT.id, name: 'knot', reason: '#6 é bom' }] }, { option: 2, text: 'não ok', voters: [] }], missing: [{ id: 'user', name: 'Guga', why: 'no-answer' }] } }),
  L(9, { kind: 'notice', from: TETHER, body: 'Guga editou a fala #4', event: { type: 'edit', by: 'user' }, amend: { seq: 4, body: 'Pode subir hoje.' } }),
  L(10, { kind: 'notice', from: TETHER, body: 'Guga fixou a fala #4', event: { type: 'pin', by: 'user' }, pin: { seq: 4 } }),
  L(11, { kind: 'notice', from: TETHER, body: 'Guga desafixou a fala #4', event: { type: 'unpin', by: 'user' }, pin: { seq: 4 } }),
  L(12, { kind: 'notice', from: TETHER, body: 'Guga apagou a fala #4', event: { type: 'delete', by: 'user' }, amend: { seq: 4 } }),
  L(13, { kind: 'notice', from: TETHER, body: 'Guga compartilhou com knot as falas #3 a #4', event: { type: 'share', who: AGENT.id, by: 'user' } }),
  L(14, { body: 'Só entre nós.', reserved: true }),
  L(15, { body: 'Quem está livre?', from: OWNER, quick: true, mode: 'open', target: { ids: [AGENT.id], spec: { desks: ['desk-2', 'desk-9'], states: ['live'], names: [AGENT.id, 'nic'], from: [{ seq: 6, replied: true }] } } }),
  L(16, { kind: 'notice', from: TETHER, body: 'Rodada !obra#15 fechou. Respostas (1):\n- knot: eu, ver #15', event: { type: 'round-close' }, round: { seq: 15 }, target: { ids: [AGENT.id] } }),
]
const GOLDEN = [
  `{"body":"Guga abriu #obra","by":"tether","byName":"tether","em":"2026-12-26T14:00:01.000Z","event":{"by":"user","type":"create"},"id":"1","kind":"notice","maquina":"${A}"}`,
  `{"body":"knot entrou em #obra","by":"tether","byName":"tether","em":"2026-12-26T14:00:02.000Z","event":{"by":"user","type":"join","who":"1a2b3c4d"},"id":"2","kind":"notice","maquina":"${A}"}`,
  `{"body":"Posso subir?","by":"1a2b3c4d","byName":"knot","em":"2026-12-26T14:00:03.000Z","files":[{"file":"u1-contrato.pdf","name":"contrato.pdf","sha256":"f00d","size":12,"type":"application/pdf"}],"id":"3","kind":"message","maquina":"${A}","to":["Guga"]}`,
  `{"afar":true,"body":"Pode subir.","by":"user","byName":"Guga","em":"2026-12-26T14:00:04.000Z","id":"4","kind":"message","maquina":"${A}","replyTo":"3"}`,
  `{"by":"1a2b3c4d","byName":"knot","em":"2026-12-26T14:00:05.000Z","id":"5","kind":"reaction","maquina":"${A}","react":{"emoji":"✅","line":"4","op":"add"}}`,
  `{"by":"5e6f7a8b","byName":"nic","em":"2026-12-26T14:00:06.000Z","id":"6","kind":"poll","maquina":"${A}","poll":{"closesAt":"2026-12-26T14:10:00.000Z","options":["ok","não ok"],"question":"Fechamos?","to":[{"id":"1a2b3c4d","name":"knot"},{"id":"user","name":"Guga"}],"type":"ok"},"role":"owner"}`,
  `{"by":"1a2b3c4d","byName":"knot","em":"2026-12-26T14:00:07.000Z","id":"7","kind":"vote","maquina":"${A}","vote":{"line":"6","option":1,"reason":"está bom"}}`,
  `{"body":"Enquete obra#6 fechou: encerrada por Guga.\\nok 1: knot (\\"#6 é bom\\") · sem resposta 1: Guga (não respondeu)","by":"tether","byName":"tether","em":"2026-12-26T14:00:08.000Z","event":{"by":"user","type":"poll-close"},"id":"8","kind":"notice","maquina":"${A}","result":{"by":"author","closer":{"id":"user","name":"Guga"},"line":"6","missing":[{"id":"user","name":"Guga","why":"no-answer"}],"tally":[{"option":1,"text":"ok","voters":[{"id":"1a2b3c4d","name":"knot","reason":"#6 é bom"}]},{"option":2,"text":"não ok","voters":[]}]}}`,
  `{"amend":{"body":"Pode subir hoje.","line":"4"},"body":"Guga editou a fala #4","by":"tether","byName":"tether","em":"2026-12-26T14:00:09.000Z","event":{"by":"user","type":"edit"},"id":"9","kind":"notice","maquina":"${A}"}`,
  `{"body":"Guga fixou a fala #4","by":"tether","byName":"tether","em":"2026-12-26T14:00:10.000Z","event":{"by":"user","type":"pin"},"id":"10","kind":"notice","maquina":"${A}","pin":{"line":"4"}}`,
  `{"body":"Guga desafixou a fala #4","by":"tether","byName":"tether","em":"2026-12-26T14:00:11.000Z","event":{"by":"user","type":"unpin"},"id":"11","kind":"notice","maquina":"${A}","pin":{"line":"4"}}`,
  `{"amend":{"line":"4"},"body":"Guga apagou a fala #4","by":"tether","byName":"tether","em":"2026-12-26T14:00:12.000Z","event":{"by":"user","type":"delete"},"id":"12","kind":"notice","maquina":"${A}"}`,
  `{"body":"Guga compartilhou com knot as falas #3 a #4","by":"tether","byName":"tether","em":"2026-12-26T14:00:13.000Z","event":{"by":"user","type":"share","who":"1a2b3c4d"},"id":"13","kind":"notice","maquina":"${A}"}`,
  `{"body":"Só entre nós.","by":"user","byName":"Guga","em":"2026-12-26T14:00:14.000Z","id":"14","kind":"message","maquina":"${A}","reserved":true}`,
  `{"body":"Quem está livre?","by":"5e6f7a8b","byName":"nic","em":"2026-12-26T14:00:15.000Z","id":"15","kind":"message","maquina":"${A}","mode":"open","quick":true,"role":"owner","target":{"ids":["1a2b3c4d"],"spec":{"desks":["Site","desk-9@${A}"],"from":[{"line":"6","replied":true}],"names":["1a2b3c4d","nic"],"states":["live"]}}}`,
  `{"body":"Rodada !obra#15 fechou. Respostas (1):\\n- knot: eu, ver #15","by":"tether","byName":"tether","em":"2026-12-26T14:00:16.000Z","event":{"type":"round-close"},"id":"16","kind":"notice","maquina":"${A}","round":{"line":"15"},"target":{"ids":["1a2b3c4d"]}}`,
]

const goAll = (journal: readonly JournalLine[], p: LinePlace): TravelLine[] => journal.flatMap((l) => lineOut(p.book.add(l), p) ?? [])
const again = (lines: readonly TravelLine[]): TravelLine[] => lines.map((l) => readLine(lineText(l))!)
const without = (l: JournalLine, ...keys: string[]): unknown => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(l).filter(([k]) => !keys.includes(k)))))

describe('the line that travels', () => {
  test('each kind, letter by letter: the record of the format', () => {
    assert.deepEqual(goAll(EVERY, place(A)).map(lineText), GOLDEN)
  })
  test('there and back on its own machine, every kind comes as it was, but the path of a file, and a desk by its name', () => {
    const p = place(A)
    const { lines, held } = takeIn(again(goAll(EVERY, place(A))), [], p)
    assert.deepEqual(held, [])
    assert.deepEqual(lines.map((l) => l.away), EVERY.map((l) => ({ id: String(l.seq), maquina: A })))
    const want = EVERY.map((l) => without(l, 'away')) as Line[]
    want[2]!.files![0]!.path = 'C:/here/u1-contrato.pdf'
    want[14]!.target!.spec!.desks = ['Site', `desk-9@${A}`]
    assert.deepEqual(lines.map((l) => without(l, 'away')), want)
  })
  test('on another machine: positions of there, panes with the mark, names in the text of the tether', () => {
    const p = place(B)
    p.book.add(L(1, { body: 'já havia uma aqui' }))
    const { lines } = takeIn(again(goAll(EVERY, place(A))), [], p)
    const by = (n: number): JournalLine => lines[n - 1]!
    assert.deepEqual(lines.map((l) => l.seq), EVERY.map((l) => l.seq + 1))
    assert.equal(by(4).replyTo, 4)
    assert.deepEqual(by(5).react, { seq: 5, emoji: '✅', op: 'add' })
    assert.equal(by(5).from.id, '1a2b3c4d@aa1')
    assert.equal(by(7).vote!.poll, 7)
    assert.equal(by(8).result!.tally[0]!.voters[0]!.id, '1a2b3c4d@aa1')
    assert.deepEqual([by(9).amend!.seq, by(10).pin!.seq, by(16).round!.seq], [5, 5, 16])
    assert.equal(by(9).body, 'Guga editou a fala #4')
    assert.deepEqual(by(15).target!.spec!.names, ['1a2b3c4d@aa1', 'nic'])
    assert.deepEqual(by(15).target!.spec!.from, [{ seq: 7, replied: true }])
    assert.equal(by(2).event!.who, '1a2b3c4d@aa1')
  })
  test('away from the place of birth the names have the mark, also in the text; only the number of the tether changes', () => {
    const p = place(B)
    takeIn(again(goAll(EVERY.slice(0, 4), place(A))), [], p)
    const out = [L(5, { body: 'vi o #4', replyTo: 4 }), L(6, { kind: 'notice', from: TETHER, body: 'Guga #1 editou a fala #5', event: { type: 'edit', by: 'user' }, amend: { seq: 5, body: 'x' } }),
      L(7, { kind: 'notice', from: TETHER, body: 'Guga compartilhou com knot as falas #3 a #5', event: { type: 'share', by: 'user' } })].map((l) => lineOut(p.book.add(l), p)!)
    assert.deepEqual(out.map((l) => l.id), ['5-k3x', '6-k3x', '7-k3x'])
    assert.equal(out[0]!.replyTo, '4')
    assert.equal(out[0]!.body, 'vi o #4')
    assert.deepEqual([out[1]!.body, out[1]!.amend], ['Guga #1 editou a fala #5-k3x', { body: 'x', line: '5-k3x' }])
    assert.equal(out[2]!.body, 'Guga compartilhou com knot as falas #3 a #5-k3x')
  })
  test('what a version does not know survives, both ways', () => {
    const [w] = goAll([L(1, { body: 'oi', mood: { calm: true } })], place(A))
    assert.deepEqual(w!.raw, { mood: { calm: true } })
    const { lines } = takeIn(again([{ ...w!, tone: 'low' }]), [], place(B))
    assert.deepEqual(lines[0]!.away, { id: '1', maquina: A, more: { tone: 'low' }, raw: { mood: { calm: true } } })
    const nested = goAll([L(1, { body: 'a' }), L(2, { kind: 'reaction', react: { seq: 1, emoji: '👍', op: 'add', big: 1 } as Line['react'] })], place(A))
    assert.equal((takeIn(again(nested), [], place(B)).lines[1]!.react as unknown as { big: number }).big, 1)
  })
  test('a kind of a newer version waits whole, and so does what speaks of it', () => {
    const w: TravelLine = { id: '1', maquina: A, em: at(1), kind: 'drawing', ink: 3 }
    const got = takeIn([w, { id: '2', maquina: A, em: at(2), kind: 'message', by: 'user', body: 'lindo', replyTo: '1' }], [], place(B))
    assert.deepEqual([got.lines, got.held.map((h) => h.waits)], [[], [{ lines: [], files: [], kind: 'drawing' }, { lines: ['1'], files: [] }]])
    assert.deepEqual(got.held[0]!.line, w)
  })
  test('old journals: a line without hour, name, role or text; a reply to a line that was lost; what reads made does not go', () => {
    const p = place(A)
    const old = [
      { seq: 1, kind: 'message', from: { id: 'user' }, at: '2026-12-26T14:00:01Z' }, { seq: 2, kind: 'message', from: AGENT, body: 'sem hora' }, { seq: 3, kind: 'notice', body: 'sem autor', at: at(3) },
      L(5, { body: 'resposta', replyTo: 4, editedAt: at(9) }), L(6, { kind: 'reaction', react: { seq: 4, emoji: '👍', op: 'add' } }), { seq: 7, kind: 'poll', from: AGENT, at: at(7), poll: { question: 'e aí?', options: ['a', 'b'] } },
    ] as unknown as JournalLine[]
    const out = goAll(old, p)
    assert.deepEqual(out.map(lineText), [
      `{"by":"user","em":"2026-12-26T14:00:01.000Z","id":"1","kind":"message","maquina":"${A}"}`,
      `{"body":"sem hora","by":"1a2b3c4d","byName":"knot","em":"2026-12-26T14:00:01.001Z","id":"2","kind":"message","maquina":"${A}"}`,
      `{"body":"sem autor","em":"2026-12-26T14:00:03.000Z","id":"3","kind":"notice","maquina":"${A}"}`,
      `{"body":"resposta","by":"user","byName":"Guga","em":"2026-12-26T14:00:05.000Z","id":"5","kind":"message","maquina":"${A}"}`,
      `{"by":"1a2b3c4d","byName":"knot","em":"2026-12-26T14:00:07.000Z","id":"7","kind":"poll","maquina":"${A}","poll":{"options":["a","b"],"question":"e aí?"}}`,
    ])
    const { lines, held } = takeIn(again(out), [], place(B))
    assert.deepEqual([lines.length, held.length, lines[0]!.body, lines[2]!.from], [5, 0, '', TETHER])
  })
  test('a file whose bytes did not come keeps its line waiting; one that stays on its machine does not', () => {
    const out = goAll([L(1, { files: [FILE] })], place(A))
    let here: string | undefined
    const p = place(B, { fileIn: () => here })
    const first = takeIn(out, [], p)
    assert.deepEqual(first.held.map((h) => h.waits.files), [['u1-contrato.pdf']])
    here = 'C:/b/x.pdf'
    assert.equal(takeIn([], first.held, p).lines[0]!.files![0]!.path, 'C:/b/x.pdf')
    const only = goAll([L(1, { files: [FILE] })], place(A, { fileOut: () => undefined }))
    assert.deepEqual(only[0]!.files, [{ name: 'contrato.pdf', only: true, size: 12, type: 'application/pdf' }])
    assert.equal(takeIn(only, [], place(B)).lines[0]!.files![0]!.path, '')
  })
  test('what is not a line is not read', () => {
    for (const bad of ['', '{"id":"1","maq', '3', 'null', '{}', `{"id":"0","maquina":"${A}","em":"${at(1)}","kind":"message"}`, `{"id":"1","maquina":"${A}","em":"ontem","kind":"message"}`, `{"id":"1","maquina":"${A}","em":"${at(1)}","era":-1,"kind":"message"}`, `{"id":"1","maquina":"${A}","em":"${at(1)}","kind":"release"}`]) assert.equal(readLine(bad), undefined, bad)
    // A name without a mark is of the machine of birth only.
    assert.deepEqual(takeIn([{ id: '1', maquina: C, em: at(1), kind: 'message' }], [], place(B)), { lines: [], held: [] })
  })
})

describe('names', () => {
  test('each line has one name, both ways; a line of a third machine is said whole between machines', () => {
    const b = new Book(me(B))
    b.add(L(1, { away: { id: '43', maquina: A } }))
    b.add(L(2, {}))
    b.add(L(3, { away: { id: '2-c0c', maquina: C } }))
    assert.deepEqual([1, 2, 3, 4].map((s) => b.nameOf(s)), ['43', '2-k3x', '2-c0c', undefined])
    assert.deepEqual([1, 2, 3].map((s) => b.refOf(s)), ['43', '2-k3x', `2-c0c@${C}`])
    assert.deepEqual(['43', '2-k3x', '2-c0c', '2', '9-k3x', '1-k3x', '#43', '43-K3X'].map((n) => b.seqOf(n)), [1, 2, 3, undefined, undefined, undefined, undefined, undefined])
    assert.deepEqual([b.seqOfRef('2-c0c', C), b.seqOfRef(`2-k3x@${B}`, C), b.seqOfRef('2-c0c', A), b.seqOfRef('44', A)], [3, 2, undefined, undefined])
  })
  test('where the channel was born name and position are the same while nothing arrived', () => {
    const b = new Book(me(A))
    for (let s = 1; s <= 60; s++) { b.add(L(s, {})); assert.deepEqual([b.nameOf(s), b.seqOf(String(s))], [String(s), s]) }
  })
  test('two machines with one mark: no line is taken for another, and a written name is not guessed', () => {
    const b = new Book({ machine: A, home: A, mark: 'aa1' })
    b.add(L(1, { away: { id: '5-zzz', maquina: B } }))
    b.add(L(2, { away: { id: '5-zzz', maquina: C } }))
    assert.deepEqual([b.seqOfRef('5-zzz', B), b.seqOfRef('5-zzz', C), b.refOf(2), b.seqOf('5-zzz')], [1, 2, `5-zzz@${C}`, 'ambiguous'])
  })
  test('a journal that was lost and came back: the new lines take new numbers', () => {
    const sent = goAll([L(1, { body: 'a' }), L(2, { body: 'b' }), L(4, { body: 'd' })], place(A))
    const p = place(A, { book: new Book({ ...me(A), shift: sentUpTo(sent) }) })
    takeIn(sent, [], p)
    const next = lineOut(p.book.add(L(4, { body: 'nova', replyTo: 3 })), p)!
    assert.deepEqual([next.id, next.replyTo, p.book.seqOf('8'), p.book.seqOf('4')], ['8', '4', 4, 3])
  })
  test('panes: of here bare, of elsewhere with the mark, and back', () => {
    const marks = marksOf([C, B, A], { [B]: 'k3x' })
    assert.equal(marks[B], 'k3x')
    assert.equal(new Set(Object.values(marks)).size, 3)
    for (const [id, machine, here, want] of [['p1', B, A, 'p1@k3x'], ['p1', A, A, 'p1'], [`p1@${A}`, B, A, 'p1'], ['user', B, A, 'user'], ['tether', B, A, 'tether']] as const) assert.equal(paneIn(id, machine, here, marks), want)
    assert.deepEqual([paneOut('p1@k3x', marks), paneOut('p1', marks), paneOut('user', marks)], [`p1@${B}`, 'p1', 'user'])
  })
  test('the channel of a desk travels with an id of its own, and no other is opened for it', () => {
    const desks = { 'desk_desk-2': 'c_site' }
    assert.deepEqual([travelId('c_x', desks), travelId('desk_desk-2', desks), travelId('desk_desk-3', desks)], ['c_x', 'c_site', undefined])
    const away = (m: string, d: string): string | undefined => (m === B && d === 'desk-2' ? 'c_obra' : undefined)
    assert.deepEqual(['c_x', 'c_site', 'desk_desk-2', `desk_desk-2@${A}`, `desk_desk-2@${B}`, `desk_desk-7@${B}`].map((id) => localId(id, desks, A, away)), ['c_x', 'desk_desk-2', undefined, 'desk_desk-2', 'c_obra', undefined])
  })
})

describe('the order', () => {
  test('an answer never comes before its question, with a clock an hour slow; the hour of its machine goes along', () => {
    const a = place(A)
    const out = goAll([L(1, { at: at(3600), body: 'vem?' })], a)
    const b = place(B)
    takeIn(out, [], b)
    const r = lineOut(b.book.add(L(2, { at: at(5), body: 'vou', replyTo: 1 })), b)!
    assert.deepEqual([r.em, r.hora, r.era], [at(3600, 1), at(5), undefined])
    const near = lineOut(b.book.add(L(3, { at: at(3590) })), b)!
    assert.deepEqual([near.em, near.hora], [at(3600, 2), undefined])
    const { lines } = takeIn([r], [], a)
    assert.deepEqual([lines[0]!.at, lines[0]!.em], [at(5), at(3600, 1)])
  })
  test('a clock in 2099 holds the channel until the next line of whoever has the hour right, and not one more', () => {
    const b = place(B)
    const far = '2099-01-01T00:00:00.000Z'
    takeIn(goAll([L(1, { body: 'antes' }), L(2, { at: far, body: 'do futuro' })], place(A)), [], b)
    const next = lineOut(b.book.add(L(3, { at: at(60), body: 'de hoje', replyTo: 2 })), b)!
    assert.deepEqual([next.em, next.era, next.hora], [at(60), 1, undefined])
    assert.equal(lineOut(b.book.add(L(4, { at: at(61) })), b)!.em, at(61))
    assert.deepEqual(inOrder([L(3, { em: at(60), era: 1 }), L(2, { at: far }), L(1, {})], me(B)).map((l) => l.seq), [1, 2, 3])
  })
  test('the bound: up to a day ahead the order counts from there, past it the era turns; also for a clock in 1970', () => {
    const last = { era: 0, em: at(0) }
    const back = (ms: number): string => new Date(Date.parse(at(0)) - ms).toISOString()
    assert.deepEqual(nextMoment(last, back(ERA_MS - 1)), { era: 0, em: at(0, 1) })
    assert.deepEqual(nextMoment(last, back(ERA_MS)), { era: 1, em: back(ERA_MS) })
    const slow = nextMoment(last, '1970-01-01T00:00:00.000Z')
    assert.deepEqual([slow.era, nextMoment(slow, at(9))], [1, { era: 1, em: at(9) }])
    assert.deepEqual(nextMoment({ era: 0, em: '9999-12-31T23:59:59.999Z' }, '+012000-01-01T00:00:00.000Z').era, 1)
  })
})

// ---- machines that talk --------------------------------------------------------------------------

const SEED = Number(process.env.TRAVEL_SEED ?? 20261226)
function dice(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }
}

class Machine {
  readonly id: string
  readonly place: LinePlace
  readonly journal: JournalLine[] = []
  readonly said: TravelLine[] = []
  held: Held[] = []
  far: Far = {}
  skew = 0
  constructor(id: string) { this.id = id; this.place = place(id) }
  get book(): Book { return this.place.book }
  #keep(l: JournalLine): void { this.journal.push(l); this.far = addFar(this.far, l) }
  say(ms: number, o: Partial<JournalLine>): void {
    const l = this.book.add(L(this.book.last + 1, { at: new Date(Date.parse(at(0)) + ms + this.skew).toISOString(), ...o }))
    this.#keep(l)
    const w = lineOut(l, this.place)
    if (w) this.said.push(w)
  }
  take(lines: readonly TravelLine[]): void {
    const got = takeIn(again(lines), this.held, this.place)
    this.held = got.held
    got.lines.forEach((l) => this.#keep(l))
  }
  /** The conversation as the person sees it here, read in pages as the store does, in words that are the same on every machine. */
  sees(page = 200): unknown {
    const whole = (id: string): string => { const out = paneOut(id, MARKS); return id === 'user' || id === 'tether' || out.includes('@') ? out : `${out}@${this.id}` }
    const name = (seq: number): string => { const r = this.book.refOf(seq)!; return r.includes('-') && !r.includes('@') ? `${r}@${this.id}` : r }
    const seen: JournalLine[] = []
    const tallies: unknown[] = []
    for (let lo = 1; lo <= this.book.last; lo += page) {
      const hi = Math.min(this.book.last, lo + page - 1)
      const others = [...this.journal.slice(hi, hi + AMEND_WINDOW), ...farOf(this.far, lo, hi).map((s) => this.journal[s - 1]!)]
      const got = foldTravelled(this.journal.slice(lo - 1, hi), others, this.book.me)
      seen.push(...got.lines)
      for (const [seq, t] of got.reactions) if (seq >= lo && seq <= hi) tallies.push([name(seq), t.map((x) => [x.emoji, x.by.map((b) => whole(b.id))])])
    }
    const lines = inOrder(seen, this.book.me).map((l) => [name(l.seq), l.kind, whole(l.from.id), bodyOf(l, this.book), l.em ?? l.at, l.era ?? 0, l.replyTo && name(l.replyTo), l.editedAt !== undefined, l.deletedAt !== undefined, l.reserved === true])
    return { lines, tallies: tallies.map((t) => JSON.stringify(t)).sort(), pins: pinnedIn(foldPinState({}, this.journal, this.book.me)).map(name) }
  }
}

function act(m: Machine, ms: number, roll: () => number, n: number): void {
  const pick = <T,>(xs: readonly T[]): T | undefined => xs[Math.floor(roll() * xs.length)]
  const speeches = m.journal.filter((l) => l.kind === 'message')
  const hers = speeches.filter((l) => l.from.id === 'user')
  const r = roll()
  const some = pick(speeches)
  const mine = pick(hers)
  if (r < 0.45 || !some || !mine) m.say(ms, { body: `fala ${n}`, from: roll() < 0.5 ? USER : AGENT, ...(some && roll() < 0.4 ? { replyTo: some.seq } : {}), ...(roll() < 0.1 ? { reserved: true } : {}) })
  else if (r < 0.65) m.say(ms, { kind: 'reaction', from: roll() < 0.6 ? USER : AGENT, react: { seq: some.seq, emoji: pick(['👍', '✅'])!, op: roll() < 0.6 ? 'add' : 'remove' } })
  else if (r < 0.8) m.say(ms, { kind: 'notice', from: TETHER, body: `Guga editou a fala #${mine.seq}`, event: { type: 'edit', by: 'user' }, amend: { seq: mine.seq, body: `edição ${n}` } })
  else if (r < 0.84) m.say(ms, { kind: 'notice', from: TETHER, body: `Guga apagou a fala #${mine.seq}`, event: { type: 'delete', by: 'user' }, amend: { seq: mine.seq } })
  else { const type = roll() < 0.6 ? 'pin' : 'unpin'; m.say(ms, { kind: 'notice', from: TETHER, body: `Guga ${type === 'pin' ? '' : 'des'}fixou a fala #${some.seq}`, event: { type, by: 'user' }, pin: { seq: some.seq } }) }
}
const shuffled = <T,>(xs: readonly T[], roll: () => number): T[] => xs.map((x) => ({ x, r: roll() })).sort((a, b) => a.r - b.r).map((o) => o.x)
const SKEWS = [0, 0, 0, -50_000, 3 * 3_600_000, -3 * 3_600_000, 80 * 365 * 86_400_000, -40 * 365 * 86_400_000]

/** Some machines talk and hear from each other at random; then each gets the rest, in any order. */
function talk(ids: readonly string[], roll: () => number, acts: number): Machine[] {
  const all = ids.map((id) => new Machine(id))
  all[0]!.say(0, { body: 'começo' })
  for (const m of all.slice(1)) m.take(all[0]!.said)
  let ms = 1000
  for (let n = 0; n < acts; n++) {
    const m = all[Math.floor(roll() * all.length)]!
    if (roll() < 0.05) m.skew = SKEWS[Math.floor(roll() * SKEWS.length)]!
    ms += Math.floor(roll() * 40_000)
    act(m, ms, roll, n)
    if (roll() < 0.2) {
      const from = all[Math.floor(roll() * all.length)]!
      // Mostly what the sync does, a file up to some line; sometimes any lines at all.
      if (from !== m) m.take(roll() < 0.7 ? from.said.slice(0, Math.ceil(roll() * from.said.length)) : shuffled(from.said, roll).slice(0, 5))
    }
  }
  for (const m of all) {
    const rest = shuffled(all.filter((x) => x !== m).flatMap((x) => x.said), roll)
    while (rest.length > 0) m.take(rest.splice(0, 1 + Math.floor(roll() * 12)))
  }
  return all
}

describe(`any order of arrival gives the same conversation (seed ${SEED})`, () => {
  for (const [ids, rounds, acts] of [[[A, B], 300, 60], [[A, B, C], 300, 80], [[A, B, C], 4, 1500]] as const) {
    test(`${ids.length} machines, ${rounds} talks of ${acts} acts`, () => {
      let lines = 0
      let eras = 0
      let far = 0
      for (let i = 0; i < rounds; i++) {
        const seed = SEED + i
        const all = talk(ids, dice(seed), acts)
        // One more, that arrives when it is all said and hears it in yet another order.
        const late = new Machine('dddddddd-0000-4000-8000-000000000004')
        const roll = dice(seed ^ 0x5eed)
        const rest = shuffled(all.flatMap((m) => m.said), roll)
        while (rest.length > 0) late.take(rest.splice(0, 1 + Math.floor(roll() * 40)))
        const want = all[0]!.sees()
        for (const m of [...all, late]) {
          assert.deepEqual(m.held, [], `seed ${seed}: something still waits`)
          assert.equal(m.journal.length, all.reduce((n, x) => n + x.said.length, 0), `seed ${seed}: lines`)
          assert.deepEqual(m.sees(), want, `seed ${seed}: ${m.id}`)
          const placeOf = new Map(inOrder(m.journal, m.book.me).map((l, n) => [l.seq, n]))
          for (const l of m.journal) if (l.replyTo !== undefined) assert.ok(placeOf.get(l.replyTo)! < placeOf.get(l.seq)!, `seed ${seed}: an answer before its question`)
          far += Object.keys(m.far).length
        }
        lines += late.journal.length
        eras += Math.max(...late.journal.map((l) => l.era ?? 0))
      }
      console.log(`seed ${SEED}: ${rounds} talks, ${lines} lines, ${eras} eras turned, ${far} speeches spoken of past the window`)
      assert.ok(eras > 0)
      if (acts > AMEND_WINDOW) assert.ok(far > 0)
    })
  }
})

describe('the folds', () => {
  const edit = (seq: number, of: number, body: string, o: Partial<JournalLine> = {}): JournalLine => L(seq, { kind: 'notice', from: TETHER, event: { type: 'edit' }, amend: { seq: of, body }, ...o })
  test('the edit that counts is the later one by the order, not by the arrival nor by the clock', () => {
    const lines = [L(1, { body: 'um' }), edit(2, 1, 'três', { at: at(2), em: at(50) }), edit(3, 1, 'dois', { at: at(40) })]
    assert.equal(foldTravelled(lines, [], me(A)).lines[0]!.body, 'três')
  })
  test('a deletion wins over an edit made after it elsewhere, and takes the pin', () => {
    const lines = [L(1, { body: 'um', files: [FILE] }), L(2, { kind: 'notice', event: { type: 'delete' }, amend: { seq: 1 } }), edit(3, 1, 'dois'), L(4, { kind: 'notice', event: { type: 'pin' }, pin: { seq: 1 } })]
    const [got] = foldTravelled(lines, [], me(A)).lines
    assert.deepEqual([got!.body, got!.files, got!.deletedAt], ['', undefined, at(2)])
    assert.deepEqual(pinnedIn(foldPinState({}, lines, me(A))), [])
    assert.deepEqual(pinnedIn(foldPinState(foldPinState({}, lines.slice(3), me(A)), lines.slice(0, 3), me(A))), [])
  })
  test('what arrives past the window is found by its pair', () => {
    const edge = edit(1 + AMEND_WINDOW, 1, 'perto')
    const past = edit(2 + AMEND_WINDOW, 1, 'longe')
    const far = addFar(addFar(addFar({}, edge), past), past)
    assert.deepEqual(far, { 1: [2 + AMEND_WINDOW] })
    assert.deepEqual([farOf(far, 1, 10), farOf(far, 2, 10)], [[2 + AMEND_WINDOW], []])
  })
})

describe('who sees it', () => {
  const ch = (o: Partial<Channel> = {}): Channel => ({ id: 'c_1', name: 'obra', title: 'obra', owner: { kind: 'user' }, createdAt: at(0), createdBy: 'user', seenByUser: 0, members: { p1: { since: at(2), by: 'user', name: 'nic', from: 1 } }, ...o })
  test('a reserved line of another machine is the person\'s alone, and so is whatever speaks of it', () => {
    const journal = [L(1, { kind: 'notice', from: TETHER, event: { type: 'reserve', by: 'user' }, reserved: true, body: 'só Guga' }), L(2, { reserved: true, body: 'segredo nosso' }), L(3, { kind: 'poll', from: OWNER, poll: { type: 'ok', question: 'entre nós?', options: ['ok', 'não ok'], to: [], closesAt: at(99) } }),
      L(4, { kind: 'notice', from: TETHER, body: 'todos voltam', event: { type: 'unreserve', by: 'user' } }), L(5, { kind: 'notice', from: TETHER, body: 'Guga editou a fala #2', event: { type: 'edit' }, amend: { seq: 2, body: 'nosso, de novo' } }), L(6, { body: 'para todos' })]
    const out = goAll(journal, place(A))
    // The journal says it only of 1 and 2.
    assert.deepEqual(out.map((l) => l.reserved === true), [true, true, true, false, true, false])
    const p = place(B)
    const { lines } = takeIn(out, [], p)
    const mine = p.book.add(L(7, { kind: 'notice', from: TETHER, event: { type: 'edit' }, amend: { seq: 2, body: 'mudei daqui' } }))
    const all = [...lines, mine]
    const c = ch({ members: { p1: { since: at(0), by: 'user', name: 'nic' } } })
    const sees = (viewer: string, closed: [number, number][] = []): number[] => all.filter((l) => seesLine(viewer, l, c, closed, (s) => all[s - 1])).map((l) => l.seq)
    assert.deepEqual(sees('p1'), [4, 6])
    assert.deepEqual(sees('p2', [[1, 7]]), [4, 6])
    assert.deepEqual(sees('all'), [1, 2, 3, 4, 5, 6, 7])
    // The edit made here leaves saying it, too.
    assert.equal(lineOut(mine, p)!.reserved, true)
    assert.equal(seesLine('p1', mine, c, [], () => undefined), false)
  })
  test('a broadcast of elsewhere, and what was said before one joined, whenever it arrives', () => {
    const l = (n: number, o: Partial<JournalLine> = {}): JournalLine => L(n, { away: { id: String(n), maquina: A }, body: 'x', ...o })
    const sees = (x: JournalLine, c: Channel): boolean => seesLine('p1', x, c, [], () => undefined)
    assert.deepEqual([sees(l(9, { at: at(1) }), ch()), sees(l(9, { at: at(3) }), ch()), sees(l(9, { at: at(1), em: at(3) }), ch()), sees(L(9, { at: at(1) }), ch())], [false, true, true, true])
    assert.equal(sees(l(9, { target: { ids: ['p1'] } }), ch({ kind: 'broadcast', members: {} })), false)
  })
})

describe('secrets', () => {
  // Built here, so that no file holds one.
  const FAKE = ['gh', 'p_', 'x1'.repeat(20)].join('')
  const PASS = ['se', 'nha=abc', '123!'].join('')
  test('the stretch is replaced everywhere in the line, and the line says so', () => {
    const [m, , e] = goAll([L(1, { body: `use ${FAKE} e ${PASS}` }), L(2, { body: 'nada' }), L(3, { kind: 'notice', from: TETHER, body: 'Guga editou a fala #1', event: { type: 'edit' }, amend: { seq: 1, body: `agora ${FAKE}` } })], place(A))
    assert.deepEqual([m!.body, m!.hidden], [`use ${HIDDEN} e ${PASS.slice(0, 6)}${HIDDEN}`, true])
    assert.deepEqual([e!.amend, e!.hidden], [{ body: `agora ${HIDDEN}`, line: '1' }, true])
    const [poll] = goAll([L(1, { kind: 'poll', from: AGENT, poll: { type: 'choice', question: FAKE, options: [FAKE, 'b'], to: [], closesAt: at(9) }, odd: [FAKE] })], place(A))
    assert.ok(!lineText(poll!).includes(FAKE))
    assert.equal(travelFileName('u1', `${FAKE}.txt`), 'u1')
    assert.equal(travelFileName('u1', 'Meu Contrato.pdf'), 'u1-meu-contrato.pdf')
  })
  test('what the person lets go completes the line there, whatever comes first, and an edit still wins', () => {
    const a = place(A, { released: (field, _f, text) => field === 'body' && text.includes('oi') })
    const l = a.book.add(L(1, { body: `oi ${FAKE}` }))
    const hidden = lineOut(l, { ...a, released: () => false })!
    const free = releaseOut(l, a, at(5))!
    assert.equal(lineText({ ...free, line: { ...free.line!, body: 'oi …' } }), `{"em":"${at(5)}","id":"1","kind":"release","line":{"body":"oi …","by":"user","byName":"Guga","em":"${at(1)}","id":"1","kind":"message","maquina":"${A}"},"maquina":"${A}"}`)
    for (const order of [[hidden, free], [free, hidden]]) {
      const b = place(B)
      let held: Held[] = []
      const journal: JournalLine[] = []
      for (const w of order) { const got = takeIn(again([w]), held, b); held = got.held; journal.push(...got.lines) }
      assert.deepEqual([journal.length, held.length, journal[0]!.away!.hidden], [2, 0, true])
      const [got] = foldTravelled(journal, [], b.book.me).lines
      assert.deepEqual([got!.body, got!.away!.hidden, b.book.nameOf(1)], [`oi ${FAKE}`, undefined, '1'])
      assert.deepEqual(takeIn(again([free, hidden]), [], b), { lines: [], held: [] })
      journal.push(b.book.add(L(3, { kind: 'notice', from: TETHER, event: { type: 'edit' }, amend: { seq: 1, body: 'editada' } })))
      assert.equal(foldTravelled(journal, [], b.book.me).lines[0]!.body, 'editada')
    }
  })
})

describe('the parts of the channel', () => {
  const marks = MARKS
  const here = { machine: A, marks }
  const there = { machine: B, marks }
  const ch: Channel = {
    id: 'desk_desk-2', name: 'site-desk', title: 'Site', owner: { kind: 'agent', id: 'p1', name: 'nic' }, desk: 'desk-2', nameBy: 'desk', createdAt: at(0), createdBy: 'p1', seenByUser: 9, pins: [3], audRev: 2, starred: true, quiet: { since: at(3), by: 'user' },
    members: { p1: { since: at(1), by: 'desk', name: 'nic', muted: { since: at(2), by: 'p1' }, readUpTo: 4, from: 1, deafened: { since: at(2), by: 'user' } } }, removed: ['p9'],
  }
  const parsed = (o: Record<ChannelPart, string>): Record<ChannelPart, Record<string, unknown>> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSON.parse(v)])) as Record<ChannelPart, Record<string, unknown>>
  test('the record, letter by letter', () => {
    const one = (s: string): string => JSON.stringify(JSON.parse(s))
    const p = partsOut({ ...ch, closed: { at: at(4), by: 'p1' } }, here)
    assert.deepEqual([one(p.nome), one(p.dono), one(p.fechado), one(p.quieto), one(p.estrela)], [
      '{"name":"site-desk","title":"Site","v":1}', `{"owner":{"id":"p1@${A}","name":"nic"},"v":1}`, `{"closed":{"at":"${at(4)}","by":"p1@${A}"},"v":1}`, `{"quiet":{"by":"user","since":"${at(3)}"},"v":1}`, '{"starred":true,"v":1}'])
    assert.equal(one(peopleOut(ch)), `{"members":{"p1":{"by":"desk","muted":{"by":"p1","since":"${at(2)}"},"name":"nic","since":"${at(1)}"}},"removed":["p9"],"v":1}`)
    assert.equal(one(recordOut(ch, 'c_site', A)), `{"created":"${at(0)}","createdBy":"p1","id":"c_site","maquina":"${A}","mesa":{"id":"desk-2","name":"Site"},"v":1}`)
  })
  test('here it comes back the same; there it is a common channel, without members, the person commanding it', () => {
    const parts = parsed(partsOut(ch, here))
    const { name, title, owner, quiet, starred } = ch
    assert.deepEqual(partsIn(parts, here), { name, title, owner, quiet, starred })
    const record = JSON.parse(recordOut(ch, 'c_site', A)) as ChannelRecord
    const got = channelIn(record, parts, there, new Set(['site-desk']))
    assert.deepEqual(got, { id: 'c_site', name: 'site-desk-2', title: 'Site', owner: { kind: 'agent', id: 'p1@aa1', name: 'nic' }, quiet, starred, createdAt: at(0), createdBy: 'p1@aa1', members: {}, seenByUser: 0 })
    assert.deepEqual(peopleIn(JSON.parse(peopleOut(ch)) as Record<string, unknown>, A, there), { members: { 'p1@aa1': { by: 'desk', muted: { by: 'p1@aa1', since: at(2) }, name: 'nic', since: at(1) } }, removed: ['p9@aa1'] })
    assert.equal(roomHere('obra', new Set()), 'obra')
  })
  test('sent back by the other machine nothing changes, and what a newer version wrote stays', () => {
    const was = parsed(partsOut(ch, here))
    was.nome.color = 'blue'
    const back = { ...ch, ...partsIn(was, there) } as Channel
    assert.deepEqual(parsed(partsOut(back, there, was)), was)
  })
})

describe('the pieces', () => {
  test('a line goes to the last piece until it has 500 lines, or a million bytes', () => {
    let end: PieceEnd | undefined
    const count: Record<string, number> = {}
    for (let i = 0; i < 1201; i++) { end = nextEnd(end, 'x'); count[pieceName(end.piece)] = end.lines }
    assert.deepEqual(count, { '000001.jsonl': PIECE_LINES, '000002.jsonl': PIECE_LINES, '000003.jsonl': 201 })
    const big = 'é'.repeat(300_000)
    const first = nextEnd(undefined, big)
    assert.deepEqual([first.bytes, nextEnd(first, big).piece, nextEnd(first, 'x').piece, nextEnd(undefined, 'x'.repeat(PIECE_BYTES * 2)).piece], [600_001, 2, 1, 1])
    assert.deepEqual(endOf(3, 'é\nb\ncor'), { piece: 3, lines: 3, bytes: 8 })
  })
  test('a reader opens what grew, from where it stopped; what shrank, from the start', () => {
    const files = [{ name: pieceName(10), size: 5 }, { name: pieceName(2), size: 90 }, { name: pieceName(1), size: 100 }, { name: pieceName(3), size: 40 }, { name: 'nota.txt', size: 1 }]
    assert.deepEqual(unread(files, { '000001.jsonl': 100, '000002.jsonl': 60, '000003.jsonl': 50 }), [{ name: '000002.jsonl', from: 60 }, { name: '000003.jsonl', from: 0 }, { name: '000010.jsonl', from: 0 }])
  })
  test('a line cut short waits, then is skipped once it is written again below', async () => {
    const [one, two] = goAll([L(1, { body: 'ação' }), L(2, { body: 'dois' })], place(A)).map(lineText) as [string, string]
    let text = `${one}\n${two.slice(0, 40)}`
    const synced = { readBytes: async () => new TextEncoder().encode(text) }
    const first = await linesFrom(synced, 'f', 0, readLine)
    assert.deepEqual(first.lines.map((l) => l.id), ['1'])
    text += `\n${two}\n`
    const second = await linesFrom(synced, 'f', first.end, readLine)
    assert.deepEqual([second.lines.map((l) => l.id), second.end], [['2'], new TextEncoder().encode(text).length])
    assert.equal(sentUpTo([...first.lines, ...second.lines]), 2)
  })
})
