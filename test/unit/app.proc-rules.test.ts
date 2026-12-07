// The Processes pad's pure rules (extensions/processes/proc-rules.ts): what asks for attention, the row's texts (the expiry
// of one stopped long ago), the actions and "⋯" items per state, the badge, the board of the in-use dialog, the ports view,
// the timeline.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ProcCard, ProcEvent, ProcState, UseView } from '../../src/daemon/procs.ts'
import {
  asksAttention, chipOf, commandLine, endedAtText, endedLine, EMPTY_TEXT, expiryText, fichaView, inUseDialog, markOf, memoryText, menuActions, othersUses,
  portRowView, portViews, procBadge, rowActions, rowMarkOf, runSeparator, timelineItem, untilText, whenLine, whenText,
} from '../../extensions/processes/proc-rules.ts'
import { clockTime } from '../../src/daemon/proc-texts.ts'
import { procAfarBadge } from '../../extensions/processes/proc-afar.ts'

const card = (name: string, extra: Partial<ProcCard> = {}): ProcCard => ({
  v: 1, name, command: 'node', args: ['server.mjs', '3000'], cwd: 'C:\\w', env: {}, ports: [], stopGraceMs: 5000, info: {},
  registeredBy: { kind: 'app' }, createdAt: '2026-11-11T10:00:00.000Z', ...extra,
})
const proc = (name: string, extra: Partial<ProcState> = {}): ProcState => ({ name, card: card(name), status: 'running', ...extra })
const NOW = Date.parse('2026-11-11T12:00:00.000Z')

test('afar: `{}` wears "visto de longe" (the record\'s word), absent wears nothing; no clock involved', () => {
  assert.equal(procAfarBadge(proc('web')), undefined)
  const b = procAfarBadge(proc('web', { afar: {} }))!
  assert.deepEqual([b.kind, b.text], ['watched', 'visto de longe'])
  assert.match(b.tip, /^O registro deste processo está sendo lido de longe/)
})

test('attention is an UNSEEN notice, not a state; seen, the ended process is just stopped', () => {
  assert.equal(asksAttention(proc('a', { status: 'exited', attention: true })), true)
  assert.equal(asksAttention(proc('a', { status: 'host-lost', attention: true })), true)
  for (const status of ['exited', 'failed', 'stopped'] as const) assert.equal(asksAttention(proc('a', { status })), false, status)
  assert.equal(asksAttention(proc('a', { status: 'running', attention: true })), false, 'a live process never asks')
  assert.deepEqual([markOf(proc('a')), markOf(proc('a', { status: 'stopping' })), markOf(proc('a', { status: 'exited', attention: true })), markOf(proc('a', { status: 'stopped' }))], ['live', 'live', 'warn', 'idle'])
  assert.match(EMPTY_TEXT, /^Nenhum processo\./)
  assert.equal(memoryText(1024), '1,0 GB')
})

test('the row dot: grey when it finished, red when it fell, the ⚠ only for an open problem; the line says how and when', () => {
  const at = new Date(2026, 10, 11, 9, 5).toISOString()
  const now = new Date(2026, 10, 11, 12, 0).getTime()
  const done = proc('a', { status: 'exited', attention: true, exit: { code: 0, at, cause: 'own' } })
  const fell = proc('a', { status: 'exited', attention: true, exit: { code: 2, at, cause: 'own' } })
  assert.deepEqual([rowMarkOf(done, false), rowMarkOf(fell, false), rowMarkOf(proc('a', { status: 'host-lost' }), false), rowMarkOf(proc('a', { status: 'stopped' }), false), rowMarkOf(proc('a'), false)], ['ended', 'crash', 'crash', 'idle', 'live'])
  assert.equal(rowMarkOf(done, true), 'warn', 'a real request')
  assert.equal(endedLine(done, now), 'terminou (0) às 09:05')
  assert.equal(endedLine(fell, now), 'caiu (2) às 09:05')
  assert.equal(endedLine(proc('a', { status: 'host-lost' }), now), 'caiu (host)')
  assert.equal(endedLine({ ...fell, exit: { code: 2, at: new Date(2026, 10, 10, 9, 5).toISOString(), cause: 'own' } }, now), 'caiu (2) ontem 09:05')
})

test('row texts: time since it runs, how it ended with time and code, ports as links only while they listen', () => {
  assert.equal(whenText(proc('a', { startedAt: '2026-11-11T10:00:00.000Z' }), NOW), 'rodando há 2 h')
  assert.equal(whenText(proc('a', { startedAt: '2026-11-11T11:59:50.000Z' }), NOW), 'rodando agora')
  assert.equal(whenText(proc('a', { status: 'stopping' }), NOW), 'parando…')
  const at = '2026-11-11T13:41:00.000Z'
  const hm = clockTime(at).slice(0, 5)
  assert.equal(whenText(proc('a', { status: 'exited', exit: { code: 1, at, cause: 'own' } }), Date.parse(at) + 60_000), `encerrou sozinho ${hm} (1)`)
  assert.equal(whenText(proc('a', { status: 'stopped', exit: { code: 0, at, cause: 'requested' } }), Date.parse(at) + 60_000), `parado ${hm}`)
  assert.equal(whenText(proc('a', { status: 'host-lost', exit: { at, cause: 'host' } }), Date.parse(at) + 60_000), `caiu com o anfitrião ${hm}`)
  assert.equal(whenText(proc('a', { status: 'failed', error: 'x' })), 'não subiu')
  assert.deepEqual(portViews(proc('a', { ports: [{ port: 3000, listening: true }, { port: 27015, listening: false }] })), [
    { port: 3000, listening: true, text: 'localhost:3000 ✓', url: 'http://localhost:3000' },
    { port: 27015, listening: false, text: ':27015' },
  ])
  assert.deepEqual(portViews(proc('a', { card: card('a', { ports: [8080] }) })), [{ port: 8080, listening: false, text: ':8080' }])
})

test('chips: the pane\'s current name when it exists (focusable), else the portrait; the person is "você"', () => {
  const by = { kind: 'agent' as const, slotId: 's1', name: 'kai-velho', agent: 'claude' }
  assert.deepEqual(chipOf(by, { name: 'kai' }), { text: 'kai', slotId: 's1', kind: 'claude', focusable: true, icon: 'agent' })
  assert.deepEqual(chipOf(by, undefined), { text: 'kai-velho', slotId: 's1', kind: 'claude', focusable: false, icon: 'agent' })
  assert.deepEqual(chipOf({ kind: 'app' }, undefined), { text: 'você', focusable: false, icon: 'person' })
  assert.deepEqual(chipOf({ kind: 'external', label: 'ci', user: 'guga' }, undefined), { text: 'ci', focusable: false, icon: 'outside' })
  assert.deepEqual(chipOf({ kind: 'external', user: 'guga' }, undefined), { text: 'guga', focusable: false, icon: 'outside' })
  const until = '2026-11-11T14:20:00.000Z'
  assert.equal(untilText({ by, until, purpose: 'e2e' }), `até ${clockTime(until).slice(0, 5)}`)
})

test('actions: live → watch, restart, stop; ended → watch, start; the "⋯" holds or lets go (closing is not an item of it)', () => {
  assert.deepEqual(rowActions({ status: 'running' }), ['output', 'restart', 'stop'])
  assert.deepEqual(rowActions({ status: 'stopping' }), ['output'])
  for (const status of ['stopped', 'exited', 'host-lost', 'failed'] as const) assert.deepEqual(rowActions({ status }), ['output', 'start'])
  assert.deepEqual(menuActions(proc('a')), ['copy-command', 'history', 'pane', 'hold'])
  const held: UseView = { by: { kind: 'app' }, until: '2026-11-11T14:20:00.000Z', purpose: 'segurado pela pessoa' }
  assert.deepEqual(menuActions(proc('a', { uses: [held] })), ['copy-command', 'history', 'pane', 'release'])
  assert.deepEqual(menuActions(proc('a', { status: 'stopped' })), ['copy-command', 'history', 'pane'])
  assert.equal(commandLine({ command: 'node', args: ['dir com espaco/s.mjs', '3000', 'a"b'] }), 'node "dir com espaco/s.mjs" 3000 "a\\"b"')
})

test('badge: requests in attention, else the running ones; nothing when none', () => {
  assert.equal(procBadge(0), undefined)
  assert.deepEqual(procBadge(2), { count: 2, attention: true, tooltip: '2 processos pedem atenção' })
  assert.equal(procBadge(1)!.tooltip, '1 processo pede atenção')
})

test('in-use dialog: the board says who, until when, what for; waiting is the default, now is destructive', () => {
  const uses: UseView[] = [{ by: { kind: 'external', label: 'kai', user: 'guga' }, until: '2026-11-11T14:20:00.000Z', purpose: 'e2e do checkout' }]
  const d = inUseDialog('web', 'restart', uses)
  assert.equal(d.title, 'web está em uso')
  assert.deepEqual(d.context?.lines, [`kai (guga) até ${clockTime(uses[0]!.until)}: e2e do checkout`])
  assert.equal(d.defaultChoice, 'wait')
  assert.deepEqual(d.choices.map(c => [c.id, c.label, c.tone]), [['wait', 'Esperar o uso acabar', 'safe'], ['force', 'Reiniciar agora', 'destructive']])
  assert.ok(d.cancelLabel)
  assert.equal(inUseDialog('web', 'stop', uses).choices[1]!.label, 'Parar agora')
  assert.deepEqual(othersUses({ uses: [...uses, { by: { kind: 'app' }, until: uses[0]!.until, purpose: 'x' }] }), uses)
})

test('ports view: who listens (tether\'s process by name or "fora do tether"), free ports declared by stopped ones', () => {
  assert.deepEqual(portRowView({ port: 3000, listening: true, owner: { proc: 'web', pid: 10 }, declaredBy: [{ name: 'web', status: 'running' }] }),
    { port: 3000, listening: true, proc: 'web', who: 'web', declared: 'declarada por web (rodando)' })
  assert.deepEqual(portRowView({ port: 5432, listening: true, owner: { pid: 99, exe: 'postgres.exe' }, outside: true }),
    { port: 5432, listening: true, who: 'fora do tether: postgres.exe, pid 99', declared: '' })
  assert.deepEqual(portRowView({ port: 27015, listening: false, declaredBy: [{ name: 'dota', status: 'stopped' }] }),
    { port: 27015, listening: false, who: 'livre', declared: 'declarada por dota (parado)' })
})

test('timeline: time with seconds, who (tether for the system), the CLI\'s phrase, the reason', () => {
  const e: ProcEvent = { v: 1, ts: '2026-11-11T13:41:05.000Z', kind: 'restart-requested', run: 2, by: { kind: 'app' }, reason: 'travou' }
  assert.deepEqual(timelineItem(e), { time: clockTime(e.ts), who: 'você (pelo app)', what: 'pediu o reinício (execução 2)', reason: 'travou' })
  const end: ProcEvent = { v: 1, ts: '2026-11-11T13:41:06.000Z', kind: 'ended', run: 2, code: 0, cause: 'requested' }
  assert.equal(timelineItem(end).who, 'Tether')
  assert.match(timelineItem(end).time, /^\d\d:\d\d:\d\d$/)
  assert.equal(runSeparator(3), '── execução 3 ──')
})

test('date: the clock time today, "ontem" yesterday, "há N dias" before (calendar days, pt-BR)', () => {
  const now = new Date(2026, 11, 4, 9, 30).getTime()
  const at = (d: number, h: number, m: number): string => new Date(2026, 11, d, h, m).toISOString()
  assert.equal(endedAtText(at(4, 0, 59), now), clockTime(at(4, 0, 59)).slice(0, 5))
  assert.equal(endedAtText(at(3, 23, 50), now), `ontem ${clockTime(at(3, 23, 50)).slice(0, 5)}`)
  assert.equal(endedAtText(at(2, 12, 0), now), 'há 2 dias')
  assert.equal(endedAtText(new Date(2026, 10, 16, 0, 59).toISOString(), now), 'há 18 dias')
  const ended = (status: ProcState['status'], when: string, code?: number): ProcState => proc('a', { status, exit: { at: when, cause: 'own', ...(code === undefined ? {} : { code }) } })
  assert.equal(whenText(ended('exited', new Date(2026, 10, 16, 0, 59).toISOString(), 1), now), 'encerrou sozinho há 18 dias (1)')
  assert.equal(whenText(ended('stopped', at(3, 23, 50)), now), `parado ontem ${clockTime(at(3, 23, 50)).slice(0, 5)}`)
  assert.equal(whenText(ended('exited', at(4, 8, 0), 0), now), `encerrou sozinho ${clockTime(at(4, 8, 0)).slice(0, 5)} (0)`)
})

test('stopped long ago: the row says when it expires (the retention counted from the end); recent, live, in use or waited for: nothing', () => {
  const ago = (days: number): string => new Date(NOW - days * 86_400_000).toISOString()
  const down = (name: string, days: number, extra: Partial<ProcState> = {}): ProcState => proc(name, { status: 'stopped', exit: { at: ago(days), cause: 'requested' }, ...extra })
  assert.equal(expiryText(down('a', 6), NOW, 30), '', 'down 6 days: not old yet')
  assert.equal(expiryText(down('a', 18), NOW, 30), 'expira em 12 dias')
  assert.equal(expiryText(down('a', 29), NOW, 30), 'expira amanhã')
  assert.equal(expiryText(down('a', 31), NOW, 30), 'expira hoje')
  assert.equal(expiryText(down('a', 18), NOW, 60), 'expira em 42 dias', 'the retention the person set')
  assert.equal(expiryText(proc('a', { exit: { at: ago(18), cause: 'requested' } }), NOW, 30), '', 'a live one never expires')
  const use: UseView = { by: { kind: 'agent', name: 'kai' }, until: new Date(NOW + 60_000).toISOString(), purpose: 'e2e' }
  assert.equal(expiryText(down('a', 18, { uses: [use] }), NOW, 30), '', 'someone uses it: tetherd keeps it')
  const waited = card('a', { wait: { who: 'kai', reason: 'e2e', at: ago(18) } })
  assert.equal(expiryText(down('a', 18, { card: waited }), NOW, 30), '', 'someone asked to wait: tetherd keeps it')
  assert.match(whenLine(down('a', 18), NOW, 30), /^parado há 18 dias · expira em 12 dias$/)
  assert.equal(whenLine(down('a', 2), NOW, 30), whenText(down('a', 2), NOW))
})

test('ficha: the row shows what it is for, who looks after it and the pending needs, compact; none, nothing', () => {
  assert.deepEqual(fichaView(proc('web')), {})
  const need = (who: string, what: string) => ({ who, what, at: '2026-12-05T10:00:00.000Z' })
  const f = fichaView(proc('web', { card: card('web', { purpose: 'servidor do atrium', owner: 'kai', needs: [need('ana', 'e2e do checkout')] }) }))
  assert.deepEqual(f, { purpose: 'servidor do atrium', owner: 'cuida: kai', needs: 'precisam: ana (e2e do checkout)', needsTip: 'ana: e2e do checkout' })
  const many = fichaView(proc('web', { card: card('web', { needs: [need('ana', 'a'), need('bia', 'b'), need('caio', 'c'), need('duda', 'd')] }) }))
  assert.equal(many.needs, 'precisam: ana (a), bia (b) +2')
  assert.equal(many.needsTip, 'ana: a\nbia: b\ncaio: c\nduda: d', 'the tooltip names them all')
  assert.equal(many.owner, undefined)
})
