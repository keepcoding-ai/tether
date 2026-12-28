// How one speech points at another (extensions/channels/renderer/speech-refs.ts): the address `<channel>#<seq>` and where it sits
// in a text, the box's "respondendo a" and the quote over a reply. Pure rules, no DOM.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Line } from '../../extensions/channels/rules.ts'
import { mayExist, quoteOf, REF_TEXT, replyDraft, snippetOf, SNIPPET_MAX, speechRef, speechRefSpans } from '../../extensions/channels/renderer/speech-refs.ts'

const NAMES = ['tether-dev', 'obra', 'conferencia']
const spans = (text: string, exists?: (name: string, seq: number) => boolean) =>
  speechRefSpans(text, NAMES, exists).map(s => [text.slice(s.start, s.end), s.name, s.seq])

const line = (seq: number, from: Line['from'], body: string, extra: Partial<Line> = {}): Line =>
  ({ seq, at: '2026-11-28T14:00:00.000Z', kind: 'message', from, body, ...extra })
const ATRIUM = { seat: 'a1', id: 'a1', name: 'Atrium', role: 'owner' } as const
const PERSON = { seat: 'user', id: 'user', name: 'usuário', role: 'moderator' } as const

test('speechRef: the channel\'s name, "#" and the number (what "Copiar referência" copies)', () => {
  assert.equal(speechRef('tether-dev', 285), 'tether-dev#285')
})

test('speechRefSpans: only <name of a known channel>#<number>, whole name, case-blind', () => {
  assert.deepEqual(spans('veja tether-dev#285 e obra#3.'), [['tether-dev#285', 'tether-dev', 285], ['obra#3', 'obra', 3]])
  assert.deepEqual(spans('Obra#12, (conferencia#7)'), [['Obra#12', 'obra', 12], ['conferencia#7', 'conferencia', 7]])
  assert.deepEqual(spans('tether-dev#285\nobra#1'), [['tether-dev#285', 'tether-dev', 285], ['obra#1', 'obra', 1]])
})

test('speechRefSpans: a "#" with a number and no channel stays text (colour, issue, unknown name)', () => {
  assert.deepEqual(spans('a cor #123 e a issue #45'), [])
  assert.deepEqual(spans('issue#45 e canal-nenhum#3'), [], 'a name that is no channel')
  assert.deepEqual(spans('#obra e obra# e obra#0 e obra#x'), [], 'no number, zero or letters')
  assert.deepEqual(spans('obra#12a obra#1#2 obra#12_'), [], 'glued to more')
  assert.deepEqual(spans('xobra#1 a-obra#2 @obra#3 #obra#4'), [], 'a longer word, a mention, a channel reference')
  assert.deepEqual(spans('https://x.dev/obra#5 e site.obra#6 e c:\\obra#7'), [], 'a path or an address')
  assert.deepEqual(spans('obra#1234567890'), [], 'more than nine digits')
})

test('speechRefSpans: `exists` refuses a speech known not to be there', () => {
  assert.deepEqual(spans('obra#3 obra#40', (_n, seq) => mayExist(seq, 10)), [['obra#3', 'obra', 3]])
  assert.equal(mayExist(40, 0), true, 'an unknown last lets any number be')
  assert.deepEqual(speechRefSpans('obra#1', []), [])
})

test('snippetOf: plain text in one line, cut with "…"; files alone say so', () => {
  assert.equal(snippetOf('O **plano**\n\n- um\n- dois'), 'O plano um dois')
  const long = 'a'.repeat(SNIPPET_MAX + 20)
  const cut = snippetOf(long)
  assert.equal([...cut].length, SNIPPET_MAX)
  assert.ok(cut.endsWith('…'))
  assert.equal(snippetOf('', 1), 'anexo')
  assert.equal(snippetOf('  ', 3), '3 anexos')
  assert.equal(snippetOf(''), '')
})

test('replyDraft: the speech answered, "você" for the person\'s own', () => {
  assert.deepEqual(replyDraft(line(7, ATRIUM, 'a primeira é a mesa')), { seq: 7, who: 'Atrium', snippet: 'a primeira é a mesa' })
  assert.deepEqual(replyDraft(line(8, PERSON, 'ok')), { seq: 8, who: 'você', snippet: 'ok' })
  assert.equal(REF_TEXT.replying('Atrium'), 'respondendo a Atrium')
  assert.equal(REF_TEXT.replyingAria({ seq: 7, who: 'Atrium', snippet: 'oi' }), 'Respondendo a Atrium: oi')
})

test('quoteOf: a held speech or poll is quoted; a notice, a reaction or a missing number is only its number', () => {
  const held = new Map<number, Line>([
    [1, line(1, ATRIUM, 'oi')],
    [2, line(2, PERSON, '')],
    [3, { ...line(3, { seat: 'tether', id: 'tether', name: 'tether', role: 'system' }, 'entrou'), kind: 'notice' }],
    [4, { ...line(4, ATRIUM, ''), kind: 'poll', poll: { question: 'Seguimos?', options: ['sim', 'não'], to: [], closesAt: '' } as unknown as Line['poll'] }],
    [5, { ...line(5, PERSON, '👍'), kind: 'reaction' }],
  ])
  assert.deepEqual(quoteOf(1, held), { seq: 1, held: true, who: 'Atrium', snippet: 'oi', mine: false, authorId: 'a1' })
  assert.deepEqual(quoteOf(2, held), { seq: 2, held: true, who: 'você', snippet: '', mine: true, authorId: 'user' })
  assert.deepEqual(quoteOf(4, held), { seq: 4, held: true, who: 'Atrium', snippet: 'Seguimos?', mine: false, authorId: 'a1' })
  assert.deepEqual(quoteOf(3, held), { seq: 3, held: false })
  assert.deepEqual(quoteOf(5, held), { seq: 5, held: false })
  assert.deepEqual(quoteOf(9, held), { seq: 9, held: false })
})
