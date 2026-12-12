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
