// The closed issues of a board (kanban column and list): the latest five, "Ver todos (N)" with "Últimos 7 dias" and "Arquivo" in
// blocks, "Reabrir", nothing recent, and no number while the pages loaded cannot say it.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { closedView, type ClosedInput } from '../../extensions/boards/closed-rules.ts'
import { createDoneBox } from '../../extensions/boards/renderer/done-box.ts'
import type { Summary } from '../../extensions/issues/schema.ts'
import { FakeElement, page } from './support/channel-dom.ts'

Object.assign(globalThis, { document: page })
Object.assign(page, { createElementNS: (_ns: string, tag: string) => new FakeElement(tag) })

const DAY = 86_400_000
const NOW = new Date(2026, 11, 22, 15).getTime()
const iso = (daysAgo: number): string => new Date(NOW - daysAgo * DAY).toISOString()
const sum = (n: number, closed: number, updated = closed): Summary => ({
  id: `i_${n}`, number: n, title: `Issue ${n}`, stage: 'closed', ownerName: 'Ana', tags: [], closedAt: iso(closed), updated: iso(updated),
} as unknown as Summary)
const many = (from: number, n: number, day: (i: number) => number): Summary[] => Array.from({ length: n }, (_, i) => sum(from + i, day(i)))
const view = (items: Summary[], o: Partial<ClosedInput> = {}) =>
  closedView({ items, loaded: items, total: items.length, narrowed: false, open: false, limit: 20, now: NOW, ...o })

describe('closedView', () => {
  test('the latest five by closedAt, the rest behind "Ver todos (N)"', () => {
    // A late comment moves `updated`, not the closing date.
    const items = [sum(99, 30, 0), ...many(0, 7, (i) => i * 0.5 + 0.1)]
    const v = view(items)
    assert.deepEqual(v.shown.map((s) => s.number), [0, 1, 2, 3, 4])
    assert.equal(v.total, 8)
    assert.equal(v.link, true)
    assert.equal(v.want, false)
  })

  test('open: the seven days, then the archive in blocks', () => {
    const items = [...many(0, 6, (i) => i * 0.5), ...many(10, 25, (i) => 8 + i)]
    const v = view(items, { open: true })
    assert.equal(v.recent.length, 6)
    assert.equal(v.older.length, 20)
    assert.equal(v.archivedTotal, 25)
    assert.equal(v.hasOlder, true)
    assert.equal(view(items, { open: true, limit: 40 }).hasOlder, false)
  })

  test('nothing recent but an archive', () => {
    const v = view(many(0, 3, (i) => 10 + i))
    assert.equal(v.noneRecent, true)
    assert.equal(v.shown.length, 0)
    assert.equal(v.link, true)
  })

  test('paged: the total is the daemon\'s; more is asked until the recent ones are all loaded', () => {
    const recent = many(0, 4, (i) => i)
    const short = view(recent, { total: 100 })
    assert.equal(short.want, true)
    assert.equal(short.total, 100)
    assert.equal(short.archivedTotal, undefined)
    assert.equal(short.noneRecent, false)
    const whole = view([...recent, sum(50, 9)], { total: 100 })
    assert.equal(whole.want, false)
    assert.equal(whole.archivedTotal, 96)
  })

  test('paged, open: an archived one closed before the oldest loaded change waits for its page', () => {
    const items = [sum(1, 1), sum(2, 9), sum(3, 40, 10)]
    const v = view(items, { total: 50, open: true })
    assert.deepEqual(v.older.map((s) => s.number), [2])
    assert.equal(v.want, true)
  })

  test('narrowed by a word or a desk: no number until the whole stage is loaded', () => {
    const items = many(0, 8, (i) => i * 0.2)
    const v = view(items, { total: 100, narrowed: true })
    assert.equal(v.total, undefined)
    assert.equal(v.want, true)
    assert.equal(view(items, { narrowed: true }).total, 8)
  })
})

describe('the closed box', () => {
  const read = (v: ReturnType<typeof view>) => {
    const box = createDoneBox()
    box.update(v, NOW)
    const el = box.element as unknown as FakeElement
    const seen = (s: string) => el.querySelectorAll(s).filter((e) => !e.hidden).map((e) => e.textContent)
    return { el, seen }
  }

  test('collapsed: only the link, with N', () => {
    const { seen } = read(view(many(0, 7, (i) => i * 0.5)))
    assert.deepEqual(seen('[data-act="done-all"]'), ['Ver todos (7)'])
    assert.equal(seen('.bd-dr').length, 0)
  })

  test('open: both sections, "Reabrir" on each row, "Mostrar só 5"', () => {
    const { seen } = read(view([...many(0, 2, (i) => i), ...many(10, 22, (i) => 8 + i)], { open: true }))
    assert.deepEqual(seen('[data-act="done-all"]'), ['Mostrar só 5'])
    assert.deepEqual(seen('.bd-done-sep'), ['Últimos 7 dias2', 'Arquivo22 com mais de 7 dias'])
    assert.equal(seen('[data-act="done-reopen"]').length, 22)
    assert.deepEqual(seen('[data-act="done-older"]'), ['Ver mais antigos (2)'])
  })

  test('nothing recent: the words and the link', () => {
    const { seen } = read(view(many(0, 3, (i) => 10 + i)))
    assert.deepEqual(seen('.bd-kz'), ['Nada nos últimos 7 dias'])
    assert.deepEqual(seen('[data-act="done-all"]'), ['Ver todos (3)'])
  })

  test('five or fewer, all recent: nothing to show', () => {
    assert.equal(read(view(many(0, 5, (i) => i))).el.hidden, true)
  })
})
