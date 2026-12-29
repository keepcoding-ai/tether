// The registry's half of M-1 (temper RR2): a renewal written to devices.json never grows it because of one device. Expired
// superseded tickets go, a renewal that would leave more than the ceiling alive is refused before anything changes, and
// the past keys keep only the newest ones.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { denyList, pruneRegistry, renewDevice, type DeviceEntry } from '../../extensions/remote/rules.ts'
import { useTicket } from '../../src/remoted/ipc.ts'
import { LIMITS } from '../../src/remoted/limits.ts'

const NOW = 2_000_000_000
const hex = (n: number, bytes: number): string => n.toString(16).padStart(bytes * 2, '0')
const ticket = (n: number, exp = NOW + 30 * 86_400) => ({ ticketId: hex(n, 16), exp, keyId: hex(n, 8) })

function device(): DeviceEntry {
  return {
    deviceId: hex(1, 16), pubD: '04' + '11'.repeat(64), name: 'x', access: 'code', state: 'active', scopes: [], createdAt: '',
    maxVerUsed: 1, tickets: [ticket(0)], usedKeyIds: [hex(0, 8)], denied: [],
  }
}

describe('the registry bounds what renewals grow (M-1)', () => {
  test('superseded tickets stop at the ceiling: the renewal past it is refused and the entry stays as it was', () => {
    const d = device()
    for (let i = 1; i <= LIMITS.deniedPerDevice; i++) renewDevice(d, ticket(i), NOW, LIMITS.deniedPerDevice, LIMITS.usedKeyIdsPerDevice)
    assert.deepEqual([d.tickets.length, d.denied.length], [LIMITS.deniedPerDevice + 1, 0], 'none used: none denied')
    const before = structuredClone(d)
    assert.throws(() => renewDevice(d, ticket(999), NOW, LIMITS.deniedPerDevice, LIMITS.usedKeyIdsPerDevice), /too many superseded/)
    assert.deepEqual(d, before)
    // Used, they are denied and count the same.
    assert.equal(useTicket(d, ticket(LIMITS.deniedPerDevice).ticketId, NOW), true)
    assert.deepEqual([d.tickets.length, d.denied.length], [1, LIMITS.deniedPerDevice])
    assert.throws(() => renewDevice(d, ticket(999), NOW, LIMITS.deniedPerDevice, LIMITS.usedKeyIdsPerDevice), /too many superseded/)
  })

  test('using one supersedes the ones before it and leaves the ones after; again is nothing; an unknown one is refused', () => {
    const d = device()
    renewDevice(d, ticket(1), NOW, 9, 9)
    renewDevice(d, ticket(2), NOW, 9, 9)
    for (let i = 0; i < 2; i++) {
      assert.equal(useTicket(d, ticket(1).ticketId, NOW), true)
      assert.deepEqual(d.tickets, [ticket(1), ticket(2)])
      assert.deepEqual(d.denied.map((t) => t.ticketId), [ticket(0).ticketId])
    }
    assert.equal(useTicket(d, ticket(0).ticketId, NOW), false)
    assert.deepEqual(denyList([d], NOW).map((t) => t.ticketId), [ticket(0).ticketId])
    d.state = 'revoked'
    assert.deepEqual(denyList([d], NOW).map((t) => t.ticketId).sort(), [0, 1, 2].map((n) => ticket(n).ticketId))
    d.tickets = [ticket(2, NOW - 301)]
    assert.equal(pruneRegistry([d], NOW).length, 1, 'a revoked device stays while a ticket of its is still denied')
  })

  test('the ticket in use stays though expired; an unused one that expired leaves', () => {
    const d = device()
    d.tickets = [ticket(0, NOW - 400), ticket(1, NOW - 400), ticket(2)]
    renewDevice(d, ticket(3), NOW, 2, 9)
    assert.deepEqual(d.tickets.map((t) => t.ticketId), [0, 2, 3].map((n) => ticket(n).ticketId))
  })

  test('expired superseded tickets leave at the next renewal; a reused key is refused; past keys keep the newest', () => {
    const d = device()
    d.denied = [{ ticketId: hex(7, 16), exp: NOW - 301 }, { ticketId: hex(8, 16), exp: NOW - 100 }]
    renewDevice(d, ticket(1), NOW, 3, 2)
    assert.deepEqual(d.denied.map((t) => t.ticketId), [hex(8, 16)], 'the expired one went; within the skew stays')
    assert.deepEqual(d.tickets, [ticket(0), ticket(1)])
    assert.throws(() => renewDevice(d, ticket(1), NOW, 3, 2), /already used/)
    renewDevice(d, ticket(2), NOW, 3, 2)
    assert.deepEqual(d.usedKeyIds, [hex(1, 8), hex(2, 8)])
  })
})
