// The sessions of computer use (extensions/computer/sessions.ts), the lifecycle of app/shared/resource-life.ts for this
// resource: a run of actions by one agent that closes by the agent, by its run's end or after the idle window; delete moves
// it to the person's reserve (out of the agent's sight: ComputerSession and ComputerLog), restore brings it back, empty-now and
// expiry at 30 days (injected clock) take its lines and thumbnails off the disk. The journal's caps are covered in
// computer.control.test.ts.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { ComputerJournal, logFileOf, shotDirOf } from '../../extensions/computer/journal.ts'
import { ComputerSessions, parseSessions, SESSION_IDLE_MS, sessionAt, sessionsFileOf } from '../../extensions/computer/sessions.ts'
import { ComputerControl } from '../../extensions/computer/control.ts'
import { ComputerMcp, TOOLS, INSTRUCTIONS, type ToolResult } from '../../extensions/computer/server.ts'
import { DAY_MS } from '../../app/shared/resource-life.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome } from './daemon.helpers.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await removeHome(h) })
const home = (): string => { const h = tempHome(); homes.push(h); return h }
const MIN = 60_000
const THUMB = Buffer.from('fake-jpeg').toString('base64')

function rig(h = home()) {
  const k = { t: 1_800_000_000_000 }
  const now = () => k.t
  const journal = new ComputerJournal({ home: h, io: fsIo })
  const sessions = new ComputerSessions({ home: h, io: fsIo, now, retentionMs: () => 30 * DAY_MS, drop: (slot, ids) => journal.dropSessions(slot, ids) })
  const control = new ComputerControl({ now, nameOf: () => 'agente' })
  const mcp = new ComputerMcp({ executor: () => { throw new Error('no executor in this test') }, now, control, journal, sessions })
  return { h, k, journal, sessions, mcp }
}
const data = (r: ToolResult): Record<string, unknown> => JSON.parse(String(r.content.find(c => c.type === 'text')?.text ?? '{}'))
/** An action that needs no executor (the control's status is an action like any other for the record). */
const act = (t: ReturnType<typeof rig>, slot = 'A') => t.mcp.call(slot, 'ComputerControl', { action: 'status' })

describe('computer sessions: the rules', () => {
  test('active while acting; idle for the window it reads as closed at the end of the window', () => {
    const s = { id: 'cs-a-1', slotId: 'A', startedAt: 0, lastAt: 1000, actions: 3, state: 'active' as const }
    assert.equal(sessionAt(s, 1000 + SESSION_IDLE_MS - 1).state, 'active')
    assert.deepEqual(sessionAt(s, 1000 + SESSION_IDLE_MS + 5), { ...s, state: 'closed', closedAt: 1000 + SESSION_IDLE_MS, closedBy: 'idle' })
    assert.equal(SESSION_IDLE_MS, 5 * MIN)
    const busy = { ...s, lastAt: 60 * MIN - 1000 }
    assert.deepEqual(sessionAt(busy, 60 * MIN), { ...busy, state: 'closed', closedAt: 60 * MIN, closedBy: 'expired' }, 'the hour is the lease: past it, prazo vencido')
  })
  test('the file read back: only well-formed sessions', () => {
    const ok = { id: 'cs-abc-1', slotId: 'A', startedAt: 1, lastAt: 2, actions: 1, state: 'deleted', deletedAt: 3 }
    assert.deepEqual(parseSessions({ v: 1, items: [ok, { id: '../x', slotId: 'A', startedAt: 1, lastAt: 2 }, null, { ...ok, id: 'cs-abd-2', state: 'weird' }] }).map(s => [s.id, s.state]), [['cs-abc-1', 'deleted'], ['cs-abd-2', 'closed']])
    assert.deepEqual(parseSessions('junk'), [])
  })
  test('the tool tells when to close and when to delete', () => {
    const tool = TOOLS.find(t => t.name === 'ComputerSession')!
    assert.match(String(tool.description), /close the session if you or the person will look at what was done, or delete it if nobody needs it/)
    assert.match(INSTRUCTIONS, /ComputerSession/)
  })
})

describe('computer sessions: the lease', () => {
  test('lease with a reason holds past idle, logged; above the hour refused; one nudge, then prazo vencido', async () => {
    const t = rig()
    await act(t)
    const refused = await t.mcp.call('A', 'ComputerSession', { action: 'lease', minutes: 90, reason: 'instalador longo' })
    assert.equal(refused.isError, true, 'above the hour')
    const noReason = await t.mcp.call('A', 'ComputerSession', { action: 'lease', minutes: 30 })
    assert.equal(noReason.isError, true, 'a reason is required')
    const ok = data(await t.mcp.call('A', 'ComputerSession', { action: 'lease', minutes: 30, reason: 'instalador longo' }))
    assert.equal((ok.lease as { reason: string }).reason, 'instalador longo')
    t.k.t += 20 * MIN
    assert.ok(t.sessions.current('A'), 'the asked lease holds past the idle window')
    assert.equal(t.sessions.sweepLeases().length, 0)
    t.k.t += 5 * MIN
    const n = t.sessions.sweepLeases()
    assert.equal(n.length, 1, 'one nudge close to the deadline')
    assert.equal(n[0]!.slotId, 'A')
    assert.equal(t.sessions.sweepLeases().length, 0, 'once')
    t.k.t += 6 * MIN
    t.sessions.sweepLeases()
    const s = t.sessions.visibleOf('A')[0]!
    assert.equal(s.state, 'closed')
    assert.equal(s.closedBy, 'expired')
    assert.deepEqual(s.renewals?.map(r => r.reason), ['instalador longo'])
  })
})

describe('computer sessions: close, delete, restore, empty, expire', () => {
  test('a run of actions is one session; the agent closes it and still sees it; the next action starts another', async () => {
    const t = rig()
    await act(t); await act(t)
    const status = data(await t.mcp.call('A', 'ComputerSession', { action: 'status' }))
    const first = status.current as string
    assert.ok(first)
    assert.equal((status.sessions as unknown[]).length, 1)
    assert.equal(data(await t.mcp.call('A', 'ComputerSession', { action: 'close' })).closed, first)
    assert.equal((await t.mcp.call('A', 'ComputerSession', { action: 'close' })).isError, true, 'nothing active to close')
    await act(t)
    const again = data(await t.mcp.call('A', 'ComputerSession', { action: 'status' }))
    assert.notEqual(again.current, first)
    assert.deepEqual((again.sessions as { id: string; state: string }[]).map(s => s.state).sort(), ['active', 'closed'])
    const page = data(await t.mcp.call('A', 'ComputerLog', { session: first }))
    assert.equal((page.entries as unknown[]).length, 2, 'the closed session keeps its log')
    assert.deepEqual(t.sessions.counts(), { active: 1, closed: 1, reserved: 0 })
  })

  test('idle for the window: the next action opens a new session; the run\'s end closes the active one', async () => {
    const t = rig()
    await act(t)
    const a = t.sessions.current('A')!
    t.k.t += SESSION_IDLE_MS
    assert.equal(t.sessions.current('A'), undefined)
    await act(t)
    const b = t.sessions.current('A')!
    assert.notEqual(a, b)
    assert.equal(t.sessions.get(a)!.closedBy, 'idle')
    assert.equal(t.sessions.get(a)!.closedAt, t.k.t)
    t.sessions.slotEnded('A')
    assert.equal(t.sessions.get(b)!.closedBy, 'ended')
  })

  test('delete moves a session to the reserve: gone from ComputerSession and ComputerLog; another agent\'s is not its to delete', async () => {
    const t = rig()
    await act(t)
    const s = t.sessions.current('A')!
    await t.mcp.call('A', 'ComputerSession', { action: 'close' })
    await act(t)
    await act(t, 'B')
    assert.equal((await t.mcp.call('B', 'ComputerSession', { action: 'delete', session: s })).isError, true)
    assert.equal(data(await t.mcp.call('A', 'ComputerSession', { action: 'delete', session: s })).deleted, s)
    const status = data(await t.mcp.call('A', 'ComputerSession', { action: 'status' }))
    assert.ok(!(status.sessions as { id: string }[]).some(x => x.id === s))
    const page = data(await t.mcp.call('A', 'ComputerLog', {}))
    assert.ok(!(page.entries as { session?: string }[]).some(e => e.session === s), 'its lines left the agent\'s log')
    assert.equal((await t.mcp.call('A', 'ComputerLog', { session: s })).isError, true)
    assert.deepEqual(t.sessions.reserved().map(x => x.id), [s])
    assert.deepEqual(t.sessions.counts(), { active: 2, closed: 0, reserved: 1 })
    // The person still reads the whole log (the pad).
    assert.ok((await t.journal.read('A')).entries.some(e => e.session === s))
  })

  test('restore brings it back closed; empty-now removes its lines and thumbnails for good', async () => {
    const t = rig()
    await act(t)
    const s1 = t.sessions.current('A')!
    t.journal.record('A', { at: t.k.t, tool: 'ComputerScreenshot', args: {}, ok: true, result: '', ms: 1, control: 'agent', session: s1 }, [THUMB])
    await t.mcp.call('A', 'ComputerSession', { action: 'delete' })
    await act(t)
    const s2 = t.sessions.current('A')!
    await t.journal.flush()
    const shot = (await t.journal.read('A')).entries.find(e => e.shots)!.shots![0]!
    assert.ok(existsSync(`${shotDirOf(t.h, 'A')}/${shot}`))
    assert.equal(t.sessions.restore(s1), true)
    assert.equal(t.sessions.restore(s1), false)
    assert.equal(t.sessions.get(s1)!.state, 'closed')
    t.sessions.delete('A', s1)
    assert.deepEqual(await t.sessions.emptyReserved(), [s1])
    const left = readFileSync(logFileOf(t.h, 'A'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { session?: string })
    assert.ok(!left.some(e => e.session === s1) && left.some(e => e.session === s2), 'the other session\'s lines stay')
    assert.equal(existsSync(`${shotDirOf(t.h, 'A')}/${shot}`), false, 'its thumbnail went')
    assert.deepEqual(t.sessions.counts(), { active: 1, closed: 0, reserved: 0 })
  })

  test('expiry at 30 days (injected clock): closed and reserved alike, each from when it entered its state; on disk too', async () => {
    const t = rig()
    await act(t); await t.mcp.call('A', 'ComputerSession', { action: 'close' })
    const closed = t.sessions.visibleOf('A')[0]!.id
    await act(t)
    const late = t.sessions.current('A')!
    t.k.t += 10 * DAY_MS
    t.sessions.delete('A', late)
    t.k.t += 20 * DAY_MS - 1
    assert.deepEqual(await t.sessions.purge(), [])
    t.k.t += 1
    assert.deepEqual(await t.sessions.purge(), [closed])
    t.k.t += 10 * DAY_MS
    assert.deepEqual(await t.sessions.purge(), [late], 'deleted 10 days later: 10 days more')
    await t.journal.flush()
    const left = readFileSync(logFileOf(t.h, 'A'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { session?: string; tool: string })
    assert.ok(left.every(e => e.session === undefined && e.tool === 'ComputerSession'), 'only the session tool\'s own lines (they belong to no session) stay')
    await t.sessions.flush()
    assert.deepEqual(JSON.parse(readFileSync(sessionsFileOf(t.h), 'utf8')).items, [])
  })

  test('the file survives a restart; a session active then comes back closed', async () => {
    const h = home()
    const t = rig(h)
    await act(t)
    const s = t.sessions.current('A')!
    await t.sessions.flush()
    const again = rig(h)
    await again.sessions.load()
    assert.equal(again.sessions.get(s)!.state, 'closed')
    assert.equal(again.sessions.get(s)!.closedBy, 'ended')
  })
})
