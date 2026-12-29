// The number of "Conversas" on the phone's bar (app/renderer/phone-funnel.ts chatWaiting) while the house's lists are on their
// way: what the house said ahead stands for each half until that half's own list is here, and nobody is counted twice.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadView } from './support/channel-dom.ts'

Object.assign(globalThis, { matchMedia: () => ({ matches: false, addEventListener() {} }) })
const { chatWaiting } = await loadView<{ chatWaiting(host: unknown): number }>('app/renderer/phone-funnel.ts')

const host = (agents: number, calls: number[], ahead?: { agents?: number; rooms?: number }): unknown =>
  ({ agentsWaiting: () => agents, channels: () => calls.map(c => ({ calls: c })), ...(ahead ? { ahead: () => ahead } : {}) })

test('each half comes from what was said ahead, then from its own list, and the sum never has both', () => {
  assert.equal(chatWaiting(host(0, [], { agents: 12, rooms: 20 })), 32, 'no list yet')
  assert.equal(chatWaiting(host(12, [], { rooms: 20 })), 32, 'the agents came')
  assert.equal(chatWaiting(host(0, [1, 0, 3], { agents: 12 })), 14, 'the channels came first')
  assert.equal(chatWaiting(host(12, [1, 0, 3], {})), 14)
  assert.equal(chatWaiting(host(12, [1, 0, 3])), 14, 'on the PC nothing is said ahead')
  assert.equal(chatWaiting(host(5, [1], { agents: 0, rooms: 0 })), 0, 'a zero said ahead is a zero')
})
