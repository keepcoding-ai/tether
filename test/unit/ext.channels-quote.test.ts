// An outside quote in the speaking box (speech-refs.ts OutsideQuote, draft-store.ts): the body a quoted speech carries, and the
// quote kept with the person's draft across a restart without ever taking her text.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { draftIsEmpty, parseDraft, serializeDraft } from '../../extensions/channels/renderer/draft-store.ts'
import { createChannelEmbeds } from '../../extensions/channels/renderer/embed.ts'
import { isOutsideQuote, quotedBody, REF_TEXT, type OutsideQuote } from '../../extensions/channels/renderer/speech-refs.ts'

const q: OutsideQuote = { label: 'Issue Seletor · passo 2', link: 'tether://issue/seletor/plan/p2', text: 'trocar o seletor de cor' }

test('the body: the link on the first line, then the text; just the link without text; a text that has the link goes as it is', () => {
  assert.equal(quotedBody('acho que dá', q), 'tether://issue/seletor/plan/p2\n\nacho que dá')
  assert.equal(quotedBody('', q), 'tether://issue/seletor/plan/p2')
  assert.equal(quotedBody('  ', q), 'tether://issue/seletor/plan/p2')
  assert.equal(quotedBody('veja tether://issue/seletor/plan/p2 aqui', q), 'veja tether://issue/seletor/plan/p2 aqui')
  assert.equal(quotedBody('sem citação', undefined), 'sem citação')
})

test('a well-formed quote: three strings and a link that is not blank', () => {
  assert.equal(isOutsideQuote(q), true)
  assert.equal(isOutsideQuote({ ...q, link: ' ' }), false)
  assert.equal(isOutsideQuote({ label: 'x', link: 'y' }), false)
  assert.equal(isOutsideQuote(null), false)
  assert.equal(isOutsideQuote('tether://issue/x'), false)
})

test('the draft keeps the quote with the text; a quote alone is a draft worth keeping', () => {
  const kept = parseDraft(serializeDraft({ text: 'meu rascunho', quote: q }))
  assert.deepEqual(kept, { text: 'meu rascunho', quote: q })
  assert.equal(draftIsEmpty({ text: '', quote: q }), false)
  assert.deepEqual(parseDraft(serializeDraft({ text: '', quote: q })), { text: '', quote: q })
})

test('the card goes with the draft; one that is not well formed is dropped and the citation stays', () => {
  const card = { title: 'Seletor', part: 'plano', state: 'fazendo', tone: 'good' as const, to: 'a1' }
  assert.deepEqual(parseDraft(serializeDraft({ text: '', quote: { ...q, card } })), { text: '', quote: { ...q, card } })
  assert.deepEqual(parseDraft(JSON.stringify({ text: '', quote: { ...q, card: { title: 3 } } })), { text: '', quote: q })
})

test('a quote that is not well formed is dropped alone: the text and the answer stay', () => {
  const raw = JSON.stringify({ text: 'meu rascunho', reply: { seq: 3, who: 'Atrium', snippet: 'oi' }, quote: { label: 'x' } })
  assert.deepEqual(parseDraft(raw), { text: 'meu rascunho', reply: { seq: 3, who: 'Atrium', snippet: 'oi' } })
  assert.equal(parseDraft(JSON.stringify({ text: '', quote: { label: 'x', link: '', text: '' } })), undefined, 'nothing left: no draft')
})

test('the bar: "citando <label>", and what a screen reader hears', () => {
  assert.equal(REF_TEXT.quoting(q.label), 'citando Issue Seletor · passo 2')
  assert.equal(REF_TEXT.quotingAria(q), 'Citando Issue Seletor · passo 2: trocar o seletor de cor')
  assert.equal(REF_TEXT.quotingAria({ label: 'Issue Seletor', text: '' }), 'Citando Issue Seletor')
})

test('the feed: off says false; on, it hands the channel and the quote to the channels as they are', () => {
  const feed = createChannelEmbeds()
  assert.equal(feed.openWithQuote('obra', q), false)
  const asked: [string, OutsideQuote][] = []
  feed.publish({
    list: () => [], marksOf: () => ({ unread: 0, toMe: 0, asks: 0, owed: 0 }), onDidChange: () => ({ dispose() {} }),
    mount: () => undefined, create: async () => ({ ok: true, id: 'x' }), join: async () => ({ ok: true }), star: async () => ({ ok: true }), openOn: () => ({ ok: true }),
    openWithQuote: (channel, quote) => { asked.push([channel, quote]); return channel === 'obra' },
  })
  assert.equal(feed.openWithQuote('obra', q), true)
  assert.equal(feed.openWithQuote('outro', q), false)
  assert.deepEqual(asked, [['obra', q], ['outro', q]])
})

test('the peek: off says false; on, it hands the channel and the quote (or none) to the channels as they are', () => {
  const feed = createChannelEmbeds()
  assert.equal(feed.peek('obra'), false)
  assert.equal(feed.peek('obra', q), false)
  const asked: [string, OutsideQuote | undefined][] = []
  feed.publish({
    list: () => [], marksOf: () => ({ unread: 0, toMe: 0, asks: 0, owed: 0 }), onDidChange: () => ({ dispose() {} }),
    mount: () => undefined, create: async () => ({ ok: true, id: 'x' }), join: async () => ({ ok: true }), star: async () => ({ ok: true }), openOn: () => ({ ok: true }),
    peek: (channel, quote) => { asked.push([channel, quote]); return channel === 'obra' },
  })
  assert.equal(feed.peek('obra', q), true)
  assert.equal(feed.peek('obra'), true)
  assert.equal(feed.peek('outro', q), false)
  assert.deepEqual(asked, [['obra', q], ['obra', undefined], ['outro', q]])
})

test('a source without the acts (an older channels) answers false rather than failing', () => {
  const feed = createChannelEmbeds()
  feed.publish({
    list: () => [], marksOf: () => ({ unread: 0, toMe: 0, asks: 0, owed: 0 }), onDidChange: () => ({ dispose() {} }),
    mount: () => undefined, create: async () => ({ ok: true, id: 'x' }), join: async () => ({ ok: true }), star: async () => ({ ok: true }), openOn: () => ({ ok: true }),
  })
  assert.equal(feed.openWithQuote('obra', q), false)
  assert.equal(feed.peek('obra', q), false)
})
