import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  ACTIVITY_COLLECTION, EFFORTS_COLLECTION, exportEfforts, importEfforts, LABELS_COLLECTION, mergeDecisions, mergeEffort, PENDING_DESK, unionActivity,
  type EffortsImportCtx, type EffortsWork, type EffortWork,
} from '../../src/core/sync/codecs/efforts.ts'
import { createSyncEngine } from '../../src/core/sync/engine.ts'
import type { ActivityEntry, Decision, Effort, Label } from '../../extensions/efforts/rules.ts'

const T = (n: number): string => `2026-11-29T10:00:0${n}.000Z`
const posix = { platform: 'linux' as const, homedir: '/h' }

const eff = (id: string, over: Partial<Effort> = {}): Effort => ({
  id, title: 'T', status: 'queued', owner: '', ownerName: '', labels: [], created: T(0), createdBy: 'user', createdByName: 'Guga', updated: T(0), updatedBy: 'user', updatedByName: 'Guga', ...over,
})
const change = (at: string, field: string, to?: string, byName = 'Guga'): ActivityEntry => ({ at, by: 'user', byName, kind: 'change', field, ...(to ? { to } : {}) })
const work = (id: string, over: Partial<EffortWork> = {}, e: Partial<Effort> = {}): EffortWork => ({
  effort: eff(id, e), body: 'body', decisions: [], activity: [change(T(0), 'created', 'T')], attachments: [], ...over,
})
const ctx = (over: Partial<EffortsImportCtx> = {}): EffortsImportCtx => ({ ids: { 'desk-1': 'u1' }, map: { proj: '/m/proj' }, knownLabels: new Set(), keepLabels: new Set(), ...over })
const dec = (id: string, question: string, askedAt: string, over: Partial<Decision> = {}): Decision => ({ id, question, askedBy: 'user', askedByName: 'Guga', askedAt, ...over })
const label = (id: string, text: string): Label => ({ id, text, fg: '#000000', bg: '#ffffff' })

describe('efforts codec: export', () => {
  test('one entity per effort, activity apart, desk as uid, no machine path, manifest kept from the folder', () => {
    const w: EffortsWork = {
      efforts: {
        e_1: work('e_1', { attachments: [{ name: 'b.png', size: 2, sha256: 'bb' }] }, {
          desk: 'desk-1', code: [{ repo: { place: 'proj', rel: 'app' }, branch: 'feat/x' }], owner: 'slot-1', ownerName: 'Prima',
        }),
        e_2: work('e_2', { activity: [] }, { desk: 'desk-9' }), // a desk only this machine has: no desk on the wire
        e_3: work('e_3', {}, { extra: { [PENDING_DESK]: 'u7' } }),
      },
      labels: [label('l_1', 'urgente')],
    }
    const r = exportEfforts(w, { 'desk-1': 'u1' }, { e_1: [{ name: 'a.png', size: 1, sha256: 'aa' }] })
    const e1 = r.entities[EFFORTS_COLLECTION]!.e_1 as Record<string, unknown>
    assert.equal(e1.desk, 'u1')
    assert.deepEqual(e1.attachments, [{ name: 'a.png', size: 1, sha256: 'aa' }, { name: 'b.png', size: 2, sha256: 'bb' }])
    assert.equal((r.entities[EFFORTS_COLLECTION]!.e_2 as Record<string, unknown>).desk, undefined)
    assert.equal((r.entities[EFFORTS_COLLECTION]!.e_3 as Record<string, unknown>).desk, 'u7', 'a pending desk goes out as it came')
    assert.equal((r.entities[EFFORTS_COLLECTION]!.e_3 as Record<string, unknown>).extra, undefined)
    assert.deepEqual(Object.keys(r.entities[ACTIVITY_COLLECTION]!), ['e_1', 'e_3'])
    assert.deepEqual(Object.keys(r.entities[LABELS_COLLECTION]!), ['l_1'])
    assert.doesNotMatch(JSON.stringify(r.entities), /\/m\/|[A-Za-z]:[\\/]/)
  })

  test('an id the folder would refuse stays here', () => {
    const r = exportEfforts({ efforts: { 'E 1': work('E 1') }, labels: [label('L1', 'x')] }, {})
    assert.deepEqual(r.skipped.sort(), ['effort-labels/L1', 'efforts/E 1'])
  })
})

describe('efforts codec: import', () => {
  const sent = (w: EffortsWork, ids = { 'desk-9': 'u1' }, inherit = {}): Record<string, Record<string, unknown>> => exportEfforts(w, ids, inherit).entities

  test('an effort that arrives gets its desk back, an unknown desk waits, an unmapped place is reported', () => {
    const entities = sent({ efforts: {
      e_1: work('e_1', {}, { desk: 'desk-9', code: [{ repo: { place: 'proj', rel: 'app' }, branch: 'b' }, { repo: { place: 'far', rel: 'x' }, branch: 'b' }] }),
      e_2: work('e_2', {}, { desk: 'desk-9' }),
    }, labels: [] })
    entities[EFFORTS_COLLECTION]!.e_2 = { ...(entities[EFFORTS_COLLECTION]!.e_2 as object), desk: 'u-elsewhere' }
    const r = importEfforts(entities, { efforts: {}, labels: [] }, ctx(), posix)
    assert.equal(r.efforts.e_1!.effort.desk, 'desk-1')
    assert.equal(r.efforts.e_2!.effort.desk, undefined)
    assert.deepEqual(r.efforts.e_2!.effort.extra, { [PENDING_DESK]: 'u-elsewhere' })
    assert.deepEqual(r.unmappedPlaces, ['far'])
    assert.deepEqual(r.reexport, [], 'a new effort needs no resend')
    // and it goes back out exactly as it came
    const again = exportEfforts({ efforts: r.efforts, labels: [] }, { 'desk-1': 'u1' }).entities
    assert.deepEqual(again[EFFORTS_COLLECTION]!.e_2, entities[EFFORTS_COLLECTION]!.e_2)
    assert.deepEqual(again[EFFORTS_COLLECTION]!.e_1, entities[EFFORTS_COLLECTION]!.e_1)
  })

  test('a malformed entity is skipped and the others still arrive', () => {
    const entities = sent({ efforts: { e_1: work('e_1'), e_2: work('e_2') }, labels: [] })
    entities[EFFORTS_COLLECTION]!.e_1 = { id: 'e_1', title: 3 }
    entities[LABELS_COLLECTION] = { l_x: { id: 'other' } }
    const r = importEfforts(entities, { efforts: {}, labels: [] }, ctx(), posix)
    assert.deepEqual(r.skipped.sort(), ['effort-labels/l_x', 'efforts/e_1'])
    assert.deepEqual(Object.keys(r.efforts), ['e_2'])
  })

  test('an identical effort is not a change', () => {
    const w: EffortsWork = { efforts: { e_1: work('e_1') }, labels: [label('l_1', 'a')] }
    const r = importEfforts(sent(w), w, ctx(), posix)
    assert.deepEqual(r, { efforts: {}, reexport: [], bodyConflicts: [], unmappedPlaces: [], skipped: [] })
  })

  test('labels: the folder wins, a known one gone from the folder is deleted, a new local one stays, an edited one is kept and resent', () => {
    const entities = sent({ efforts: {}, labels: [label('l_a', 'remote-a'), label('l_c', 'remote-c'), label('l_n', 'new')] })
    const mine = [label('l_a', 'mine-a'), label('l_b', 'known-gone'), label('l_c', 'mine-c'), label('l_d', 'born-here')]
    const r = importEfforts(entities, { efforts: {}, labels: mine }, ctx({ knownLabels: new Set(['l_a', 'l_b', 'l_c']), keepLabels: new Set(['l_c']) }), posix)
    assert.deepEqual(r.labels?.map((l) => [l.id, l.text]), [['l_a', 'remote-a'], ['l_c', 'mine-c'], ['l_d', 'born-here'], ['l_n', 'new']])
    assert.deepEqual(r.reexport, ['effort-labels/l_c'])
  })
})

describe('efforts codec: merge', () => {
  test('each field goes to the side with the newest entry for it; the activity is the union, once', () => {
    const base = [change(T(0), 'created', 'T')]
    const local = work('e_1', { activity: [...base, change(T(3), 'title', 'B title')] }, { title: 'B title', status: 'queued', updated: T(3) })
    const incoming = work('e_1', { activity: [...base, change(T(2), 'status', 'doing'), change(T(4), 'title', 'A title')] }, { title: 'A title', status: 'doing', updated: T(4) })
    const m = mergeEffort(local, incoming).work
    assert.equal(m.effort.title, 'A title', 'A wrote the title later')
    assert.equal(m.effort.status, 'doing')
    assert.deepEqual(m.activity.map((e) => e.at), [T(0), T(2), T(3), T(4)])
    const flipped = mergeEffort(incoming, local).work
    assert.deepEqual([flipped.effort.title, flipped.effort.status], ['A title', 'doing'], 'the same result from either side')
  })

  test('when the incoming one is only older, local stays and the merge is no news for the folder', () => {
    const old = work('e_1', {}, { title: 'old' })
    const mine = work('e_1', { activity: [...old.activity, change(T(2), 'title', 'new')] }, { title: 'new', updated: T(2) })
    assert.equal(mergeEffort(mine, old).work.effort.title, 'new')
  })

  test('a body written on one side only wins without a conflict file', () => {
    const base = work('e_1')
    const incoming = work('e_1', { body: 'edited', activity: [...base.activity, change(T(2), 'body')] }, { updated: T(2) })
    const m = mergeEffort(base, incoming).work
    assert.equal(m.body, 'edited')
    assert.equal(m.conflicts, undefined)
  })

  test('a body written on both sides: the newer wins, the other is kept in EFFORT.conflito-<ts>.md and noted', () => {
    const base = [change(T(0), 'created', 'T')]
    const local = work('e_1', { body: 'mine', activity: [...base, change(T(3), 'body')] }, { updated: T(3), updatedByName: 'Prima' })
    const incoming = work('e_1', { body: 'theirs', activity: [...base, change(T(2), 'body')] }, { updated: T(2), updatedByName: 'Guga' })
    const m = mergeEffort(local, incoming).work
    assert.equal(m.body, 'mine')
    assert.deepEqual(m.conflicts, [{ name: 'EFFORT.conflito-2026-11-29T10-00-02-000Z.md', text: 'theirs' }])
    const note = m.activity.find((e) => e.kind === 'note')!
    assert.match(note.text!, /Conflito no corpo.*Guga.*EFFORT\.conflito-2026-11-29T10-00-02-000Z\.md/)
    // merging the result again is quiet: both claims are known to both sides now
    const second = mergeEffort(m, { ...m, conflicts: undefined } as EffortWork).work
    assert.equal(second.conflicts, undefined)
    assert.equal(second.activity.length, m.activity.length)
  })

  test('decisions: union by identity, answered beats open, the incoming ids stand and a colliding local-only one is renumbered', () => {
    const shared = dec('d1', 'shared?', T(1))
    const local = [{ ...shared, answer: 'yes', answeredAt: T(5), answeredBy: 'user', answeredByName: 'Guga' }, dec('d2', 'mine?', T(3))]
    const incoming = [shared, dec('d2', 'theirs?', T(2))]
    const m = mergeDecisions(local, incoming)
    assert.deepEqual(m.map((d) => [d.id, d.question, d.answer]), [['d1', 'shared?', 'yes'], ['d2', 'theirs?', undefined], ['d3', 'mine?', undefined]])
    assert.deepEqual(mergeDecisions(m, m), m, 'merging what is already merged changes nothing')
  })

  test('activity: repeats stay, an addition is placed by `at`, nothing added keeps the order', () => {
    const a = [change(T(2), 'x'), change(T(1), 'y')]
    assert.deepEqual(unionActivity(a, a), a)
    assert.deepEqual(unionActivity(a, [change(T(0), 'z')]).map((e) => e.at), [T(0), T(1), T(2)])
  })
})

describe('efforts in the engine: what the import merged goes out again', () => {
  test('the merged effort is exported after the import and the base is left to resend', async () => {
    // Local has a title change the folder lacks; the folder has a status change this machine lacks. A fake provider
    // reports the entity as pulled (a conflict), as the git one does when both machines edited it.
    const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = mkdtempSync(join(tmpdir(), 'tether-efforts-merged-'))
    try {
      const dir = join(root, 'sync')
      const home = join(root, 'home')
      mkdirSync(dir, { recursive: true })
      mkdirSync(home, { recursive: true })
      const base = [change(T(0), 'created', 'T')]
      const mine = work('e_1', { activity: [...base, change(T(3), 'title', 'mine')] }, { title: 'mine', updated: T(3) })
      const theirs = work('e_1', { activity: [...base, change(T(2), 'status', 'doing')] }, { status: 'doing', updated: T(2) })
      let current: EffortsWork = { efforts: { e_1: mine }, labels: [] }
      const applied: unknown[] = []
      const engine = createSyncEngine({
        dir, home,
        provider: {
          kind: 'fake',
          connect: async () => ({ remoteEmpty: false }),
          pull: async () => {
            const { entities } = { entities: exportEfforts({ efforts: { e_1: theirs }, labels: [] }, {}).entities }
            for (const [collection, byId] of Object.entries(entities)) {
              for (const [id, value] of Object.entries(byId)) {
                mkdirSync(join(dir, collection), { recursive: true })
                writeFileSync(join(dir, collection, `${id}.json`), JSON.stringify(value, null, 2) + '\n')
              }
            }
            return { changed: ['efforts/e_1.json'], conflicts: [{ path: 'efforts/e_1.json', trashed: true }] }
          },
          push: async () => ({ pushed: true }),
          status: async () => ({ connected: true, dirty: 0, ahead: 0, behind: 0 }),
          disconnect: async () => {},
        },
        ports: {
          read: async () => ({ profiles: [], layout: {}, slots: [], settings: {}, keybindings: undefined, efforts: current }),
          apply: async (plan) => { applied.push(plan); if (plan.efforts) current = { efforts: { ...current.efforts, ...plan.efforts.efforts }, labels: plan.labels ?? current.labels } },
        },
      })
      const r = await engine.sync()
      assert.equal(r.applied.efforts, true)
      assert.deepEqual(r.reexport, ['effort-activity/e_1', 'efforts/e_1'])
      assert.ok(r.written.includes('efforts/e_1'), 'the merged effort was exported before the push')
      const wire = JSON.parse(readFileSync(join(dir, 'efforts', 'e_1.json'), 'utf8')) as { title: string; status: string }
      assert.deepEqual([wire.title, wire.status], ['mine', 'doing'])
      const log = JSON.parse(readFileSync(join(dir, 'effort-activity', 'e_1.json'), 'utf8')) as { entries: unknown[] }
      assert.equal(log.entries.length, 3)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
