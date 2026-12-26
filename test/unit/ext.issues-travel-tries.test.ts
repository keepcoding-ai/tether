// Which record is open while and after the issues are carried (extensions/issues/daemon/travel.ts), with the carrying and the records
// given by the test: who waits, for how long, the tries with growing waits, and what the event and the state say.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import type { DaemonSynced } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { IssuesCtx } from '../../extensions/issues/daemon/ops.ts'
import type { MigrateOptions, MigrateResult } from '../../extensions/issues/daemon/synced/migrate.ts'
import { openTravel, type MigrationEvent, type TravelOptions } from '../../extensions/issues/daemon/travel.ts'
import { removeAll } from './temp-homes.ts'

const homes: string[] = []
after(() => removeAll(homes))
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Waits on what is seen, however slow the machine is. */
const until = async (seen: () => boolean): Promise<void> => { for (const end = Date.now() + 30_000; !seen();) { assert.ok(Date.now() < end, 'it never came'); await wait(1) } }
const done = (more: Partial<MigrateResult> = {}): MigrateResult => ({ use: 'new', phase: 'done', left: [], findings: [], unread: 0, taken: [], ...more })
const cut = (code = 'EBUSY'): MigrateResult => done({ use: 'none', phase: 'records', stopped: { code } })

function rig(tries: ((o: MigrateOptions) => MigrateResult | Promise<MigrateResult>)[], more: Partial<TravelOptions> & { broken?: number } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'tether-travel-'))
  homes.push(home)
  const did: string[] = []
  const events: MigrationEvent[] = []
  let broken = more.broken ?? 0
  const travel = openTravel({
    api: { io: fsIo, home, log: () => {}, events: { emit: (name: string, e: unknown) => { assert.equal(name, 'migration'); events.push(e as MigrationEvent) } } } as unknown as TravelOptions['api'],
    synced: {} as DaemonSynced, on: () => true, names: async () => ({}), retryMs: [20, 40], waitMs: 5000,
    migrate: async (o) => { did.push('carry'); return (tries.length > 1 ? tries.shift()! : tries[0]!)(o) },
    open: (which) => {
      did.push(`open ${which}`)
      const store = { onChange: () => () => {}, numberOf: () => 7, list: async () => ({ issues: [], total: 0 }) }
      return { ctx: { which, store } as unknown as IssuesCtx, ready: broken-- > 0 ? Promise.reject(new Error('disco cheio')) : Promise.resolve(), close: async () => { did.push(`close ${which}`) } }
    },
    ...more,
  })
  const which = (): Promise<string> => travel.use(async (c) => (c as unknown as { which: string }).which)
  return { travel, did, events, which, home }
}

describe('who asks', () => {
  test('waits for the record of this start', async () => {
    const r = rig([async () => { await wait(30); return done() }])
    r.travel.start()
    assert.equal(await r.which(), 'new')
    await r.travel.dispose()
    assert.deepEqual(r.did, ['carry', 'open new', 'close new'])
    await assert.rejects(r.which(), { code: 'moving' })
  })

  test('is refused in words after a while, with how far it is, and gets it later', async () => {
    let end: (() => void) | undefined
    const r = rig([async (o) => { o.onProgress!({ phase: 'build', done: 3, total: 9 }); await new Promise<void>((y) => { end = y }); return done() }], { waitMs: 20 })
    r.travel.start()
    await until(() => end !== undefined)
    await assert.rejects(r.which(), (e: { code: string; message: string }) => e.code === 'moving' && /^as issues estão sendo levadas .*\(3 de 9 neste passo\); nada foi feito\. Na primeira vez isso pode levar alguns minutos: repita daqui a pouco$/.test(e.message))
    // The screen hears it in the first moments, not at the end.
    await until(() => r.events.length > 0)
    assert.deepEqual(r.events[0], { record: 'none', moving: true, phase: 'build', done: 3, total: 9, waiting: 0 })
    end!()
    await until(() => !r.travel.state().moving)
    assert.equal(await r.which(), 'new')
    await r.travel.dispose()
  })

  test('today\'s record opens when it stopped before anything left, with the reason', async () => {
    const r = rig([() => done({ use: 'old', phase: 'compare', stopped: { code: 'original-changed', issue: 'i_ab12cd3' } })])
    r.travel.start()
    assert.equal(await r.which(), 'today')
    const s = r.travel.state()
    assert.deepEqual([s.record, s.phase, s.stopped], ['today', 'compare', { code: 'original-changed', words: 'uma issue mudou enquanto era copiada', issue: 'i_ab12cd3', number: 7 }])
    await r.travel.dispose()
  })

  test('with issues already carried, today\'s record is never opened, whatever the carrying could read', async () => {
    const r = rig([() => done({ use: 'old', phase: 'gate', stopped: { code: 'EBUSY' } })], { retryMs: [] })
    await fsIo.writeTextAtomic(join(r.home, 'issues-local', 'migracao', 'marca.json'), '{')
    r.travel.start()
    await assert.rejects(r.which(), (e: Error) => /próximo início/.test(e.message))
    assert.deepEqual(r.did, ['carry'])
    await r.travel.dispose()
  })
})

describe('no record', () => {
  test('tries again by itself with growing waits, until one opens', async () => {
    const r = rig([() => cut(), () => cut(), () => done()])
    r.travel.start()
    await assert.rejects(r.which(), (e: Error) => /parou no meio: uma leitura ou gravação falhou \(EBUSY\).*tenta de novo sozinho em \d/.test(e.message))
    await until(() => r.travel.state().record !== 'none')
    assert.equal(await r.which(), 'new')
    assert.equal(r.travel.state().stopped, undefined)
    assert.deepEqual(r.did, ['carry', 'carry', 'carry', 'open new'])
    await r.travel.dispose()
  })

  test('after the last wait it stops trying, and says it is for the next start', async () => {
    const r = rig([() => cut()])
    r.travel.start()
    await until(() => r.did.length >= 3 && !r.travel.state().moving)
    await wait(100) // more than its longest wait: a fourth try would be here
    assert.deepEqual(r.did, ['carry', 'carry', 'carry'])
    assert.equal(r.travel.state().stopped!.next, undefined)
    await assert.rejects(r.which(), (e: Error) => /tenta de novo sozinho no próximo início/.test(e.message))
    await r.travel.dispose()
  })

  test('a record that does not open is closed and tried again, never left with nobody answered', async () => {
    const r = rig([() => done()], { broken: 1 })
    r.travel.start()
    await assert.rejects(r.which(), (e: Error) => /o registro não abriu: disco cheio/.test(e.message))
    await until(() => r.travel.state().record !== 'none')
    assert.deepEqual(r.did, ['carry', 'open new', 'close new', 'carry', 'open new'])
    await r.travel.dispose()
  })

  test('closed while it waits to try again, it does not', async () => {
    const r = rig([() => cut()])
    r.travel.start()
    await assert.rejects(r.which())
    await r.travel.dispose()
    await wait(80)
    assert.deepEqual(r.did, ['carry'])
  })
})

test('the record is not closed under who is at work on it, and the answers reach the carrying', async () => {
  const finding = { id: 'f1', where: { issue: 'i_ab12cd3', item: 'q4', field: 'answer' }, kind: 'token' }
  let got: unknown
  const r = rig([() => done({ use: 'old', phase: 'scan', stopped: { code: 'findings' }, findings: [finding, { ...finding, id: 'f2', where: { issue: 'w_ab12cd3', field: 'rules[0]' } }] }), (o) => { got = o.answers; return done() }])
  r.travel.start()
  let end: (() => void) | undefined
  const long = r.travel.use(async () => { await new Promise<void>((y) => { end = y }); r.did.push('worked') })
  await until(() => end !== undefined && r.travel.state().findings.length > 0)
  assert.deepEqual(r.travel.state().findings, [
    { id: 'f1', issue: 'i_ab12cd3', number: 7, item: 'q4', field: 'answer', kind: 'token', words: 'parece um token de acesso' },
    { id: 'f2', workflow: 'w_ab12cd3', field: 'rules[0]', kind: 'token', words: 'parece um token de acesso' },
  ])
  const told = r.events.length
  assert.equal((await r.travel.answer({ allow: ['f1'], hide: ['f1', 'f2'], go: true })).moving, true)
  await assert.rejects(r.travel.answer({ allow: ['f1'] }), { code: 'moving' })
  await until(() => r.events.length > told) // the go is under way by then, and waits
  assert.deepEqual(r.did, ['carry', 'open today'])
  end!(); await long
  assert.equal(await r.which(), 'new')
  assert.deepEqual(r.did, ['carry', 'open today', 'worked', 'close today', 'carry', 'open new'])
  assert.deepEqual(got, { allow: [], hide: ['f1', 'f2'] })
  await r.travel.dispose()
})

test('cut after the go, the next start goes on by itself: what she said is with the carrying', async () => {
  const finding = { id: 'f1', where: { issue: 'i_ab12cd3', field: 'answer' }, kind: 'token' }
  const r = rig([() => done({ use: 'old', phase: 'scan', stopped: { code: 'findings' }, findings: [finding] }), async () => { await wait(30); return done() }])
  r.travel.start()
  await until(() => !r.travel.state().moving && r.travel.state().findings.length > 0)
  await assert.rejects(r.travel.answer({ go: true }), { code: 'bad-state' })
  await r.travel.answer({ allow: ['f1'] })
  assert.equal(await fsIo.tryReadText(join(r.home, 'issues-local', 'migracao', 'respostas.json')), undefined, 'the carrying knows nothing before the go')
  assert.deepEqual([r.travel.state().ready, r.travel.state().moving], [true, false])
  await r.travel.answer({ go: true })
  assert.deepEqual(JSON.parse((await fsIo.tryReadText(join(r.home, 'issues-local', 'migracao', 'respostas.json')))!), { v: 1, allow: ['f1'], hide: [] })
  await r.travel.dispose()
})

test('the event says how far it is a few times a second at most, and the end always', async () => {
  const r = rig([async (o) => { for (let i = 0; i <= 500; i++) { o.onProgress!({ phase: 'carry', done: i, total: 500 }); if (i % 5 === 0) await wait(1) } return done() }])
  const from = Date.now()
  r.travel.start()
  await r.which()
  await until(() => r.events.at(-1)?.record === 'new')
  const most = Math.ceil((Date.now() - from) / 400) + 1
  assert.ok(r.events.length >= 2 && r.events.length <= most, `${r.events.length} events, at most ${most}`)
  assert.deepEqual(r.events.at(-1), { record: 'new', moving: false, phase: 'done', waiting: 0 })
  await r.travel.dispose()
})
