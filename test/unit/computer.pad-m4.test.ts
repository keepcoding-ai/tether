// M4 of the management pads, Computador: the capture the record takes after every screen-changing action (small, kept with the
// session, with where the action aimed and what the capture covers), the replay in plain words (merged runs, the mark on the
// image, the speeds), the errors that left an agent stopped as requests, and "Agora" (the bar's context, the live card).
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DAY_MS } from '../../app/shared/resource-life.ts'
import { ComputerControl, type ComputerState } from '../../extensions/computer/control.ts'
import type { ScreenshotArgs, ScreenshotResult } from '../../extensions/computer/executor-protocol.ts'
import { ComputerJournal } from '../../extensions/computer/journal.ts'
import { barContext, liveCard } from '../../extensions/computer/pad-rules.ts'
import { AUTO_SETTLE_MS, AUTO_SHOT_SIDE, changesScreen, ComputerMcp, type ComputerExecutor } from '../../extensions/computer/server.ts'
import { groupRequests } from '../../app/renderer/resource-pad-rules.ts'
import {
  actionWords, COMPUTER_REQUEST_KINDS, itemWords, markOf, nextSpeed, nextStopAt, replayItems, resultWords, sessionLeaseText, STOPPED_AFTER_MS, stoppedRequests,
} from '../../extensions/computer/session-rules.ts'
import { type ComputerSession, ComputerSessions } from '../../extensions/computer/sessions.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { removeHome, tempHome } from './daemon.helpers.ts'

const homes: string[] = []
after(async () => { for (const h of homes) await removeHome(h) })

/** An executor that clicks and captures (a 2000 x 1000 screen at 100,50), counting captures. */
function fakeExecutor() {
  const shots: ScreenshotArgs[] = []
  let failClick = false
  const ex: ComputerExecutor = {
    call: (async (op: string, args: Record<string, unknown>) => {
      if (op === 'click') { if (failClick) throw new Error('janela sumiu'); return { x: args.x, y: args.y } }
      if (op === 'displays') return { monitors: [{ index: 0, primary: true, x: 100, y: 50, w: 2000, h: 1000, dpi: 96, scale: 1 }], virtual: { x: 100, y: 50, w: 2000, h: 1000 } }
      if (op === 'type') return { chars: String(args.text).length }
      if (op === 'cursor') return { x: 0, y: 0 }
      return {}
    }) as ComputerExecutor['call'],
    screenshot: async (args: ScreenshotArgs = {}): Promise<ScreenshotResult & { shotId: string }> => {
      shots.push(args)
      return {
        format: 'jpeg', mime: 'image/jpeg', width: 1000, height: 500, srcWidth: 2000, srcHeight: 1000, scale: 0.5, origin: { x: 100, y: 50 }, source: 'screen',
        pwOk: true, ref: shots.length, bytes: 3, captureMs: 1, totalMs: 1, base64: args.data === false ? null : 'QUJD', thumb: args.thumb ? 'QUJD' : null, shotId: `s${shots.length}`,
      }
    },
    toScreen: (_id: string, x: number, y: number) => ({ x: 100 + x * 2, y: 50 + y * 2 }),
    geometryOf: () => ({ origin: { x: 100, y: 50 }, srcWidth: 2000, srcHeight: 1000, width: 1000, height: 500 }),
  }
  return { ex, shots, failNext: () => { failClick = true } }
}

function rig() {
  const home = tempHome()
  homes.push(home)
  const journal = new ComputerJournal({ home, io: fsIo })
  const sessions = new ComputerSessions({ home, io: fsIo, retentionMs: () => 30 * DAY_MS, drop: (slot, ids, ranges) => journal.dropSessions(slot, ids, ranges) })
  const f = fakeExecutor()
  const slept: number[] = []
  const control = new ComputerControl({ sleep: async () => undefined })
  const mcp = new ComputerMcp({ executor: () => f.ex, journal, sessions, control, sleep: async ms => { slept.push(ms) } })
  return { ...f, journal, sessions, mcp, slept, control }
}

describe('computer pad M4: the capture after each screen-changing action', () => {
  test('a click takes one small capture for the record, with its point and what the capture covers', async () => {
    const t = rig()
    const r = await t.mcp.call('a1', 'ComputerClick', { x: 100, y: 200 })
    assert.equal(r.isError, undefined)
    assert.equal(t.shots.length, 1, 'one capture')
    assert.deepEqual(t.shots[0], { max: AUTO_SHOT_SIDE, quality: 50, data: false, thumb: AUTO_SHOT_SIDE, original: true }, 'small for the record, its native original beside it')
    assert.ok(t.slept.includes(AUTO_SETTLE_MS), 'the screen gets time to paint')
    assert.ok(!r.content.some(c => c.type === 'image'), 'the agent gets no image')
    const page = await t.journal.read('a1')
    const e = page.entries[0]!
    assert.equal(e.shots?.length, 1)
    // The point in screen pixels (the click converted from the default space: no screenshot before it).
    assert.deepEqual([e.point, e.frame, e.auto], [{ x: 232, y: 314 }, { x: 100, y: 50, w: 2000, h: 1000 }, true])
    assert.ok(markOf(e.point, e.frame), 'the replay can mark it')
    assert.equal(t.sessions.get(e.session!)?.lastShot, e.shots![0], 'the session\'s newest screen')
  })

  test('read-only tools capture nothing; the agent\'s own screenshot is not doubled', async () => {
    const t = rig()
    await t.mcp.call('a1', 'ComputerCursor', {})
    await t.mcp.call('a1', 'ComputerDisplays', {})
    assert.equal(t.shots.length, 0)
    await t.mcp.call('a1', 'ComputerScreenshot', {})
    assert.equal(t.shots.length, 1, 'only the agent\'s capture')
    const e = (await t.journal.read('a1')).entries[0]!
    assert.equal(e.auto, undefined)
    assert.deepEqual(e.frame, { x: 100, y: 50, w: 2000, h: 1000 })
  })

  test('a failed click is captured too, and the error stays on the session until the next action that works', async () => {
    const t = rig()
    t.failNext()
    const r = await t.mcp.call('a1', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(r.isError, true)
    assert.equal(t.shots.length, 1)
    const e = (await t.journal.read('a1')).entries[0]!
    assert.equal(e.ok, false)
    assert.ok(e.point)
    const s = t.sessions.get(e.session!)!
    assert.match(s.lastError ?? '', /janela sumiu/)
    await t.mcp.call('a1', 'ComputerType', { text: 'oi' })
    assert.equal(t.sessions.get(e.session!)!.lastError, undefined)
  })

  test('a refusal captures nothing; a batch with a click captures once at its end', async () => {
    const t = rig()
    t.control.pause()
    await t.mcp.call('a1', 'ComputerClick', { x: 1, y: 1 })
    assert.equal(t.shots.length, 0)
    t.control.resume()
    assert.equal(changesScreen('ComputerBatch', { actions: [{ action: 'cursor' }, { action: 'click', x: 1, y: 1 }] }), true)
    assert.equal(changesScreen('ComputerBatch', { actions: [{ action: 'cursor' }] }), false)
    await t.mcp.call('a1', 'ComputerBatch', { actions: [{ action: 'click', x: 5, y: 5 }, { action: 'type', text: 'a' }] })
    assert.equal(t.shots.length, 1)
  })
})

describe('computer pad M4: the replay in words', () => {
  const E = (tool: string, args: Record<string, unknown> = {}, ok = true, extra: Record<string, unknown> = {}) => ({ at: 0, tool, args, ok, result: ok ? '{"x":1}' : 'botão fora da tela', ms: 40, control: 'agent' as const, ...extra })

  test('actions in plain words, results without JSON', () => {
    assert.equal(actionWords(E('ComputerClick', { x: 1, y: 2, times: 2 })), 'Clicou duas vezes')
    assert.equal(actionWords(E('ComputerType', { text: 'ana@exemplo.com' })), 'Digitou "ana@exemplo.com"')
    assert.equal(actionWords(E('ComputerKey', { keys: 'ctrl+s' })), 'Apertou Ctrl+S')
    assert.equal(actionWords(E('ComputerScroll', { dy: 3 })), 'Rolou para baixo')
    assert.equal(actionWords(E('ComputerOpen', { target: 'notepad' })), 'Abriu "notepad"')
    assert.equal(resultWords(E('ComputerClick')), 'ok · 40 ms')
    assert.equal(resultWords(E('ComputerClick', {}, false)), 'falhou: botão fora da tela')
    assert.equal(resultWords({ ok: false, result: '{"done":[],"failed":{"index":0,"action":"click","error":"sem janela"}}', ms: 1 }), 'falhou: sem janela')
    assert.equal(resultWords({ ok: false, refused: 'paused', result: 'x', ms: 1 }), 'recusada: estava pausado')
  })

  test('a run of the same read-only action is one step; clicks never merge', () => {
    const list = [E('ComputerScreenshot'), E('ComputerScreenshot'), E('ComputerScreenshot'), E('ComputerClick'), E('ComputerClick'), E('ComputerScreenshot', {}, false), E('ComputerScreenshot')]
    const items = replayItems(list)
    assert.deepEqual(items, [{ first: 0, last: 2 }, { first: 3, last: 3 }, { first: 4, last: 4 }, { first: 5, last: 5 }, { first: 6, last: 6 }])
    assert.equal(itemWords(items[0]!, list), '3 capturas da tela')
    assert.equal(itemWords(items[1]!, list), 'Clicou')
  })

  test('the mark: the point placed on the capture\'s rectangle, in percent; none outside it', () => {
    assert.deepEqual(markOf({ x: 300, y: 450 }, { x: 100, y: 50, w: 2000, h: 1000 }), { left: 10, top: 40 })
    assert.equal(markOf({ x: 50, y: 450 }, { x: 100, y: 50, w: 2000, h: 1000 }), undefined)
    assert.equal(markOf(undefined, { x: 0, y: 0, w: 1, h: 1 }), undefined)
    assert.deepEqual([nextSpeed(1), nextSpeed(2), nextSpeed(4)], [2, 4, 1])
  })
})

describe('computer pad M4: the list, the requests and "Agora"', () => {
  const T = 1_800_000_000_000
  const S = (id: string, slotId: string, o: Partial<ComputerSession>): ComputerSession => ({ id, slotId, startedAt: T - 600_000, lastAt: T - 120_000, actions: 3, state: 'active', ...o })

  test('an error that left an agent stopped is a request; the same error of two agents is one row', () => {
    const list = [
      S('cs-a-1', 'a', { lastError: 'botão fora da tela' }),
      S('cs-b-1', 'b', { lastError: 'Botão fora da tela', state: 'closed', closedBy: 'idle' }),
      S('cs-c-1', 'c', { lastError: 'outra', lastAt: T - 10_000 }),
      S('cs-d-1', 'd', { lastError: 'fechou', state: 'closed', closedBy: 'agent' }),
      S('cs-e-1', 'e', {}),
    ]
    const reqs = stoppedRequests(list, T, new Set())
    assert.deepEqual(reqs.map(r => r.owner), ['a', 'b'], 'stopped a minute after the error, or closed on it; not the one that closed itself')
    const groups = groupRequests(reqs, COMPUTER_REQUEST_KINDS)
    assert.equal(groups.length, 1)
    assert.equal(groups[0]!.rows.length, 1, 'merged by the error')
    assert.deepEqual(groups[0]!.rows[0]!.owners, ['a', 'b'])
    assert.equal(stoppedRequests(list, T, new Set(['cs-a-1'])).length, 1, 'seen: gone')
    assert.equal(nextStopAt(list, T, new Set()), T - 10_000 + STOPPED_AFTER_MS)
  })

  test('the lease in the row of an open session', () => {
    assert.equal(sessionLeaseText({ state: 'active' }), 'devolve o controle após 5 min parado')
    assert.match(sessionLeaseText({ state: 'active', leaseUntil: T, renewals: [{ at: 1, until: 2, reason: 'a' }, { at: 3, until: 4, reason: 'b' }] }), /^até \d\d:\d\d · prorrogada 1×$/)
    assert.equal(sessionLeaseText({ state: 'closed' }), '')
  })

  test('the bar\'s context, and the card only while an agent holds the mouse', () => {
    const base: ComputerState = { control: 'agent', pausedAt: null, person: { active: false, at: null, hook: null }, turn: null, now: T }
    assert.equal(barContext(base, T, T), 'ninguém usando')
    assert.equal(liveCard(base, T, T, {}), undefined)
    const held: ComputerState = { ...base, turn: { slotId: 'a', name: 'knot-m7', since: T - 130_000, until: T + 3000 } }
    assert.equal(barContext(held, T, T), 'knot-m7 usando')
    const card = liveCard(held, T, T, { tool: 'ComputerClick', shortcut: 'Ctrl+Alt+Esc' })!
    assert.equal(card.title, 'knot-m7 está usando o mouse e o teclado')
    assert.equal(card.detail, 'há 2 min · clicando · Ctrl+Alt+Esc para tudo')
    assert.equal(barContext({ ...base, control: 'paused' }, T, T), 'pausado')
    assert.equal(liveCard({ ...held, control: 'paused' }, T, T, {}), undefined)
    assert.equal(barContext(null, T, T), 'sem conexão')
  })
})
