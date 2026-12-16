// The corner card (app/renderer/ask-card.ts) reads its title and text through the app's linkify, on a stand-in page: with it, each
// text is what the linkify made (links and the extensions' bits, as in a channel); without it the text stays plain; and a card in
// view is drawn again when the linkify arrives.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { loadView, page } from './support/channel-dom.ts'
import type { askCarousel as AskCarousel } from '../../app/renderer/ask-card.ts'

let carousel: ReturnType<typeof AskCarousel>
before(async () => {
  const { askCarousel } = await loadView<{ askCarousel: typeof AskCarousel }>('app/renderer/ask-card.ts')
  carousel = askCarousel()
})
after(() => { for (const id of carousel.snapshot().ids) carousel.remove(id) })

/** A linkify that marks what it read: every text becomes one span `lk` with the text inside. */
const marked = (text: string): Node => {
  const s = page.createElement('span')
  s.className = 'lk'
  s.textContent = text
  return s as unknown as Node
}
const part = (cls: string) => page.body.querySelector(`.${cls}`)

test('without a linkify the texts are plain; with one, the title and the text are what it made', () => {
  carousel.add({ id: 'n1', kind: 'notice', title: 'Novidade na issue#73', body: 'Veja issue#73 e C:\\x\\a.md', ttlMs: null })
  assert.equal(part('ask-body')?.textContent, 'Veja issue#73 e C:\\x\\a.md')
  assert.equal(part('ask-body')?.querySelector('.lk'), null)
  carousel.setLinkify(marked)
  assert.equal(part('ask-body')?.querySelector('.lk')?.textContent, 'Veja issue#73 e C:\\x\\a.md', 'the card in view is drawn again')
  assert.equal(part('ask-text')?.querySelector('.lk')?.textContent, 'Novidade na issue#73')
  carousel.setLinkify(undefined)
  assert.equal(part('ask-body')?.querySelector('.lk'), null)
  carousel.remove('n1')
})
