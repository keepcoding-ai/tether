// The channel's box with the delayed send on (extensions/channels/renderer/composer.ts + send-delay.ts): a held speech leaves the box
// free at once. The box once stayed "busy" after the first held speech, so the send arrow greyed out and Enter did nothing until the
// app restarted. Node has no DOM: a stand-in document whose nodes keep what is written to them and take any call is enough for the box.
import { test } from 'node:test'
import assert from 'node:assert/strict'

type Listener = (ev: unknown) => void
interface FakeNode { className?: unknown; disabled?: unknown; scrollHeight?: unknown; [k: string]: unknown }
const made: FakeNode[] = []
const listeners = new WeakMap<object, Map<string, Listener[]>>()

/** A node that remembers what is set on it, answers any other read with another such node, and takes any call or `new`. */
function fake(): FakeNode {
  const store = new Map<PropertyKey, unknown>()
  const on = new Map<string, Listener[]>()
  const p: FakeNode = new Proxy(function () {} as unknown as FakeNode, {
    get(_t, k) {
      if (store.has(k)) return store.get(k)
      if (k === 'then') return undefined
      if (k === Symbol.toPrimitive) return () => 0
      if (k === Symbol.iterator) return function* () {}
      if (k === 'addEventListener') return (type: string, fn: Listener) => { on.set(type, [...(on.get(type) ?? []), fn]) }
      const child = fake()
      store.set(k, child)
      return child
    },
    set(_t, k, v) { store.set(k, v); return true },
    apply: () => fake(),
    construct: () => fake() as object,
  })
  listeners.set(p, on)
  return p
}
const doc = fake()
doc.createElement = (): FakeNode => { const n = fake(); made.push(n); return n }
Object.assign(globalThis, { document: doc, window: fake(), DOMParser: fake(), getComputedStyle: () => fake() })

const { createComposer } = await import('../../extensions/channels/renderer/composer.ts')

const fire = (node: FakeNode, type: string): void => { for (const fn of listeners.get(node)?.get(type) ?? []) fn({ preventDefault() {}, stopPropagation() {} }) }

test('with the delay on, a held speech frees the box at once: the next speech is held too, and the send arrow comes back with text', async () => {
  made.length = 0
  const held: string[] = []
  const box = createComposer({
    compact: true,
    send: async () => { throw new Error('the delayed send holds, it does not send') },
    pending: { hold: s => { held.push(s.text); return true }, count: () => held.length, popLast: () => undefined, sendNow: () => {} },
  })
  const field = made.find(n => n.className === 'ch-field')!
  const send = made.find(n => n.className === 'ch-send')!
  // The field is visible: the height follows the text (a zero height is the hidden box, which waits for the width observer).
  field.scrollHeight = 32
  box.setAudience(1)

  box.restore({ text: 'primeira' })
  assert.equal(send.disabled, false)
  fire(send, 'click')
  await Promise.resolve()
  assert.deepEqual(held, ['primeira'])
  assert.equal(box.snapshot().busy, false, 'a held speech awaits nothing: the box is not busy')
  assert.equal(send.disabled, true, 'empty box: the round button is off')

  box.restore({ text: 'segunda' })
  assert.equal(send.disabled, false, 'text in the box: the send arrow is on again')
  fire(send, 'click')
  await Promise.resolve()
  assert.deepEqual(held, ['primeira', 'segunda'], 'the second Enter is held too')
  box.dispose()
})

const settle = (): Promise<void> => new Promise(r => setTimeout(r, 0))

test('an Enter while the speech before is still on its way is not lost: it goes as soon as that one is through', async () => {
  // The box is busy from the Enter until the daemon answers the send. An Enter in that window (the line already shows in the
  // conversation, the answer has not come) was dropped without a word: the text stayed in the box and nothing went.
  made.length = 0
  const sent: string[] = []
  let release: () => void = () => {}
  const box = createComposer({
    compact: true,
    send: async text => { sent.push(text); if (sent.length === 1) await new Promise<void>(r => { release = r }) },
  })
  const field = made.find(n => n.className === 'ch-field')!
  field.scrollHeight = 32
  box.setAudience(1)
  const enter = (): void => {
    const end = String(field.value).length
    field.selectionStart = end
    field.selectionEnd = end
    for (const fn of listeners.get(field)?.get('keydown') ?? []) fn({ key: 'Enter', shiftKey: false, isComposing: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} })
  }

  box.restore({ text: 'primeira' })
  enter()
  await settle()
  assert.deepEqual(sent, ['primeira'])
  assert.equal(box.snapshot().busy, true, 'the first is on its way')
  field.value = 'segunda' // typed while the first is on its way
  enter()
  await settle()
  assert.deepEqual(sent, ['primeira'], 'nothing overtakes the speech on its way')
  release()
  for (let i = 0; i < 20 && sent.length < 2; i++) await settle()
  assert.deepEqual(sent, ['primeira', 'segunda'], 'the Enter pressed meanwhile sends the second')
  for (let i = 0; i < 20 && box.snapshot().busy; i++) await settle()
  assert.equal(field.value, '', 'the box is empty after both went')
  box.dispose()
})

test('an Enter while a send is on its way is dropped when that send fails: nothing goes out of order', async () => {
  made.length = 0
  const sent: string[] = []
  let fail: (e: Error) => void = () => {}
  const box = createComposer({
    compact: true,
    send: async text => { sent.push(text); if (sent.length === 1) await new Promise<void>((_r, j) => { fail = j }) },
  })
  const field = made.find(n => n.className === 'ch-field')!
  field.scrollHeight = 32
  box.setAudience(1)
  const enter = (): void => {
    const end = String(field.value).length
    field.selectionStart = end
    field.selectionEnd = end
    for (const fn of listeners.get(field)?.get('keydown') ?? []) fn({ key: 'Enter', shiftKey: false, isComposing: false, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {}, stopPropagation() {} })
  }
  box.restore({ text: 'primeira' })
  enter()
  await settle()
  field.value = 'segunda'
  enter()
  fail(new Error('caiu'))
  for (let i = 0; i < 20 && box.snapshot().busy; i++) await settle()
  await settle()
  assert.deepEqual(sent, ['primeira'], 'the second waits for the person: the first failed')
  assert.equal(field.value, 'segunda', 'the second stays in the box')
  box.dispose()
})
