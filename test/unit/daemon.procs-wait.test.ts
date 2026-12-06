// The wait request ("Espere") of a process: the pure rules, and through a real tetherd: another agent's forget is refused
// naming who and why, the asker and the person pass, --override passes and is recorded, an expired `until` is no wait,
// unwait lifts it. (Forget stands for stop/restart: the three share one guard.)
// Run: node --test test/unit/daemon.procs-wait.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { after, describe, test } from 'node:test'
import { procCardPath, procsDir } from '../../src/core/paths.ts'
import { HostClient } from '../../src/procd/client.ts'
import { DaemonClient } from '../../src/daemon/client.ts'
import { startDaemon } from '../../src/daemon/server.ts'
import { activeWait, isWaitHolder, normalizeRecipe, normalizeWaitInput, waitRefusalText, type ProcCard } from '../../src/daemon/procs.ts'
import { fichaView } from '../../extensions/processes/proc-rules.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const homes: string[] = []
const daemons: Awaited<ReturnType<typeof startDaemon>>[] = []
after(async () => {
  for (const d of daemons) await d.close()
  for (const h of homes) await removeHome(h)
})

describe('wait: the rules', () => {
  const wait = { who: 'kai', reason: 'e2e do checkout', at: '2026-12-05T10:00:00.000Z' }
  test('active until it expires; no until = until lifted', () => {
    const now = Date.parse('2026-12-05T10:30:00.000Z')
    assert.equal(activeWait({}, now), undefined)
    assert.equal(activeWait({ wait }, now), wait)
    assert.equal(activeWait({ wait: { ...wait, until: '2026-12-05T10:20:00.000Z' } }, now), undefined, 'expired = no wait')
    assert.ok(activeWait({ wait: { ...wait, until: '2026-12-05T10:40:00.000Z' } }, now))
  })
  test('the holder and the person pass; another agent does not', () => {
    assert.equal(isWaitHolder(wait, { kind: 'agent', slotId: 's1', name: 'KAI' }), true)
    assert.equal(isWaitHolder(wait, { kind: 'agent', slotId: 's2', name: 'ana' }), false)
    assert.equal(isWaitHolder(wait, { kind: 'agent', slotId: 's2', name: 'ana', label: 'kai' }), true)
    assert.equal(isWaitHolder(wait, { kind: 'app', user: 'guga' }), true)
    assert.equal(isWaitHolder(wait, { kind: 'external', user: 'guga' }), false)
  })
  test('the refusal names who and why; input needs a reason and a future until', () => {
    const text = waitRefusalText('web', 'restart', wait)
    assert.match(text, /kai/); assert.match(text, /e2e do checkout/); assert.match(text, /--override/)
    assert.throws(() => normalizeWaitInput('  '), /motivo/)
    assert.throws(() => normalizeWaitInput('x', '2020-01-01T00:00:00.000Z'), /passou/)
    assert.throws(() => normalizeWaitInput('x', 'lixo'), /inválido/)
    assert.equal(normalizeWaitInput(' a  b ').reason, 'a b')
  })
  test('the board row says "espere: who — reason" only while it is active', () => {
    const card = { wait } as ProcCard
    assert.equal(fichaView({ card }, Date.parse('2026-12-05T10:30:00.000Z')).wait, 'espere: kai — e2e do checkout')
    assert.equal(fichaView({ card: { wait: { ...wait, until: '2026-12-05T10:10:00.000Z' } } as ProcCard }, Date.parse('2026-12-05T10:30:00.000Z')).wait, undefined)
  })
})

describe('wait: through tetherd', () => {
  test('refuses others, lets the asker and the person pass, override is recorded, unwait lifts', async () => {
    const home = tempHome()
    homes.push(home)
    mkdirSync(procsDir(home), { recursive: true })
    const card = (name: string): ProcCard => ({ v: 1, name, ...normalizeRecipe({ command: 'node', args: ['x.mjs'], cwd: home }), registeredBy: { kind: 'external', user: 'u' }, createdAt: new Date().toISOString() })
    for (const n of ['web', 'api', 'db']) writeFileSync(procCardPath(home, n), JSON.stringify(card(n)))
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, connectProcHost: () => HostClient.open(uniquePipe(home)), procHostReconnectMs: 100 })
    daemons.push(daemon)
    const rec = await Recorder.connect(daemon.pipe)
    const kai = { as: 'kai', user: 'guga' }
    const ana = { as: 'ana', user: 'guga' }

    const r = await rec.client.request({ t: 'proc-wait', name: 'web', reason: 'e2e do checkout', by: kai })
    assert.equal(r.proc!.card.wait?.who, 'kai')
    assert.equal(JSON.parse(readFileSync(procCardPath(home, 'web'), 'utf8')).wait.reason, 'e2e do checkout', 'on disk at the reply')

    await assert.rejects(rec.client.request({ t: 'proc-forget', name: 'web', by: ana }), (e: Error) => /kai/.test(e.message) && /e2e do checkout/.test(e.message))
    const hist = (await rec.client.request({ t: 'proc-info', name: 'web' })).events!
    assert.ok(hist.some((e) => e.kind === 'refused-wait' && e.by?.name === undefined && /kai/.test(e.message ?? '')), 'the refusal is in the history')
    assert.ok((await rec.client.request({ t: 'proc-info', name: 'web' })).proc, 'still there')
    await assert.rejects(rec.client.request({ t: 'proc-wait', name: 'web', reason: 'eu também', by: ana }), /já pediu/)
    await assert.rejects(rec.client.request({ t: 'proc-unwait', name: 'web', by: ana }), /de kai/)

    // override goes through (its record is the e2e's: the history goes with the forgotten card)
    await rec.client.request({ t: 'proc-forget', name: 'web', by: ana, override: true })
    await assert.rejects(rec.client.request({ t: 'proc-info', name: 'web' }), /não há processo/)
  })

  test('the person is not refused; an expired wait is none; unwait lifts', async () => {
    const home = tempHome()
    homes.push(home)
    mkdirSync(procsDir(home), { recursive: true })
    const card = (name: string): ProcCard => ({ v: 1, name, ...normalizeRecipe({ command: 'node', args: ['x.mjs'], cwd: home }), registeredBy: { kind: 'external', user: 'u' }, createdAt: new Date().toISOString() })
    // The wait must outlive tetherd's boot (about 2 s here, a second of it trying the absent host) and then run out.
    const soon = new Date(Date.now() + 4000).toISOString()
    writeFileSync(procCardPath(home, 'api'), JSON.stringify({ ...card('api'), wait: { who: 'kai', reason: 'curto', until: soon, at: new Date().toISOString() } }))
    writeFileSync(procCardPath(home, 'db'), JSON.stringify(card('db')))
    writeFileSync(procCardPath(home, 'web'), JSON.stringify(card('web')))
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, connectProcHost: () => HostClient.open(uniquePipe(home)), procHostReconnectMs: 100 })
    daemons.push(daemon)
    const rec = await Recorder.connect(daemon.pipe)
    const ana = { as: 'ana', user: 'guga' }

    // the person (app client, no `by`) sees the wait and is not refused
    await rec.client.request({ t: 'proc-wait', name: 'db', reason: 'investigando', by: { as: 'kai' } })
    const listed = (await rec.client.request({ t: 'proc-list' })).procs!
    assert.equal(listed.find((p) => p.name === 'db')!.card.wait?.reason, 'investigando')
    const person = await DaemonClient.open(daemon.pipe, 'app')
    await person.request({ t: 'proc-forget', name: 'db' })
    person.close()

    // expiry: refused while active, free once past
    await assert.rejects(rec.client.request({ t: 'proc-forget', name: 'api', by: ana }), /curto/)
    await new Promise((res) => setTimeout(res, Math.max(0, Date.parse(soon) - Date.now()) + 200))
    await rec.client.request({ t: 'proc-forget', name: 'api', by: ana })

    // unwait by the asker
    await rec.client.request({ t: 'proc-wait', name: 'web', reason: 'x', by: { as: 'kai' } })
    const lifted = await rec.client.request({ t: 'proc-unwait', name: 'web', by: { as: 'kai' } })
    assert.equal(lifted.proc!.card.wait, undefined)
    await rec.client.request({ t: 'proc-forget', name: 'web', by: ana })
    rec.close()
  })
})
