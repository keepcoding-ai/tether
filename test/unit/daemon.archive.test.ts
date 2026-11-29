// Archive of a real daemon: an ended session leaves the summary, the views and the boot, and comes back whole; the cleanup view
// points only at ended sessions and says why; auto-archive takes what ended more than 14 days ago (injected clock); a crash in
// the middle of a move is finished at the next boot.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { SlotMeta } from '../../src/core/event.ts'
import { serializeMeta } from '../../src/core/store-model.ts'
import { archiveJournalPath, archiveSlotDir } from '../../src/daemon/archive.ts'
import type { ArchiveOutcome, SlotState } from '../../src/daemon/protocol.ts'
import type { QueryResult, SessionsQuery } from '../../src/daemon/sessions-query.ts'
import type { SessionsSummary } from '../../src/daemon/sessions-index.ts'
import { startDaemon, type Daemon, type FsProbeOp } from '../../src/daemon/server.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const DAY = 86_400_000
const homes: string[] = []
after(async () => { for (const h of homes) await removeHome(h) })

function newHome(): { home: string; cwd: string } {
  const home = tempHome()
  homes.push(home)
  const cwd = join(home, 'work')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(home, 'slots'), { recursive: true })
  return { home, cwd }
}

function seed(home: string, cwd: string, slotId: string, extra: Partial<SlotMeta>): void {
  const meta: SlotMeta = { v: 1, slotId, agent: 'shell', cwd, args: [], createdAt: new Date(Date.now() - 2 * DAY).toISOString(), ...extra }
  writeFileSync(join(home, 'slots', `${slotId}.json`), serializeMeta(meta))
}

type Probe = { op: FsProbeOp; slotId?: string }

describe('archive', () => {
  const { home, cwd } = newHome()
  let daemon: Daemon
  let c: Recorder
  let live: SlotState
  const probes: Probe[] = []
  const ANSWER = JSON.stringify({ ts: '2026-11-01T00:00:00.000Z', text: 'a resposta guardada', from: 'test' })

  const req = async <T>(msg: object): Promise<T> => (await c.client.request(msg as never)) as T
  const summary = async (): Promise<SessionsSummary> => (await req<{ summary: SessionsSummary }>({ t: 'sessions-summary' })).summary
  const query = async (q: SessionsQuery): Promise<QueryResult> => (await req<{ sessions: QueryResult }>({ t: 'sessions-query', query: { limit: 500, ...q } })).sessions
  const archive = async (slotIds: string[]): Promise<ArchiveOutcome[]> => (await req<{ outcomes: ArchiveOutcome[] }>({ t: 'archive', slotIds })).outcomes
  const unarchive = async (slotIds: string[]): Promise<ArchiveOutcome[]> => (await req<{ outcomes: ArchiveOutcome[] }>({ t: 'unarchive', slotIds })).outcomes
  const listed = async (id: string): Promise<SlotState | undefined> => (await req<{ slots: SlotState[] }>({ t: 'list' })).slots.find((s) => s.slotId === id)
  const ids = (r: QueryResult): string[] => r.rows.map((x) => x.slotId)

  before(async () => {
    const ended = new Date(Date.now() - DAY).toISOString()
    seed(home, cwd, 'arqa', { want: 'ended', endedAt: ended, hadConversation: false })
    writeFileSync(join(home, 'slots', 'arqa.answer.json'), ANSWER)
    seed(home, cwd, 'arqb', { name: 'nomeada', want: 'ended', endedAt: ended, hadConversation: true, createdAt: new Date(Date.now() - DAY - 3_600_000).toISOString() })
    seed(home, cwd, 'sleepy', { want: 'asleep', endedAt: ended, hadConversation: false })
    seed(home, cwd, 'susp', { want: 'suspended', endedAt: ended, hadConversation: false })
    daemon = await startDaemon({ home, pipe: uniquePipe(home), autoArchive: { enabled: false }, memoryIntervalMs: 0 })
    c = await Recorder.connect(daemon.pipe)
    live = (await req<{ slot: SlotState }>({ t: 'create', kind: 'shell', cwd, start: true })).slot
    await c.state(live.slotId, (s) => s.status === 'running')
  })
  after(async () => { c.close(); await daemon.close() })

  test('archiving an ended session takes it out of the summary and of `all`, and shows it in `archived`', async () => {
    const before = await summary()
    const out = await archive(['arqa'])
    assert.deepEqual(out, [{ slotId: 'arqa', outcome: 'done' }])
    await waitUntil(() => c.removed.includes('arqa'), 5_000, 'removed of arqa')
    const s = await summary()
    assert.equal(s.total, before.total - 1)
    assert.ok(!ids(await query({ view: 'all' })).includes('arqa'))
    assert.ok(!ids(await query({ view: 'ended' })).includes('arqa'))
    assert.equal(await listed('arqa'), undefined)
    const arch = await query({ view: 'archived' })
    assert.deepEqual(ids(arch), ['arqa'])
    assert.equal(arch.rows[0]!.archived, true)
    assert.ok(arch.rows[0]!.archivedAt! > 0)
    assert.ok(!existsSync(join(home, 'slots', 'arqa.json')) && !existsSync(join(home, 'slots', 'arqa.answer.json')))
    assert.ok(existsSync(join(archiveSlotDir(home, 'arqa'), 'arqa.json')))
  })

  test('unarchive brings it back with every field it had and every file byte for byte', async () => {
    assert.deepEqual(await unarchive(['arqa']), [{ slotId: 'arqa', outcome: 'done' }])
    // Round trip: the state just before archiving equals the state right after unarchiving.
    const s1 = await listed('arqa')
    assert.ok(s1, 'arqa is back in the working set')
    const metaText = readFileSync(join(home, 'slots', 'arqa.json'), 'utf8')
    assert.deepEqual(await archive(['arqa']), [{ slotId: 'arqa', outcome: 'done' }])
    assert.deepEqual(await unarchive(['arqa']), [{ slotId: 'arqa', outcome: 'done' }])
    const s2 = await listed('arqa')
    assert.deepEqual(s2, s1)
    assert.equal(readFileSync(join(home, 'slots', 'arqa.json'), 'utf8'), metaText)
    assert.equal(readFileSync(join(home, 'slots', 'arqa.answer.json'), 'utf8'), ANSWER)
    assert.ok(ids(await query({ view: 'all' })).includes('arqa'))
    assert.ok(!ids(await query({ view: 'archived' })).includes('arqa'))
    assert.ok(!existsSync(archiveSlotDir(home, 'arqa')), 'the empty archive folder is gone')
  })

  test('a live session is refused; a mixed batch answers per id, in order', async () => {
    const out = await archive([live.slotId, 'arqb', 'sleepy', 'susp', 'nope00'])
    assert.deepEqual(out.map((o) => [o.slotId, o.outcome, o.why]), [
      [live.slotId, 'refused', 'live'], ['arqb', 'done', undefined], ['sleepy', 'refused', 'asleep'], ['susp', 'refused', 'suspended'], ['nope00', 'unknown', undefined],
    ])
    assert.ok(out.filter((o) => o.outcome === 'refused').every((o) => typeof o.message === 'string' && o.message.length > 0))
    assert.deepEqual((await archive(['arqb'])).map((o) => o.why), ['already-archived'])
    assert.deepEqual((await unarchive([live.slotId])).map((o) => o.why), ['not-archived'])
  })

  test('cleanup points only at ended sessions, each row with its reasons', async () => {
    const r = await query({ view: 'cleanup' })
    for (const bad of [live.slotId, 'sleepy', 'susp', 'arqb']) assert.ok(!ids(r).includes(bad), `${bad} is not junk here`)
    assert.ok(ids(r).includes('arqa'))
    for (const row of r.rows) {
      assert.equal(row.state, 'ended')
      assert.ok(row.cleanup && row.cleanup.length > 0 && row.cleanup.every((x) => x.id && x.label))
    }
    const a = r.rows.find((x) => x.slotId === 'arqa')!
    assert.deepEqual(a.cleanup!.map((x) => x.id), ['no-conversation', 'shell'])
  })

  test('after a restart the archived stay archived, out of the summary, and the boot never reads them', async () => {
    c.close()
    await daemon.close()
    probes.length = 0
    daemon = await startDaemon({ home, pipe: uniquePipe(home), autoArchive: { enabled: false }, memoryIntervalMs: 0, fsProbe: (op, slotId) => { probes.push(slotId === undefined ? { op } : { op, slotId }) } })
    const bootProbes = [...probes]
    c = await Recorder.connect(daemon.pipe)
    const s = await summary()
    assert.ok(!s.recent.some((x) => x.slotId === 'arqb'))
    assert.equal(await listed('arqb'), undefined)
    assert.ok(!ids(await query({ view: 'all' })).includes('arqb'))
    // Structural: nothing the boot read names the archived session, the catalog was not opened, the journal was looked at once.
    assert.ok(!bootProbes.some((p) => p.slotId === 'arqb'), JSON.stringify(bootProbes))
    assert.equal(bootProbes.filter((p) => p.op === 'archive:catalog').length, 0)
    assert.equal(bootProbes.filter((p) => p.op === 'archive:journal').length, 1)
    assert.ok(bootProbes.some((p) => p.slotId === 'arqa' || p.op === 'slots:scan'))
    // Asked for, the archive is there.
    assert.deepEqual(ids(await query({ view: 'archived' })), ['arqb'])
    assert.equal(probes.filter((p) => p.op === 'archive:catalog').length, 1)
  })

  test('reopen (start) of an archived session brings it back first', async () => {
    const r = await req<{ slot: SlotState }>({ t: 'start', slotId: 'arqb' })
    assert.equal(r.slot.slotId, 'arqb')
    assert.ok(!ids(await query({ view: 'archived' })).includes('arqb'))
    await req({ t: 'stop', slotId: 'arqb' })
  })
})

describe('auto-archive', () => {
  const NOW = Date.now() + 40 * DAY
  const seedAges = (home: string, cwd: string): void => {
    seed(home, cwd, 'old015', { want: 'ended', endedAt: new Date(NOW - 15 * DAY).toISOString(), createdAt: new Date(NOW - 16 * DAY).toISOString() })
    seed(home, cwd, 'new013', { want: 'ended', endedAt: new Date(NOW - 13 * DAY).toISOString(), createdAt: new Date(NOW - 14 * DAY).toISOString() })
  }

  test('turned on in settings.json: archives the one ended 15 days ago and leaves the one ended 13 days ago', async () => {
    const { home, cwd } = newHome()
    seedAges(home, cwd)
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ daemon: { autoArchive: true } }))
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), now: () => NOW, memoryIntervalMs: 0 })
    const c = await Recorder.connect(daemon.pipe)
    try {
      const all = (await c.client.request({ t: 'sessions-query', query: { view: 'all' } })).sessions!
      assert.deepEqual(all.rows.map((r) => r.slotId), ['new013'])
      const arch = (await c.client.request({ t: 'sessions-query', query: { view: 'archived' } })).sessions!
      assert.deepEqual(arch.rows.map((r) => r.slotId), ['old015'])
    } finally { c.close(); await daemon.close() }
  })

  test('default settings: off, nothing is archived at startup', async () => {
    const { home, cwd } = newHome()
    seedAges(home, cwd)
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), now: () => NOW, memoryIntervalMs: 0 })
    const c = await Recorder.connect(daemon.pipe)
    try {
      const all = (await c.client.request({ t: 'sessions-query', query: { view: 'all' } })).sessions!
      assert.deepEqual(all.rows.map((r) => r.slotId).sort(), ['new013', 'old015'])
      assert.ok(!existsSync(join(home, 'archive', 'catalog.jsonl')))
    } finally { c.close(); await daemon.close() }
  })

  test('does nothing when switched off', async () => {
    const { home, cwd } = newHome()
    seedAges(home, cwd)
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), now: () => NOW, memoryIntervalMs: 0, autoArchive: { enabled: false } })
    const c = await Recorder.connect(daemon.pipe)
    try {
      const all = (await c.client.request({ t: 'sessions-query', query: { view: 'all' } })).sessions!
      assert.deepEqual(all.rows.map((r) => r.slotId).sort(), ['new013', 'old015'])
      assert.ok(!existsSync(join(home, 'archive', 'catalog.jsonl')))
    } finally { c.close(); await daemon.close() }
  })
})

describe('crash in the middle of a move', () => {
  test('meta already in the archive: the boot moves the rest after it and the catalog gets the entry', async () => {
    const { home, cwd } = newHome()
    const dir = archiveSlotDir(home, 'half01')
    mkdirSync(dir, { recursive: true })
    const meta: SlotMeta = { v: 1, slotId: 'half01', agent: 'shell', cwd, args: [], createdAt: new Date().toISOString(), want: 'ended', endedAt: new Date().toISOString() }
    writeFileSync(join(dir, 'half01.json'), serializeMeta(meta))
    writeFileSync(join(home, 'slots', 'half01.answer.json'), '{"text":"x"}')
    const state = { slotId: 'half01', kind: 'shell', cwd, folder: cwd, status: 'exited' } as SlotState
    writeFileSync(archiveJournalPath(home), JSON.stringify({ v: 1, op: 'archive', ids: ['half01'], entries: [{ slotId: 'half01', archivedAt: new Date().toISOString(), state }] }))
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), autoArchive: { enabled: false }, memoryIntervalMs: 0 })
    const c = await Recorder.connect(daemon.pipe)
    try {
      assert.ok(!existsSync(archiveJournalPath(home)))
      assert.ok(existsSync(join(dir, 'half01.answer.json')) && !existsSync(join(home, 'slots', 'half01.answer.json')))
      const all = (await c.client.request({ t: 'sessions-query', query: { view: 'all' } })).sessions!
      assert.equal(all.total, 0)
      const arch = (await c.client.request({ t: 'sessions-query', query: { view: 'archived' } })).sessions!
      assert.deepEqual(arch.rows.map((r) => r.slotId), ['half01'])
    } finally { c.close(); await daemon.close() }
  })
})
