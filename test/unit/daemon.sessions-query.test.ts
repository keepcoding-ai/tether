// The sessions query (src/daemon/sessions-query.ts), pure. Hand-written list of 40 slots with the expected ids written out,
// then a property check of 300 random queries over 500 random slots against a naive reference (filter all, sort, slice).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { SessionsIndex } from '../../src/daemon/sessions-index.ts'
import {
  GROUP_IDS, ORDER_IDS, VIEW_IDS, VIEW_LABEL, foldText, runQuery, termsOf,
  type GroupId, type OrderId, type QueryResult, type QuerySource, type SessionRow, type SessionsQuery, type ViewId,
} from '../../src/daemon/sessions-query.ts'
import {
  AGE_BUCKETS, CREATOR_BUCKETS, CREATOR_LABEL, SESSION_STATES, SESSION_STATE_LABEL, ageBucketOf, callReasonOf, creatorBucketOf, deskBucketOf, isLiveState,
  lastActivityOf, personTouchOf, sessionStateOf,
  type CreatorBucket, type SessionStateId,
} from '../../src/daemon/sessions-vocab.ts'

const NOW = new Date(2026, 10, 29, 15, 0).getTime()
const H = 3_600_000
const iso = (ms: number): string => new Date(ms).toISOString()

function sourceOf(slots: SlotState[]): QuerySource {
  const index = new SessionsIndex({ now: () => NOW })
  const map = new Map<string, SlotState>()
  for (const s of slots) { index.upsert(s); map.set(s.slotId, s) }
  return { index, slot: (id) => map.get(id), slots: () => map.values() }
}

// --- the 40 hand-written slots -------------------------------------------------------------------
// [id, mode, kind, desk, creator, name, conversation start, cwd, hours ago (last activity), memory MB, created hours ago]
// mode: cw calling-waiting, cd calling-done, w working, i idle, as asleep, su suspended, in interrupted, e ended
// desk: t Tether, a Atrium, g drawer, n no desk, u unknown. creator: p person, a agent, u unrecorded.
type Row = [string, string, string, string, string, string, string, string, number, number, number?]
const A = 'C:\\atrium'
const TABLE: Row[] = [
  ['s01', 'cw', 'claude', 't', 'p', 'Revisar PR', '', '', 1, 300, 3000],
  ['s02', 'cd', 'claude', 'a', 'a', '', 'Corrige o teste do relay', A, 2, 200],
  ['s03', 'w', 'claude', 't', 'p', 'Build do app', '', 'C:\\atrium\\workspace\\tether', 0.5, 440, 3500],
  ['s04', 'w', 'soul', 't', 'a', 'Soul indexer', '', A, 3, 500],
  ['s05', 'w', 'claude', 'n', 'p', '', 'ação rápida', A, 1, 400],
  ['s06', 'w', 'shell', 'a', 'p', '', '', A, 5, 50],
  ['s07', 'i', 'claude', 't', 'p', 'Ociosa um', '', A, 6, 130],
  ['s08', 'i', 'claude', 'n', 'u', '', 'nada a fazer', A, 30, 120],
  ['s09', 'i', 'codex', 'g', 'a', '', '', A, 10, 140],
  ['s10', 'i', 'soul', 'a', 'p', 'Atrium docs', '', A, 12, 150],
  ['s11', 'as', 'claude', 't', 'p', 'Dorminhoca', '', '', 50, 0],
  ['s12', 'as', 'soul', 'a', 'a', '', '', '', 80, 0],
  ['s13', 'su', 'claude', 't', 'p', 'Suspensa', '', '', 100, 0],
  ['s14', 'in', 'claude', 'n', 'u', '', '', '', 72, 0],
  ['s15', 'e', 'claude', 't', 'p', 'Café com açúcar', '', A, 48, 0],
  ['s16', 'e', 'claude', 't', 'p', '', 'Refatorar o módulo de áudio', 'C:\\atrium\\workspace\\tether', 72, 0, 4000],
  ['s17', 'e', 'shell', 'n', 'u', '', '', A, 96, 0],
  ['s18', 'e', 'codex', 'a', 'a', 'Codex lento', '', A, 120, 0],
  ['s19', 'e', 'soul', 'a', 'a', '', 'Pesquisa sobre SÃO PAULO', A, 130, 0],
  ['s20', 'e', 'claude', 't', 'p', 'Antiga um', '', A, 240, 0],
  ['s21', 'e', 'claude', 't', 'u', '', 'corrige o teste do relay', A, 264, 0],
  ['s22', 'e', 'shell', 'a', 'p', '', '', A, 300, 0],
  ['s23', 'e', 'claude', 'g', 'a', 'Gaveteira', '', A, 360, 0],
  ['s24', 'e', 'soul', 'n', 'u', '', '', A, 400, 0],
  ['s25', 'e', 'claude', 't', 'p', 'Antiga dois', '', A, 800, 0],
  ['s26', 'e', 'claude', 'a', 'p', '', 'limpar a pasta temporária', 'C:\\atrium\\.tmp', 900, 0],
  ['s27', 'e', 'shell', 't', 'u', '', '', A, 1000, 0],
  ['s28', 'e', 'codex', 'n', 'u', '', '', A, 1100, 0],
  ['s29', 'e', 'claude', 'u', 'p', 'Sem mapa', '', A, 1200, 0],
  ['s30', 'e', 'claude', 't', 'a', 'Agente fez', '', A, 1300, 0],
  ['s31', 'e', 'soul', 'a', 'p', '', '', A, 1400, 0],
  ['s32', 'e', 'claude', 't', 'p', 'Zeta', '', A, 1500, 0],
  ['s33', 'e', 'claude', 'a', 'a', 'Ágata', '', A, 1600, 0],
  ['s34', 'e', 'shell', 'g', 'u', '', '', A, 1700, 0],
  ['s35', 'e', 'claude', 'n', 'p', '', 'Sem nome nem mesa', A, 1800, 0],
  ['s36', 'e', 'claude', 't', 'p', 'Beta', '', A, 1900, 0],
  ['s37', 'e', 'codex', 'a', 'a', '', '', A, 2000, 0],
  ['s38', 'e', 'claude', 't', 'u', '', '', A, 2100, 0],
  ['s39', 'e', 'soul', 't', 'p', 'Último', '', A, 2150, 0],
  ['s40', 'e', 'claude', 'a', 'p', 'Quarenta', '', A, 2160, 0],
]

function slotOfRow(r: Row): SlotState {
  const [slotId, mode, kind, desk, creator, name, start, cwd, ago, mem, createdAgo] = r
  const at = NOW - ago * H
  const s: SlotState = { slotId, kind: kind as SlotState['kind'], cwd: cwd || A, status: 'running', createdAt: iso(NOW - (createdAgo ?? ago + 1) * H) }
  if (name) s.name = name
  if (start) s.conversationStart = start
  if (mode === 'cw' || mode === 'cd') { s.attention = mode === 'cw' ? 'waiting' : 'done'; s.idleSince = iso(at) }
  else if (mode === 'w') { s.turn = 'busy'; s.busySince = iso(at) }
  else if (mode === 'i') s.idleSince = iso(at)
  else if (mode === 'as') { s.status = 'exited'; s.want = 'asleep'; s.idleSince = iso(at) }
  else if (mode === 'su') { s.status = 'exited'; s.want = 'suspended'; s.idleSince = iso(at) }
  else if (mode === 'in') { s.status = 'exited'; s.want = 'run'; s.idleSince = iso(at) }
  else { s.status = 'exited'; s.want = 'ended'; s.endedAt = iso(at) }
  if (mem) s.memoryMB = mem
  if (creator === 'p') s.creator = { kind: 'person' }
  else if (creator === 'a') s.creator = { kind: 'agent', ext: 'cli' }
  if (desk === 't') s.desk = { id: 'd1', name: 'Tether' }
  else if (desk === 'a') s.desk = { id: 'd2', name: 'Atrium' }
  else if (desk === 'g') s.inDrawer = true
  else if (desk === 'n') s.noDesk = true
  return s
}

const HAND = TABLE.map(slotOfRow)
const hand = sourceOf(HAND)
const ids = (r: QueryResult): string[] => r.rows.map((x) => x.slotId)
const q = (query: SessionsQuery): QueryResult => runQuery(hand, { limit: 100, ...query }, NOW)
const range = (a: number, b: number): string[] => Array.from({ length: b - a + 1 }, (_, i) => `s${String(a + i).padStart(2, '0')}`)

// Activity order, most recent first, ties by id (s01/s05 and s14/s16 tie).
const BY_ACTIVITY = ['s03', 's01', 's05', 's02', 's04', 's06', 's07', 's09', 's10', 's08', 's15', 's11', 's14', 's16', 's12', 's17', 's13', 's18', 's19', ...range(20, 40)]

describe('sessions-query: the views', () => {
  test('the labels are the preview words', () => {
    assert.deepEqual(VIEW_LABEL, { now: 'Agora', calling: 'Chamam você', heavy: 'Pesando', asleep: 'Dormindo', ended: 'Encerradas', loose: 'Sem mesa', all: 'Todas', cleanup: 'Limpeza', archived: 'Arquivadas' })
    assert.deepEqual([...VIEW_IDS], ['now', 'calling', 'heavy', 'asleep', 'ended', 'loose', 'all', 'cleanup', 'archived'])
  })
  test('all: every session by last activity (the index path)', () => {
    const r = q({ view: 'all' })
    assert.equal(r.total, 40)
    assert.deepEqual(ids(r), BY_ACTIVITY)
  })
  test('now: the live ones', () => {
    assert.deepEqual(ids(q({ view: 'now' })), ['s03', 's01', 's05', 's02', 's04', 's06', 's07', 's09', 's10', 's08'])
  })
  test('calling: the two that call, by activity', () => {
    const r = q({ view: 'calling' })
    assert.deepEqual(ids(r), ['s01', 's02'])
    assert.deepEqual(r.rows.map((x) => x.reason), ['asked', 'finished'])
    assert.equal(r.total, hand.index.summary().byState.calling)
  })
  test('heavy: the live ones, heaviest first', () => {
    const r = q({ view: 'heavy' })
    assert.deepEqual(ids(r), ['s04', 's03', 's05', 's01', 's02', 's10', 's09', 's07', 's08', 's06'])
    assert.equal(r.memoryMB, 500 + 440 + 400 + 300 + 200 + 150 + 140 + 130 + 120 + 50)
  })
  test('asleep: Dormindo', () => assert.deepEqual(ids(q({ view: 'asleep' })), ['s11', 's12']))
  test('ended: Encerradas', () => assert.deepEqual(ids(q({ view: 'ended' })), range(15, 40)))
  test('loose: alive and in no desk', () => assert.deepEqual(ids(q({ view: 'loose' })), ['s05', 's08']))
  test('the unfiltered all and the calling view agree with the index summary', () => {
    const sum = hand.index.summary()
    assert.equal(q({ view: 'all' }).total, sum.total)
    assert.equal(q({ view: 'calling' }).total, sum.byState.calling)
    assert.equal(q({ view: 'now' }).total, sum.live)
    assert.equal(q({ view: 'all' }).memoryMB, sum.memoryMB)
  })
})

describe('sessions-query: filters', () => {
  test('state, alone', () => assert.deepEqual(ids(q({ filters: { state: ['working', 'idle'] } })), ['s03', 's05', 's04', 's06', 's07', 's09', 's10', 's08']))
  test('desk, alone (OR inside a facet)', () => {
    assert.deepEqual(ids(q({ filters: { desk: ['desk:d1'] } })), ['s03', 's01', 's04', 's07', 's15', 's11', 's16', 's13', 's20', 's21', 's25', 's27', 's30', 's32', 's36', 's38', 's39'])
    assert.deepEqual(ids(q({ filters: { desk: ['drawer', 'unknown'] } })), ['s09', 's23', 's29', 's34'])
  })
  test('creator, alone', () => {
    assert.deepEqual(ids(q({ filters: { creator: ['agent'] } })), ['s02', 's04', 's09', 's12', 's18', 's19', 's23', 's30', 's33', 's37'])
    assert.equal(q({ filters: { creator: ['unrecorded'] } }).total, 9)
  })
  test('kind, alone', () => {
    assert.deepEqual(ids(q({ filters: { kind: ['shell'] } })), ['s06', 's17', 's22', 's27', 's34'])
    assert.equal(q({ filters: { kind: ['codex', 'soul'] } }).total, 4 + 7)
  })
  test('age, alone', () => {
    assert.deepEqual(ids(q({ filters: { age: ['today'] } })), ['s03', 's01', 's05', 's02', 's04', 's06', 's07', 's09', 's10'])
    assert.deepEqual(ids(q({ filters: { age: ['month'] } })), range(20, 24))
    assert.equal(q({ filters: { age: ['older'] } }).total, 16)
  })
  test('an empty list is no filter', () => assert.equal(q({ filters: { state: [], desk: [] } }).total, 40))
  test('two combined: AND across facets', () => {
    assert.deepEqual(ids(q({ filters: { state: ['ended'], kind: ['shell'] } })), ['s17', 's22', 's27', 's34'])
    assert.deepEqual(ids(q({ filters: { desk: ['desk:d1'], creator: ['person'] } })), ['s03', 's01', 's07', 's15', 's11', 's16', 's13', 's20', 's25', 's32', 's36', 's39'])
  })
  test('a filter inside a view', () => {
    assert.deepEqual(ids(q({ view: 'now', filters: { kind: ['soul', 'codex'] } })), ['s04', 's09', 's10'])
    assert.deepEqual(ids(q({ view: 'calling', filters: { desk: ['desk:d2'] } })), ['s02'])
  })
})

describe('sessions-query: facet counts', () => {
  test('unfiltered: the whole list, as the index says', () => {
    const f = q({}).facets
    assert.deepEqual(f.byState, { calling: 2, working: 4, idle: 4, asleep: 2, suspended: 1, interrupted: 1, ended: 26 })
    assert.deepEqual(f.byCreator, { person: 21, agent: 10, unrecorded: 9 })
    assert.deepEqual(f.byKind, { claude: 24, soul: 7, shell: 5, codex: 4 })
    assert.deepEqual(f.byAge, { today: 9, week: 10, month: 5, older: 16 })
    assert.deepEqual(f.byDesk, [
      { key: 'desk:d1', name: 'Tether', count: 17 }, { key: 'desk:d2', name: 'Atrium', count: 12 },
      { key: 'drawer', count: 3 }, { key: 'none', count: 7 }, { key: 'unknown', count: 1 },
    ])
    assert.deepEqual(f, hand.index.facets()) // the scan and the index agree
    assert.deepEqual(runQuery(hand, { group: 'state', limit: 1 }, NOW).facets, hand.index.facets())
  })
  test('filtered: each facet counts given the OTHER facets, not its own', () => {
    const r = q({ filters: { desk: ['desk:d1'], creator: ['person'] } })
    assert.equal(r.total, 12)
    assert.deepEqual(r.facets.byState, { calling: 1, working: 1, idle: 1, asleep: 1, suspended: 1, interrupted: 0, ended: 7 })
    assert.deepEqual(r.facets.byDesk, [
      { key: 'desk:d1', name: 'Tether', count: 12 }, { key: 'desk:d2', name: 'Atrium', count: 6 },
      { key: 'none', count: 2 }, { key: 'unknown', count: 1 },
    ])
    assert.deepEqual(r.facets.byCreator, { person: 12, agent: 2, unrecorded: 3 })
    assert.deepEqual(r.facets.byKind, { claude: 11, soul: 1 })
    assert.deepEqual(r.facets.byAge, { today: 3, week: 4, month: 1, older: 4 })
  })
  test('the view and the text narrow every facet', () => {
    const r = q({ view: 'ended', text: 'relay' })
    assert.deepEqual(ids(r), ['s21'])
    assert.equal(r.facets.byState.ended, 1)
    assert.equal(r.facets.byState.calling, 0)
    assert.deepEqual(r.facets.byKind, { claude: 1 })
  })
})

describe('sessions-query: text', () => {
  test('case and accents are ignored, both ways', () => {
    assert.deepEqual(ids(q({ text: 'agata' })), ['s33'])
    assert.deepEqual(ids(q({ text: 'ÁGATA' })), ['s33'])
    assert.deepEqual(ids(q({ text: 'cafe acucar' })), ['s15'])
    assert.deepEqual(ids(q({ text: 'sao paulo' })), ['s19'])
    assert.deepEqual(ids(q({ text: 'modulo audio' })), ['s16'])
  })
  test('all terms must match, in any order', () => {
    assert.deepEqual(ids(q({ text: 'antiga' })), ['s20', 's25'])
    assert.deepEqual(ids(q({ text: 'dois antiga' })), ['s25'])
    assert.deepEqual(ids(q({ text: 'antiga zzzz' })), [])
  })
  test('an ended session is found, by name, conversation start, folder, desk name and agent kind', () => {
    assert.deepEqual(ids(q({ text: 'relay' })), ['s02', 's21'])
    assert.deepEqual(ids(q({ text: 'workspace' })), ['s03', 's16'])
    assert.deepEqual(ids(q({ text: 'tmp' })), ['s26'])
    assert.deepEqual(ids(q({ text: 'tether' })), ids(q({ filters: { desk: ['desk:d1'] } })))
    assert.deepEqual(ids(q({ text: 'codex' })), ['s09', 's18', 's28', 's37'])
    assert.deepEqual(ids(q({ text: 'atrium docs' })), ['s10'])
  })
  test('the text is never a pattern', () => {
    assert.deepEqual(ids(q({ text: '.*' })), [])
    assert.deepEqual(ids(q({ text: '(' })), [])
    assert.deepEqual(termsOf('  A  É b '), ['a', 'e', 'b'])
    assert.equal(foldText('SÃO'), 'sao')
  })
  test("the menu's search: limit 8 over everything, ended ones included", () => {
    const r = runQuery(hand, { text: 'claude', limit: 8 }, NOW)
    assert.equal(r.total, 24)
    assert.deepEqual(ids(r), ['s03', 's01', 's05', 's02', 's07', 's08', 's15', 's11'])
    assert.ok(ids(runQuery(hand, { text: 'relay', limit: 8 }, NOW)).includes('s21'))
  })
  test('text inside a view', () => assert.deepEqual(ids(q({ view: 'calling', text: 'relay' })), ['s02']))
})

describe('sessions-query: order', () => {
  test('activity (default, most recent first)', () => assert.deepEqual(ids(q({ order: 'activity' })), BY_ACTIVITY))
  test('activity ascending (a scan): the oldest first, ties still by id', () => {
    assert.deepEqual(ids(q({ order: 'activity', dir: 'asc' })).slice(0, 3), ['s40', 's39', 's38'])
    assert.deepEqual(ids(q({ order: 'activity', dir: 'asc' })).slice(-4), ['s02', 's01', 's05', 's03'])
  })
  test('name: accents folded, a name or else the conversation start, unnamed last by id', () => {
    assert.deepEqual(ids(q({ order: 'name' })), [
      's05', 's33', 's30', 's25', 's20', 's10', 's36', 's03', 's15', 's18', 's02', 's21', 's11', 's23', 's26', 's08', 's07', 's19',
      's40', 's16', 's01', 's29', 's35', 's04', 's13', 's39', 's32',
      's06', 's09', 's12', 's14', 's17', 's22', 's24', 's27', 's28', 's31', 's34', 's37', 's38',
    ])
  })
  test('created: newest first', () => {
    assert.deepEqual(ids(q({ order: 'created' })), [
      's05', 's02', 's04', 's06', 's07', 's09', 's10', 's08', 's15', 's11', 's14', 's12', 's17', 's13', 's18', 's19', ...range(20, 40), 's01', 's03', 's16',
    ])
  })
  test('state: the vocabulary order; reversed, the ties still go by id', () => {
    assert.deepEqual(ids(q({ order: 'state' })), range(1, 40))
    assert.deepEqual(ids(q({ order: 'state', dir: 'desc' })), [...range(15, 40), 's14', 's13', 's11', 's12', 's07', 's08', 's09', 's10', 's03', 's04', 's05', 's06', 's01', 's02'])
  })
  test('memory: heaviest first, the rest by id', () => {
    assert.deepEqual(ids(q({ order: 'memory' })), ['s04', 's03', 's05', 's01', 's02', 's10', 's09', 's07', 's08', 's06', ...range(11, 40)])
  })
})

describe('sessions-query: grouping', () => {
  test('by state: the vocabulary order, with counts and memory', () => {
    const r = q({ group: 'state' })
    assert.deepEqual(r.groups!.map((g) => [g.key, g.label, g.count]), [
      ['calling', 'Chama você', 2], ['working', 'Trabalhando', 4], ['idle', 'Ociosa', 4], ['asleep', 'Dormindo', 2],
      ['suspended', 'Suspensa', 1], ['interrupted', 'Interrompida', 1], ['ended', 'Encerrada', 26],
    ])
    assert.equal(r.groups![1]!.memoryMB, 440 + 500 + 400 + 50)
    assert.deepEqual(ids(r).slice(0, 7), ['s01', 's02', 's03', 's05', 's04', 's06', 's07'])
  })
  test('by creator: person, agent, unrecorded', () => {
    const r = q({ group: 'creator' })
    assert.deepEqual(r.groups!.map((g) => [g.key, g.label, g.count]), [['person', 'Você', 21], ['agent', 'Agente', 10], ['unrecorded', 'Não registrado', 9]])
    assert.deepEqual(ids(r).slice(0, 4), ['s03', 's01', 's05', 's06'])
  })
  test('by desk: the biggest first, labels from the desk name', () => {
    const r = q({ group: 'desk' })
    assert.deepEqual(r.groups!.map((g) => [g.key, g.label, g.count]), [
      ['desk:d1', 'Tether', 17], ['desk:d2', 'Atrium', 12], ['none', 'Sem mesa', 7], ['drawer', 'Gaveta', 3], ['unknown', 'Mesa desconhecida', 1],
    ])
    assert.deepEqual(ids(r).slice(0, 3), ['s03', 's01', 's04'])
    assert.equal(r.groups!.reduce((n, g) => n + g.count, 0), r.total)
  })
  test('no groups key without grouping', () => assert.equal('groups' in q({}), false))
  test('a group with a filter counts only the matches', () => {
    const r = q({ group: 'state', filters: { creator: ['agent'] } })
    assert.equal(r.groups!.reduce((n, g) => n + g.count, 0), 10)
  })
})

describe('sessions-query: paging', () => {
  const cases: [string, SessionsQuery][] = [
    ['the index path', { view: 'all' }],
    ['a scan, by name', { order: 'name' }],
    ['grouped by desk', { group: 'desk' }],
    ['a view with a filter', { view: 'ended', filters: { kind: ['claude'] } }],
  ]
  for (const [name, query] of cases) {
    test(`three consecutive pages cover the total exactly once: ${name}`, () => {
      const full = ids(runQuery(hand, { ...query, limit: 100 }, NOW))
      const total = runQuery(hand, { ...query, limit: 1 }, NOW).total
      assert.equal(full.length, total)
      const pages = [0, 14, 28].map((offset) => runQuery(hand, { ...query, offset, limit: 14 }, NOW))
      const all = pages.flatMap(ids)
      assert.equal(new Set(all).size, all.length)
      assert.deepEqual(all, full.slice(0, 42))
      assert.ok(pages.every((p) => p.total === total))
    })
  }
  test('a window past the end is empty; limit 0 returns the counts only', () => {
    assert.deepEqual(q({ offset: 40 }).rows, [])
    const r = q({ limit: 0 })
    assert.equal(r.rows.length, 0)
    assert.equal(r.total, 40)
  })
  test('a row is the small projection', () => {
    const row = q({ view: 'calling' }).rows[0]!
    assert.deepEqual(row, {
      slotId: 's01', name: 'Revisar PR', state: 'calling', reason: 'asked', deskKey: 'desk:d1', deskName: 'Tether', creator: 'person', kind: 'claude',
      createdAt: NOW - 3000 * H, activity: NOW - H, touch: NOW - 3000 * H, memoryMB: 300,
    })
    const ended = q({ view: 'ended' }).rows[0]!
    assert.equal(ended.endedAt, NOW - 48 * H)
    assert.equal(ended.memoryMB, undefined)
  })
})

// --- the property: 300 random queries over 500 random slots against a naive reference ----------------

function prng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32 }
}

const DESKS = [{ id: 'd1', name: 'Tether' }, { id: 'd2', name: 'Atrium' }, { id: 'd3', name: 'Soul' }]
const WORDS = ['relay', 'Café', 'módulo', 'teste', 'agente', 'build', 'Ágata', 'doc']

function randomSlot(r: () => number, id: string): SlotState {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const s: SlotState = { slotId: id, kind: pick(['claude', 'claude', 'soul', 'shell', 'codex']), cwd: pick(['/w/a', '/w/tether', 'C:\\x\\Área']), status: 'running' }
  const mode = pick(['idle', 'working', 'calling', 'asleep', 'suspended', 'interrupted', 'ended', 'ended', 'ended'])
  const ago = (maxDays: number): string => iso(NOW - Math.floor(r() * r() * maxDays * 24 * H))
  if (mode === 'working') s.turn = 'busy'
  if (mode === 'calling') s.attention = pick(['done', 'waiting'] as const)
  if (mode === 'asleep') { s.status = 'exited'; s.want = 'asleep' }
  if (mode === 'suspended') { s.status = 'exited'; s.want = 'suspended' }
  if (mode === 'interrupted') { s.status = pick(['exited', 'queued', 'error'] as const); s.want = 'run' }
  if (mode === 'ended') { s.status = pick(['exited', 'error'] as const); if (r() < 0.7) s.want = 'ended' }
  if (r() < 0.9) s.createdAt = ago(90)
  if (r() < 0.5) s.lastPersonInputAt = ago(60)
  if (r() < 0.5) s.idleSince = ago(5)
  if (r() < 0.3) s.busySince = ago(2)
  if (mode === 'ended' && r() < 0.8) s.endedAt = ago(90)
  if (r() < 0.7) s.creator = r() < 0.5 ? { kind: 'person' } : { kind: 'agent', ext: 'cli' }
  if (r() < 0.4) s.name = `${pick(WORDS)} ${Math.floor(r() * 20)}`
  if (r() < 0.2) s.title = `${pick(WORDS)} t${Math.floor(r() * 5)}`
  if (r() < 0.4) s.conversationStart = `${pick(WORDS)} ${pick(WORDS)} ${Math.floor(r() * 20)}`
  if (r() < 0.2) s.folder = pick(['/w/tether/src', 'C:\\x\\Ação'])
  if (r() < 0.6 && (mode === 'idle' || mode === 'working' || mode === 'calling')) s.memoryMB = Math.floor(100 + r() * 800)
  const d = pick(['desk', 'desk', 'drawer', 'none', 'unknown'])
  if (d === 'desk') s.desk = pick(DESKS)
  else if (d === 'drawer') s.inDrawer = true
  else if (d === 'none') s.noDesk = true
  return s
}

// The naive reference: everything is recomputed from the vocabulary's functions, nothing is shared with the implementation.
const norm = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const REF_ORDER_DIR: Record<OrderId, 1 | -1> = { activity: -1, name: 1, created: -1, state: 1, memory: -1 }
const REF_VIEW_ORDER: Record<ViewId, OrderId> = { now: 'activity', calling: 'activity', heavy: 'memory', asleep: 'activity', ended: 'activity', loose: 'activity', all: 'activity', cleanup: 'activity', archived: 'activity' }
// The reference models the working-set views; `cleanup` and `archived` have their own tests (daemon.archive.test.ts).
const REF_VIEWS = VIEW_IDS.filter((v) => v !== 'cleanup' && v !== 'archived')

function refRow(s: SlotState): SessionRow {
  const state = sessionStateOf(s)
  const row: SessionRow = { slotId: s.slotId, state, deskKey: deskBucketOf(s), creator: creatorBucketOf(s), kind: s.kind, activity: Math.min(lastActivityOf(s), NOW) }
  const name = s.name ?? s.title
  if (name) row.name = name
  if (s.conversationStart) row.start = s.conversationStart
  const reason = callReasonOf(s)
  if (reason) row.reason = reason
  if (s.desk) row.deskName = s.desk.name
  const created = s.createdAt ? Date.parse(s.createdAt) : 0
  if (created) row.createdAt = created
  const touch = personTouchOf(s)
  if (touch !== undefined) row.touch = touch
  if (isLiveState(state) && s.memoryMB !== undefined) row.memoryMB = s.memoryMB
  const ended = s.endedAt ? Date.parse(s.endedAt) : 0
  if (ended) row.endedAt = ended
  return row
}

type Facet = 'state' | 'desk' | 'creator' | 'kind' | 'age'
const FACETS: Facet[] = ['state', 'desk', 'creator', 'kind', 'age']

function reference(slots: SlotState[], query: SessionsQuery): QueryResult {
  const view = query.view ?? 'all'
  const order = query.order ?? REF_VIEW_ORDER[view]
  const sign = query.dir ? (query.dir === 'asc' ? 1 : -1) : REF_ORDER_DIR[order]
  const terms = norm(query.text ?? '').split(/\s+/).filter(Boolean)
  const rows = slots.map((s) => ({ s, row: refRow(s) }))
  const inView = rows.filter(({ s, row }) => {
    const live = isLiveState(row.state)
    const okView = view === 'all' || (view === 'now' || view === 'heavy' ? live : view === 'calling' ? row.state === 'calling' : view === 'asleep' ? row.state === 'asleep' : view === 'ended' ? row.state === 'ended' : live && row.deskKey === 'none')
    if (!okView) return false
    const hay = norm([s.name, s.title, s.conversationStart, s.cwd, s.folder, s.desk?.name, s.kind].filter(Boolean).join(' '))
    return terms.every((t) => hay.includes(t))
  })
  const value = (r: SessionRow, f: Facet): string => (f === 'state' ? r.state : f === 'desk' ? r.deskKey : f === 'creator' ? r.creator : f === 'kind' ? r.kind : ageBucketOf(r.activity, NOW))
  const allowed = (f: Facet): readonly string[] | undefined => query.filters?.[f] as readonly string[] | undefined
  const passes = (r: SessionRow, skip?: Facet): boolean => FACETS.every((f) => f === skip || !allowed(f)?.length || allowed(f)!.includes(value(r, f)))
  const matches = inView.filter(({ row }) => passes(row))

  const countBy = (f: Facet): Map<string, number> => {
    const m = new Map<string, number>()
    for (const { row } of inView) if (passes(row, f)) m.set(value(row, f), (m.get(value(row, f)) ?? 0) + 1)
    return m
  }
  const rec = <K extends string>(keys: readonly K[], m: Map<string, number>): Record<K, number> => Object.fromEntries(keys.map((k) => [k, m.get(k) ?? 0])) as Record<K, number>
  const deskNames = new Map<string, string>()
  for (const { row } of rows) if (row.deskName) deskNames.set(row.deskKey, row.deskName)
  const kindMap = countBy('kind')
  const facets = {
    byState: rec(SESSION_STATES, countBy('state')),
    byDesk: [...countBy('desk')].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, count]) => ({ key, ...(deskNames.has(key) ? { name: deskNames.get(key)! } : {}), count })),
    byCreator: rec(CREATOR_BUCKETS, countBy('creator')),
    byKind: Object.fromEntries(kindMap),
    byAge: rec(AGE_BUCKETS, countBy('age')),
  }

  const keyOf = (r: SessionRow, s: SlotState): number | string =>
    order === 'activity' ? r.activity : order === 'created' ? r.createdAt ?? 0 : order === 'memory' ? r.memoryMB ?? 0 : order === 'state' ? SESSION_STATES.indexOf(r.state) : norm(s.name ?? s.title ?? s.conversationStart ?? '')
  const groupKey = (r: SessionRow): string => (query.group === 'desk' ? r.deskKey : query.group === 'state' ? r.state : r.creator)
  const grouped = query.group && query.group !== 'none'
  const groupSizes = new Map<string, number>()
  if (grouped) for (const { row } of matches) groupSizes.set(groupKey(row), (groupSizes.get(groupKey(row)) ?? 0) + 1)
  const groupOrder = (k: string): number =>
    query.group === 'state' ? SESSION_STATES.indexOf(k as never) : query.group === 'creator' ? CREATOR_BUCKETS.indexOf(k as never) : 0
  const groupKeys = [...groupSizes.keys()].sort((a, b) => (query.group === 'desk' ? (groupSizes.get(b)! - groupSizes.get(a)!) || (a < b ? -1 : 1) : groupOrder(a) - groupOrder(b)))
  matches.sort((a, b) => {
    if (grouped) { const d = groupKeys.indexOf(groupKey(a.row)) - groupKeys.indexOf(groupKey(b.row)); if (d) return d }
    const x = keyOf(a.row, a.s)
    const y = keyOf(b.row, b.s)
    if (x !== y) {
      if (order === 'name') {
        if (x === '') return 1
        if (y === '') return -1
        return (x < y ? -1 : 1) * sign
      }
      return ((x as number) - (y as number)) * sign
    }
    return a.s.slotId < b.s.slotId ? -1 : a.s.slotId > b.s.slotId ? 1 : 0
  })
  const offset = query.offset ?? 0
  const limit = query.limit ?? 60
  const out: QueryResult = {
    total: matches.length,
    memoryMB: matches.reduce((n, { row }) => n + (isLiveState(row.state) ? row.memoryMB ?? 0 : 0), 0),
    facets,
    offset,
    limit,
    rows: matches.slice(offset, offset + limit).map((m) => m.row),
  }
  if (grouped) {
    const label = (k: string): string => (query.group === 'desk' ? (k === 'drawer' ? 'Gaveta' : k === 'none' ? 'Sem mesa' : deskNames.get(k) ?? 'Mesa desconhecida') : query.group === 'state' ? SESSION_STATE_LABEL[k as SessionStateId] : CREATOR_LABEL[k as CreatorBucket])
    out.groups = groupKeys.map((k) => {
      const members = matches.filter((m) => groupKey(m.row) === k)
      return { key: k, label: label(k), count: members.length, memoryMB: members.reduce((n, { row }) => n + (isLiveState(row.state) ? row.memoryMB ?? 0 : 0), 0) }
    })
  }
  return out
}

describe('sessions-query: property', () => {
  for (const seed of [7, 20261129]) {
    test(`100 random queries over 300 random slots equal the naive reference (seed ${seed})`, () => {
      const r = prng(seed)
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
      const subset = <T>(xs: readonly T[]): T[] => xs.filter(() => r() < 0.45)
      const slots = Array.from({ length: 300 }, (_, i) => randomSlot(r, `p${String(i).padStart(3, '0')}`))
      const src = sourceOf(slots)
      const summary = src.index.summary()
      assert.equal(runQuery(src, { view: 'all', limit: 1 }, NOW).total, summary.total)
      assert.equal(runQuery(src, { view: 'calling', limit: 1 }, NOW).total, summary.byState.calling)
      for (let i = 0; i < 100; i++) {
        const query: SessionsQuery = {
          view: pick(REF_VIEWS),
          offset: r() < 0.5 ? 0 : Math.floor(r() * 200),
          limit: pick([0, 1, 8, 25, 60, 120]),
        }
        const filters: NonNullable<SessionsQuery['filters']> = {}
        if (r() < 0.35) filters.state = subset(SESSION_STATES)
        if (r() < 0.35) filters.desk = subset(['desk:d1', 'desk:d2', 'desk:d3', 'drawer', 'none', 'unknown', 'desk:nope'])
        if (r() < 0.35) filters.creator = subset(CREATOR_BUCKETS)
        if (r() < 0.35) filters.kind = subset(['claude', 'soul', 'shell', 'codex'])
        if (r() < 0.35) filters.age = subset(AGE_BUCKETS)
        if (Object.keys(filters).length) query.filters = filters
        if (r() < 0.3) query.text = [pick(WORDS), r() < 0.4 ? pick(['claude', 'tether', 'área', 'AÇÃO', '1', 't2', 'soul']) : ''].join(' ')
        if (r() < 0.6) query.order = pick(ORDER_IDS)
        if (r() < 0.25) query.dir = pick(['asc', 'desc'] as const)
        if (r() < 0.4) query.group = pick(GROUP_IDS)
        const label = `seed ${seed}, query #${i}: ${JSON.stringify(query)}`
        let got: QueryResult
        try { got = runQuery(src, query, NOW) } catch (e) { assert.fail(`${label} threw ${String(e)}`) }
        const want = reference(slots, query)
        assert.deepStrictEqual(got.rows, want.rows, `${label}: rows`)
        assert.equal(got.total, want.total, `${label}: total`)
        assert.equal(got.memoryMB, want.memoryMB, `${label}: memory`)
        assert.deepStrictEqual(got.groups, want.groups, `${label}: groups`)
        assert.deepStrictEqual(got.facets, want.facets, `${label}: facets`)
        // The facet counts add up with the total: a filtered facet sums to it, an unfiltered one sums to it as well.
        const sum = (o: Record<string, number>): number => Object.values(o).reduce((a, b) => a + b, 0)
        const f = query.filters
        for (const [name, bucket, counts] of [
          ['state', f?.state, got.facets.byState], ['creator', f?.creator, got.facets.byCreator], ['kind', f?.kind, got.facets.byKind], ['age', f?.age, got.facets.byAge],
        ] as [string, readonly string[] | undefined, Record<string, number>][]) {
          const inside = bucket?.length ? bucket.reduce((n, k) => n + (counts[k] ?? 0), 0) : sum(counts)
          assert.equal(inside, got.total, `${label}: facet ${name} adds up`)
        }
        const deskInside = f?.desk?.length ? got.facets.byDesk.filter((d) => f.desk!.includes(d.key)).reduce((n, d) => n + d.count, 0) : got.facets.byDesk.reduce((n, d) => n + d.count, 0)
        assert.equal(deskInside, got.total, `${label}: facet desk adds up`)
        if (got.groups) assert.equal(got.groups.reduce((n, g) => n + g.count, 0), got.total, `${label}: groups add up`)
      }
    })
  }
})
