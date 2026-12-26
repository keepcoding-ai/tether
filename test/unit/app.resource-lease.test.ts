// The lease of agent resources (app/shared/resource-lease.ts): the defaults and ceilings per kind, asking and renewing with a
// reason, the deadline (absolute or after the last use), one nudge per deadline before it, the expiry, the owner gone, and the
// clock that costs only what is due.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  askLease, CLOSE_REASON_TEXT, deadlineOf, investigateText, LEASE_POLICY, LeaseClock, leaseStep, newLease, nudgeLeadOf, nudgeText, ownerGone, parseSpan, spanText, touchLease,
} from '../../app/shared/resource-lease.ts'

const MIN = 60_000
const H = 60 * MIN
const T0 = Date.UTC(2026, 11, 6, 12, 0, 0)

describe('resources: lease defaults', () => {
  test('tab: 30 min without use, ceiling 8 h', () => {
    const l = newLease('tab', T0)
    assert.equal(deadlineOf(l), T0 + 30 * MIN)
    assert.equal(deadlineOf(touchLease(l, T0 + 20 * MIN)), T0 + 50 * MIN, 'a use moves the window')
    assert.equal(LEASE_POLICY.tab.ceilingMs, 8 * H)
  })
  test('computer: control back after 5 min idle, 1 h on at most', () => {
    let l = newLease('computer', T0)
    assert.equal(deadlineOf(l), T0 + 5 * MIN)
    for (let t = 4; t < 60; t += 4) l = touchLease(l, T0 + t * MIN)
    assert.equal(deadlineOf(l), T0 + H, 'used without a stop: the hour is the end')
  })
  test('process: 4 h even running, ceiling 24 h; a use does not move it', () => {
    const l = newLease('process', T0)
    assert.equal(deadlineOf(touchLease(l, T0 + 3 * H)), T0 + 4 * H)
    assert.equal(LEASE_POLICY.process.ceilingMs, 24 * H)
  })
})

describe('resources: asking for a lease', () => {
  test('with a reason, up to the ceiling; each one logged; the window gives way to the asked deadline', () => {
    const a = askLease(newLease('tab', T0), 2 * H, '  login demorado\nno site ', T0 + MIN)
    assert.ok(a.ok)
    assert.equal(deadlineOf(a.lease), T0 + MIN + 2 * H)
    assert.equal(a.lease.idleMs, undefined)
    assert.equal(a.lease.reason, 'login demorado no site')
    const b = askLease(a.lease, 8 * H, 'teste longo', T0 + H)
    assert.ok(b.ok)
    assert.deepEqual(b.lease.renewals.map(r => r.reason), ['login demorado no site', 'teste longo'])
  })
  test('refused without a reason, above the ceiling, or with no span', () => {
    const l = newLease('process', T0)
    assert.match((askLease(l, H, '', T0) as { why: string }).why, /reason/)
    assert.match((askLease(l, 25 * H, 'build', T0) as { why: string }).why, /24 h/)
    assert.equal(askLease(l, 0, 'x', T0).ok, false)
    assert.match((askLease(newLease('computer', T0), 2 * H, 'x', T0) as { why: string }).why, /1 h/)
  })
  test('spans as agents write them', () => {
    assert.equal(parseSpan(45), 45 * MIN)
    assert.equal(parseSpan('2h'), 2 * H)
    assert.equal(parseSpan('1h30m'), 90 * MIN)
    assert.equal(parseSpan('90 min'), 90 * MIN)
    assert.equal(parseSpan('soon'), undefined)
    assert.equal(parseSpan(-1), undefined)
    assert.equal(spanText(90 * MIN), '1 h 30 min')
  })
})

describe('resources: nudge and expiry', () => {
  test('one nudge before the deadline, then the expiry', () => {
    const l = newLease('tab', T0)
    assert.equal(nudgeLeadOf(l), 6 * MIN)
    assert.equal(leaseStep(l, T0 + 23 * MIN).do, 'none')
    assert.deepEqual(leaseStep(l, T0 + 25 * MIN), { do: 'nudge', deadline: T0 + 30 * MIN })
    assert.equal(leaseStep({ ...l, nudgedFor: T0 + 30 * MIN }, T0 + 26 * MIN).do, 'none', 'once per deadline')
    assert.equal(leaseStep(l, T0 + 30 * MIN).do, 'expire')
    assert.equal(nudgeLeadOf(newLease('computer', T0)), MIN)
    assert.equal(leaseStep(newLease('computer', T0), T0 + 4.5 * MIN).do, 'none', 'the idle window of the computer is not nudged')
    let busy = newLease('computer', T0)
    for (let t = 4; t <= 56; t += 4) busy = touchLease(busy, T0 + t * MIN)
    assert.equal(leaseStep(busy, T0 + 53 * MIN).do, 'nudge', 'its hour is')
    const proc = newLease('process', T0)
    assert.equal(leaseStep(proc, T0 + 4 * H - 1).do, 'none', 'a process is not nudged: its deadline closes nothing')
    assert.equal(leaseStep(proc, T0 + 4 * H).do, 'expire')
  })
  test('the call to investigate a process: what is known, nothing stopped, the exact commands, within a notice', () => {
    const t = investigateText('web', { runningMs: 4 * H, quietMs: 230 * MIN, ownUse: false })
    assert.match(t, /web roda há 4 h e o prazo venceu; o tether não o parou\. O log não ganha linha há 3 h 50 min; ninguém declarou uso\. Investigue/)
    for (const c of ['tether proc logs web', 'tether proc lease web <tempo> --reason "…"', 'tether proc stop web --reason "…"']) assert.ok(t.includes(c), c)
    assert.match(investigateText('web', { runningMs: H, ownUse: true }), /Não sei há quanto tempo o log não ganha linha; só você declarou uso/)
    assert.match(investigateText('web', { runningMs: H, quietMs: 'empty', ownUse: false }), /O log não tem nenhuma linha/)
    const long = investigateText('x'.repeat(48), { runningMs: 230 * MIN, ownUse: false })
    assert.ok(long.indexOf('Sem resposta') < 500, 'with a name of 48 characters the commands still fit the 500 characters of a notice')
  })
  test('the nudge says when, how to renew, and what happens without an answer', () => {
    const t = nudgeText('a guia t2', T0 + 30 * MIN, 'WebLease')
    assert.match(t, /prazo vencido/)
    assert.match(t, /WebLease/)
  })
  test('the reasons of the closed view', () => {
    assert.deepEqual(Object.values(CLOSE_REASON_TEXT), ['fechou ao terminar', 'prazo vencido', 'você fechou', 'dono sumiu', 'caiu e o agente não religou'])
    assert.deepEqual(ownerGone(undefined), { close: 'gone' })
    assert.deepEqual(ownerGone('slot-b'), { pass: 'slot-b' })
  })
})

describe('resources: the lease clock', () => {
  test('nudges then expires; a use puts the key back without heap work; only what is due is looked at', () => {
    const c = new LeaseClock<string>()
    c.set('a', newLease('tab', T0))
    c.set('b', newLease('tab', T0))
    assert.deepEqual(c.sweep(T0 + 10 * MIN), { nudge: [], expire: [] })
    c.touch('b', T0 + 20 * MIN)
    const s1 = c.sweep(T0 + 25 * MIN)
    assert.deepEqual(s1.nudge.map(n => n.key), ['a'], 'b was used: it came up early and went back')
    assert.deepEqual(c.sweep(T0 + 26 * MIN).nudge, [], 'no second nudge')
    const s2 = c.sweep(T0 + 30 * MIN)
    assert.deepEqual(s2.expire.map(e => e.key), ['a'])
    assert.equal(c.size, 1)
    assert.deepEqual(c.sweep(T0 + 45 * MIN).nudge.map(n => n.key), ['b'])
    assert.deepEqual(c.sweep(T0 + 50 * MIN).expire.map(e => e.key), ['b'])
    assert.equal(c.size, 0)
  })
  test('a renewal after the nudge clears it and moves the deadline', () => {
    const c = new LeaseClock<string>()
    c.set('t', newLease('tab', T0))
    assert.equal(c.sweep(T0 + 25 * MIN).nudge.length, 1)
    const r = askLease(c.get('t')!, 2 * H, 'login demorado', T0 + 26 * MIN)
    assert.ok(r.ok)
    c.set('t', r.lease)
    assert.deepEqual(c.sweep(T0 + 31 * MIN), { nudge: [], expire: [] })
    assert.equal(c.sweep(T0 + 3 * H).expire.length, 1)
  })
  test('a process goes from nothing to its end: no nudge on the way', () => {
    const c = new LeaseClock<string>()
    c.set('p', newLease('process', T0))
    assert.deepEqual(c.sweep(T0 + 4 * H - MIN), { nudge: [], expire: [] })
    const s = c.sweep(T0 + 4 * H)
    assert.deepEqual([s.nudge.length, s.expire.map(e => e.key)], [0, ['p']])
  })
})
