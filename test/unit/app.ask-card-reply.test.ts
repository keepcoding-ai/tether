// The person's own words as the answer to an agent's question (app/renderer/ask-card.ts), on a stand-in page: only the expanded
// box has the line, a click turns it into the textarea, Enter sends (`replied` with the text), Shift+Enter does not, Esc goes back
// to the line with the box still expanded, and an item that arrives meanwhile takes neither the draft nor the focus.
import assert from 'node:assert/strict'
import { afterEach, before, test } from 'node:test'
import { loadView, page, type FakeElement } from './support/channel-dom.ts'
import type { askCarousel as AskCarousel } from '../../app/renderer/ask-card.ts'
import type { AskAnswer, AskItem } from '../../app/shared/ask-rules.ts'

let carousel: ReturnType<typeof AskCarousel>
const outcomes: AskAnswer[] = []
before(async () => {
  const { askCarousel } = await loadView<{ askCarousel: typeof AskCarousel }>('app/renderer/ask-card.ts')
  carousel = askCarousel()
  carousel.onOutcome(a => { outcomes.push(a) })
})
afterEach(() => { for (const id of carousel.snapshot().ids) carousel.remove(id); outcomes.length = 0 })

const q = (id: string): AskItem => ({ id, kind: 'question', title: 'Posso usar a máquina?', actions: [{ id: 'grant', label: 'Liberar', primary: true }], advanced: { details: 'x' } })
const part = (sel: string): FakeElement | null => page.body.querySelector(sel)
const must = (sel: string): FakeElement => { const e = part(sel); assert.ok(e, `${sel} is there`); return e }
const write = (text: string): FakeElement => { const t = must('.ask-reply textarea'); t.value = text; t.fire('input'); return t }
const openBox = (): void => { must('.ask-more').click(); must('.ask-say').click() }

test('the line is only in the expanded card, after "Recusar", and the box is never open at first', () => {
  carousel.add(q('q1'))
  assert.ok(part('.ask-card'))
  assert.equal(part('.ask-say'), null, 'not in the corner card')
  must('.ask-more').click()
  assert.equal(must('.ask-dlg').lastElementChild, must('.ask-say'))
  assert.equal(must('.ask-say').textContent, '✎ Responder com outra coisa…')
  assert.equal(part('.ask-reply'), null)
})

test('a plain question (no advanced) expands and takes the text too; a notice without advanced does not expand', () => {
  carousel.add({ id: 'p1', kind: 'question', title: 'Qual branch?', options: [{ id: 'a', label: 'A' }] })
  assert.equal(part('.ask-say'), null)
  openBox()
  write('nenhuma das duas').fire('keydown', { key: 'Enter' })
  assert.deepEqual(outcomes, [{ id: 'p1', outcome: 'replied', text: 'nenhuma das duas' }])
  carousel.add({ id: 'n1', kind: 'notice', title: 'Pronto', ttlMs: null })
  assert.ok(part('.ask-card'), 'the box did not stay open for the notice')
  assert.equal(part('.ask-more'), null)
})

test('a click turns the line into the focused box; Enter sends the text and closes the request', () => {
  carousel.add(q('q1'))
  openBox()
  assert.equal(part('.ask-say'), null)
  const t = must('.ask-reply textarea')
  assert.equal(page.activeElement, t)
  assert.equal((t as unknown as { placeholder: string }).placeholder, 'Escreva ao agente…')
  assert.equal(must('.ask-reply-hint').textContent, 'Enter envia · Esc volta à linha')
  assert.equal(must('.ask-reply-send').disabled, true, 'nothing to send yet')
  t.fire('keydown', { key: 'Enter' })
  assert.deepEqual(outcomes, [], 'an empty text sends nothing')
  write('  tira o print pela janela ')
  assert.equal(must('.ask-reply-send').disabled, false)
  t.fire('keydown', { key: 'Enter', shiftKey: true })
  t.fire('keydown', { key: 'Enter', isComposing: true })
  assert.deepEqual(outcomes, [], 'Shift+Enter is a new line; an Enter of the IME is its own')
  t.fire('keydown', { key: 'Enter' })
  assert.deepEqual(outcomes, [{ id: 'q1', outcome: 'replied', text: 'tira o print pela janela' }])
  assert.equal(carousel.snapshot().visible, undefined)
})

test('"Enviar ao agente" sends too', () => {
  carousel.add(q('q1'))
  openBox()
  write('outra coisa')
  must('.ask-reply-send').click()
  assert.deepEqual(outcomes, [{ id: 'q1', outcome: 'replied', text: 'outra coisa' }])
})

test('Esc goes back to the line without closing the card and keeps the draft; Cancelar drops it; Ampliar starts on the line', () => {
  carousel.add(q('q1'))
  openBox()
  write('rascunho').fire('keydown', { key: 'Escape' })
  assert.ok(part('.ask-dlg'), 'still expanded')
  assert.equal(part('.ask-reply'), null)
  must('.ask-say').click()
  assert.equal(must('.ask-reply textarea').value, 'rascunho')
  must('.ask-reduce').click()
  must('.ask-more').click()
  assert.equal(part('.ask-reply'), null, 'never open by itself')
  must('.ask-say').click()
  must('.ask-reply-cancel').click()
  assert.ok(part('.ask-dlg'))
  must('.ask-say').click()
  assert.equal(must('.ask-reply textarea').value, '')
  assert.deepEqual(outcomes, [])
})

test('another item arriving keeps the box, its text, the focus and the caret', () => {
  carousel.add(q('q1'))
  openBox()
  write('no meio').setSelectionRange(2, 2)
  carousel.add(q('q2'))
  const t = must('.ask-reply textarea')
  assert.equal(t.value, 'no meio')
  assert.equal(page.activeElement, t)
  assert.equal(t.selectionStart, 2)
})

const refusal: AskItem = { id: 'r1', kind: 'notice', title: 'A guia não foi movida.' }
const inView = (): string | undefined => carousel.snapshot().visible?.id

test('front: over an open question, which comes back once it goes; without it, it waits its turn', () => {
  carousel.add(q('q1'))
  carousel.add(refusal)
  assert.equal(inView(), 'q1')
  carousel.remove('r1')
  carousel.add(refusal, { front: true })
  assert.equal(must('.ask-card').dataset['id'], 'r1')
  must('.ask-close').click()
  assert.equal(must('.ask-card').dataset['id'], 'q1')
  assert.deepEqual(outcomes, [{ id: 'r1', outcome: 'dismissed' }])
})

test('front takes no card the person writes in: a focused field, or a draft left on the line', () => {
  carousel.add(q('q1'))
  openBox()
  carousel.add(refusal, { front: true })
  assert.deepEqual([inView(), page.activeElement], ['q1', must('.ask-reply textarea')], 'the empty field has the focus')
  carousel.remove('r1')
  write('rascunho').fire('keydown', { key: 'Escape' })
  carousel.add(refusal, { front: true })
  assert.equal(inView(), 'q1')
  must('.ask-say').click()
  assert.equal(must('.ask-reply textarea').value, 'rascunho')
})

test('the card of a front answer is marked, alone in the carousel or over another; the one that comes back is not', () => {
  const marked = (): boolean => must('.ask-card').classList.contains('ask-front')
  carousel.add(refusal, { front: true })
  assert.equal(marked(), true)
  carousel.remove('r1')
  carousel.add(refusal)
  assert.equal(marked(), false, 'the mark went with the answer')
  carousel.remove('r1')
  carousel.add(q('q1'))
  carousel.add(refusal, { front: true })
  assert.equal(marked(), true)
  must('.ask-close').click()
  assert.equal(marked(), false)
})

test('a toast says `front` to the card', async () => {
  const { showToast, toastSnapshot } = await loadView<typeof import('../../app/renderer/toast.ts')>('app/renderer/toast.ts')
  const first = showToast({ text: 'um' })
  const second = showToast({ text: 'dois' })
  assert.equal(toastSnapshot()?.text, 'um')
  const third = showToast({ text: 'três', front: true })
  assert.equal(toastSnapshot()?.text, 'três')
  third.dismiss()
  assert.equal(toastSnapshot()?.text, 'um')
  first.dismiss(); second.dismiss()
})
