// The "Falhas" screen's rules (extensions/faults-screen/faults-rules.ts), its mask (app/shared/fault-report.ts) and its
// place in the ≡ menu.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coreMenuRegistry, menuItemOf } from '../../app/renderer/app-menu.ts'
import { faultReport, faultSeen } from '../../app/shared/fault-report.ts'
import type { FaultHandResult } from '../../app/shared/fault-hand.ts'
import { MenuId, flatItems } from '../../app/shared/vscode-menu-registry.ts'
import { createHander, faultRow, maskedParts, whenLabel } from '../../extensions/faults-screen/faults-rules.ts'
import { manifest } from '../../extensions/faults-screen/manifest.ts'
import { manifest as perf } from '../../extensions/perf-screen/manifest.ts'
import type { Fault } from '../../src/core/faults.ts'

const fault: Fault = {
  sig: 's', kind: 'error', source: 'ext:sync', count: 3, first: '2026-12-22T10:00:00Z', last: '2026-12-22T10:05:00Z',
  message: '\n401 token=[redacted] <b>x</b>\u202e', stack: 'Error: x\n    at push (~/[redacted]/a.ts:1:1)\n    at run (b.ts:2:2)',
}

test('list, detail and report show the same mask and never the stored one', () => {
  const row = faultRow(fault, new Map([['sync', 'Sincronização']]), Date.parse(fault.last) + 180_000)
  assert.deepEqual(row, { sig: 's', title: '401 token=[removido] <b>x</b>', detail: 'at push (~/[removido]/a.ts:1:1)', source: 'Extensão Sincronização', count: 3, last: 'há 3 min' })
  const report = faultReport(fault)
  assert.ok(report.includes('token=[removido]') && !report.includes('[redacted]'))
  const parts = maskedParts(report)
  assert.equal(parts.map(p => p.text).join(''), report)
  assert.equal(parts.filter(p => p.masked).length, 2)
})

test('the time of the last occurrence', () => {
  const now = new Date(2026, 11, 22, 14, 0).getTime()
  const at = (d: number, h: number, m: number): string => new Date(2026, 11, d, h, m).toISOString()
  assert.deepEqual([at(22, 14, 0), at(22, 13, 35), at(22, 9, 12), at(21, 18, 40), at(18, 11, 5), 'nope'].map(i => whenLabel(i, now)),
    ['agora', 'há 25 min', 'hoje, 09:12', 'ontem, 18:40', '18/12, 11:05', '?'])
})

function hander(result: FaultHandResult | Error, confirmed = true) {
  const sent: unknown[] = []
  const send = createHander({
    confirm: async () => confirmed,
    hand: async (sig, target, seen) => { sent.push([sig, target, seen]); if (result instanceof Error) throw result; return result },
  })
  return { sent, send: () => send(fault, { slotId: 'a' }, 'Nina') }
}

test('a double click sends once, and a later request sends again', async () => {
  const h = hander({ ok: true, slotId: 'a', state: 'sent' })
  const [first, second] = await Promise.all([h.send(), h.send()])
  assert.deepEqual([first, second.kind, h.sent.length], [{ kind: 'delivered', slotId: 'a', notice: 'Relato enviado para Nina' }, 'ignored', 1])
  await h.send()
  assert.equal(h.sent.length, 2)
})

test('the window names the report it showed and sends none of its text', async () => {
  const h = hander({ ok: true, slotId: 'a', state: 'sent' })
  await h.send()
  assert.deepEqual(h.sent, [['s', { slotId: 'a' }, await faultSeen(fault)]])
  assert.deepEqual(Object.keys(await faultSeen(fault)).sort(), ['count', 'digest', 'first', 'last'])
})

test('nothing is sent without the confirmation', async () => {
  const h = hander({ ok: true, slotId: 'a', state: 'sent' }, false)
  assert.equal((await h.send()).kind, 'ignored')
  assert.equal(h.sent.length, 0)
})

test('queued reads differently from sent, and a failure keeps its message', async () => {
  const queued = await hander({ ok: true, slotId: 'a', state: 'queued' }).send()
  assert.ok(queued.kind === 'delivered' && queued.notice.includes('na fila'))
  assert.deepEqual(await hander({ ok: false, message: 'Nada foi enviado.' }).send(), { kind: 'failed', message: 'Nada foi enviado.' })
  assert.deepEqual(await hander(new Error('caiu')).send(), { kind: 'failed', message: 'caiu' })
})

test('Falhas sits in Ferramentas between Desempenho and Extensões', () => {
  const registry = coreMenuRegistry()
  for (const m of [perf, manifest]) for (const item of m.contributes!.menus!.app!) registry.appendMenuItem(MenuId.App, menuItemOf(item))
  const tools = flatItems(registry.build(MenuId.App)).filter(i => i.group === 'tools').map(i => i.command)
  assert.equal(tools.indexOf('faults.show'), tools.indexOf('perf.show') + 1)
  assert.equal(tools.indexOf('extensions.show'), tools.indexOf('faults.show') + 1)
})
