// The number of an issue on the board: the title button starts with `<span class="bd-no">#N</span>`, then a space and the title, all
// inline, so the clamp (card) and the ellipsis (rows) cut the end of the title and never the number. The words are the issues' own.
import assert from 'node:assert/strict'
import { before, describe, test } from 'node:test'

interface Node { tag: string; className: string; text: string; kids: Node[]; attrs: Record<string, string>; dataset: Record<string, string>; title: string; type: string }
const make = (tag: string): Node & Record<string, unknown> => {
  const n: Node & Record<string, unknown> = { tag, className: '', text: '', kids: [], attrs: {}, dataset: {}, title: '', type: '' }
  Object.defineProperty(n, 'textContent', { get: () => n.text + n.kids.map((k) => k.text !== undefined ? (k as unknown as { textContent: string }).textContent : '').join(''), set: (v: string) => { n.text = v } })
  n.append = (...ks: Node[]) => { n.kids.push(...ks) }
  n.setAttribute = (k: string, v: string) => { n.attrs[k] = v }
  n.classList = { add() {}, toggle() {}, contains: () => false }
  return n
}
const g = globalThis as unknown as { document: unknown }
g.document = { createElement: make, createTextNode: (t: string) => Object.assign(make('#text'), { text: t }), createElementNS: make }

type Card = typeof import('../../extensions/boards/renderer/card.ts')
let card: Card
before(async () => { card = await import('../../extensions/boards/renderer/card.ts') })

const issue = { number: 16, title: '2 telas de entrada' }
const kids = (b: unknown): Node[] => (b as Node).kids

describe('the number on the title button', () => {
  test('the number is the first child and the title follows as plain text after one space', () => {
    const b = card.titleButton('bd-t', issue)
    const [no, rest] = kids(b)
    assert.equal(no!.tag, 'span')
    assert.equal(no!.className, 'bd-no')
    assert.equal((no as unknown as { textContent: string }).textContent, '#16')
    assert.equal(rest!.tag, '#text')
    assert.equal(rest!.text, ' 2 telas de entrada')
    assert.equal(kids(b).length, 2, 'only the number and the title: nothing else to be cut')
  })

  test('a title that starts with a digit stays readable: the number and the title are apart', () => {
    const b = card.titleButton('bd-lt', issue) as unknown as { textContent: string }
    assert.equal(b.textContent, '#16 2 telas de entrada')
  })

  test('the reader hears the issue once, and the tip names it with its number', () => {
    const b = card.titleButton('bd-lt', issue) as unknown as Node
    assert.equal(b.attrs['aria-label'], 'issue 16: 2 telas de entrada')
    assert.equal(b.title, '#16 2 telas de entrada\nClique: abrir a issue')
    assert.equal(b.className, 'bd-lt')
  })

  test('the signature that decides a redraw changes with the number', () => {
    const v = { id: 'i_1', number: 3, title: 'T', waits: undefined, now: undefined, turn: undefined, side: undefined, plan: { done: 0, doing: 0, blocked: 0, all: 0, ms: false }, compact: false, peeks: false, owner: 'x', ownerId: undefined, ownerLink: undefined, tags: [], moreTags: 0, when: 'hoje', whenTitle: 'hoje' }
    assert.notEqual(card.cardSig(v), card.cardSig({ ...v, number: 4 }))
  })
})
