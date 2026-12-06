// The pure rules of the box's kept draft (extensions/channels/renderer/draft-store.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDraftSaver, DRAFT_MAX_TEXT, draftIsEmpty, draftKey, parseDraft, serializeDraft, type DraftStorage } from '../../extensions/channels/renderer/draft-store.ts'

const reply = { seq: 7, who: 'Ana', snippet: 'oi tudo bem' }

test('one key per channel', () => {
  assert.notEqual(draftKey('a'), draftKey('b'))
  assert.equal(draftKey('a'), draftKey('a'))
})

test('text and reply survive a round trip; the empty draft clears', () => {
  assert.deepEqual(parseDraft(serializeDraft({ text: 'olá\nmundo', reply })), { text: 'olá\nmundo', reply })
  assert.deepEqual(parseDraft(serializeDraft({ text: 'só texto' })), { text: 'só texto' })
  assert.deepEqual(parseDraft(serializeDraft({ text: '', reply })), { text: '', reply })
  assert.equal(serializeDraft({ text: '  \n' }), undefined)
  assert.equal(draftIsEmpty({ text: '' }), true)
  assert.equal(draftIsEmpty({ text: '', reply }), false)
})

test('a malformed or empty stored draft is no draft', () => {
  for (const raw of [null, undefined, '', 'nope', '[]', '{}', '{"text":3}', '{"text":"a","reply":{"seq":-1,"who":"x","snippet":""}}',
    '{"text":"a","reply":{"seq":1.5,"who":"x","snippet":""}}', '{"text":"a","reply":{"seq":1,"who":2,"snippet":""}}', '{"text":"a","reply":"x"}', '{"text":" "}']) {
    assert.equal(parseDraft(raw as string), undefined, String(raw))
  }
})

test('a huge text is cut', () => {
  assert.equal(parseDraft(serializeDraft({ text: 'x'.repeat(DRAFT_MAX_TEXT + 50) }))!.text.length, DRAFT_MAX_TEXT)
})

function rig(): { store: Map<string, string>; storage: DraftStorage; timers: Array<() => void>; draft: { text: string }; saver: ReturnType<typeof createDraftSaver> } {
  const store = new Map<string, string>()
  const storage: DraftStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: k => void store.delete(k) }
  const timers: Array<() => void> = []
  const draft = { text: '' }
  const saver = createDraftSaver({
    key: () => 'k', read: () => ({ text: draft.text }), storage: () => storage,
    setTimer: fn => { timers.push(fn); return timers.length - 1 }, clearTimer: t => { timers[t as number] = () => {} },
  })
  return { store, storage, timers, draft, saver }
}

test('the saver writes once after the quiet delay, with the latest text', () => {
  const r = rig()
  r.draft.text = 'a'; r.saver.schedule()
  r.draft.text = 'ab'; r.saver.schedule()
  assert.equal(r.store.size, 0)
  r.timers.forEach(f => f())
  assert.equal(parseDraft(r.store.get('k'))!.text, 'ab')
})

test('emptying the field clears the stored draft; flush writes at once and only when pending', () => {
  const r = rig()
  r.draft.text = 'x'; r.saver.schedule(); r.saver.flush()
  assert.equal(r.store.has('k'), true)
  r.store.delete('k')
  r.saver.flush()
  assert.equal(r.store.has('k'), false)
  r.draft.text = 'x'; r.saver.schedule(); r.saver.flush()
  r.draft.text = ''; r.saver.schedule(); r.saver.flush()
  assert.equal(r.store.has('k'), false)
})

test('a storage that throws is only a draft not kept', () => {
  const saver = createDraftSaver({ key: () => 'k', read: () => ({ text: 'a' }), storage: () => { throw new Error('no') }, setTimer: fn => fn(), clearTimer: () => {} })
  assert.doesNotThrow(() => saver.schedule())
})
