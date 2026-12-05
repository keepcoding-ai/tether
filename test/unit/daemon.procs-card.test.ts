// The process' ficha (purpose, owner, needs): the pure rules, and through a real tetherd: update, persist on disk,
// drop a need, list by owner, `mine` by the caller's name.
// Run: node --test test/unit/daemon.procs-card.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { after, describe, test } from 'node:test'
import { procCardPath, procEventsPath, procsDir } from '../../src/core/paths.ts'
import { HostClient } from '../../src/procd/client.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { applyNote, normalizeNoteInput, normalizeRecipe, ownerName, type ProcCard } from '../../src/daemon/procs.ts'
import { Recorder, removeHome, tempHome, uniquePipe } from './daemon.helpers.ts'

const homes: string[] = []
const daemons: Daemon[] = []
after(async () => {
  for (const d of daemons) await d.close()
  for (const h of homes) await removeHome(h)
})

describe('ficha: the rules', () => {
  test('applyNote: sets, renews a need of the same who, drops, clears', () => {
    const t0 = '2026-12-05T10:00:00.000Z'
    const a = applyNote({}, { purpose: 'servidor de dev', owner: 'kai', needs: [{ who: 'ana', what: 'e2e' }] }, t0)
    assert.deepEqual(a.changed, ['purpose', 'owner', 'needs'])
    assert.deepEqual(a.note, { purpose: 'servidor de dev', owner: 'kai', needs: [{ who: 'ana', what: 'e2e', at: t0 }] })
    const same = applyNote(a.note, { purpose: 'servidor de dev', needs: [{ who: 'ANA', what: 'e2e' }] }, '2026-12-05T11:00:00.000Z')
    assert.deepEqual(same.changed, [], 'the same thing again changes nothing (and keeps the first date)')
    const renewed = applyNote(a.note, { needs: [{ who: 'ana', what: 'screenshots' }, { who: 'bia', what: 'build' }] }, '2026-12-05T11:00:00.000Z')
    assert.deepEqual(renewed.note.needs?.map((n) => `${n.who}:${n.what}`), ['ana:screenshots', 'bia:build'])
    const dropped = applyNote(renewed.note, { doneNeeds: ['Ana'], purpose: '' })
    assert.deepEqual(dropped.changed, ['purpose', 'needs'])
    assert.deepEqual(dropped.note, { owner: 'kai', needs: [{ who: 'bia', what: 'build', at: '2026-12-05T11:00:00.000Z' }] })
  })

  test('input: refusals and clipping; the owner is a name, the person owns nothing', () => {
    assert.equal(normalizeNoteInput(undefined), undefined)
    assert.equal(normalizeNoteInput({}), undefined)
    assert.throws(() => normalizeNoteInput({ needs: [{ who: 'ana', what: ' ' }] }), /quem e para quê/)
    assert.throws(() => normalizeNoteInput({ purpose: 3 }), /purpose/)
    assert.equal(normalizeNoteInput({ purpose: 'x'.repeat(500) })!.purpose!.length, 201)
    assert.equal(ownerName({ kind: 'agent', slotId: 's1', name: 'kai' }), 'kai')
    assert.equal(ownerName({ kind: 'agent', slotId: 's1', name: 'kai', label: 'kai-2' }), 'kai-2')
    assert.equal(ownerName({ kind: 'app', user: 'guga' }), undefined)
  })
})

describe('ficha: through tetherd', () => {
  test('note persists, renews and drops needs, lists by owner and by the caller', async () => {
    const home = tempHome()
    homes.push(home)
    mkdirSync(procsDir(home), { recursive: true })
    const card = (name: string, over: Partial<ProcCard> = {}): ProcCard => ({ v: 1, name, ...normalizeRecipe({ command: 'node', args: ['x.mjs'], cwd: home }), registeredBy: { kind: 'external', user: 'u' }, createdAt: '2026-12-05T10:00:00.000Z', ...over })
    writeFileSync(procCardPath(home, 'web'), JSON.stringify(card('web')))
    writeFileSync(procCardPath(home, 'api'), JSON.stringify(card('api', { owner: 'ana', purpose: 'api de teste' })))
    const daemon = await startDaemon({ home, pipe: uniquePipe(home), memoryIntervalMs: 0, connectProcHost: () => HostClient.open(uniquePipe(home)), procHostReconnectMs: 100 })
    daemons.push(daemon)
    const rec = await Recorder.connect(daemon.pipe)
    const kai = { as: 'kai', user: 'guga' }
    const diskCard = (name: string): ProcCard => JSON.parse(readFileSync(procCardPath(home, name), 'utf8')) as ProcCard

    // update: it answers with the ficha and it is on disk at the reply
    const r = await rec.client.request({ t: 'proc-note', name: 'web', by: kai, note: { purpose: 'servidor do atrium', owner: 'kai', needs: [{ who: 'ana', what: 'e2e do checkout' }] } })
    assert.equal(r.proc!.card.purpose, 'servidor do atrium')
    assert.equal(r.proc!.card.owner, 'kai')
    assert.deepEqual(r.proc!.card.needs?.map((n) => [n.who, n.what]), [['ana', 'e2e do checkout']])
    assert.deepEqual(diskCard('web').needs?.map((n) => n.who), ['ana'])
    assert.match(readFileSync(procEventsPath(home, 'web'), 'utf8'), /"kind":"note-changed"/)

    // renew a need and add another; then drop one
    await rec.client.request({ t: 'proc-note', name: 'web', by: kai, note: { needs: [{ who: 'ana', what: 'screenshots' }, { who: 'bia', what: 'build' }] } })
    assert.deepEqual(diskCard('web').needs?.map((n) => `${n.who}:${n.what}`), ['ana:screenshots', 'bia:build'])
    const dropped = await rec.client.request({ t: 'proc-note', name: 'web', by: kai, note: { doneNeeds: ['ana'] } })
    assert.deepEqual(dropped.proc!.card.needs?.map((n) => n.who), ['bia'])
    assert.deepEqual(diskCard('web').needs?.map((n) => n.who), ['bia'])

    // it rides in list and info
    const listed = (await rec.client.request({ t: 'proc-list' })).procs!
    assert.equal(listed.find((p) => p.name === 'web')!.card.purpose, 'servidor do atrium')
    assert.equal((await rec.client.request({ t: 'proc-info', name: 'web' })).proc!.card.owner, 'kai')

    // by owner, and "mine" (the caller's name decides; a caller with no name gets nothing, never all)
    assert.deepEqual((await rec.client.request({ t: 'proc-list', owner: 'KAI' })).procs!.map((p) => p.name), ['web'])
    assert.deepEqual((await rec.client.request({ t: 'proc-list', mine: true, by: kai })).procs!.map((p) => p.name), ['web'])
    assert.deepEqual((await rec.client.request({ t: 'proc-list', mine: true, by: { as: 'ana' } })).procs!.map((p) => p.name), ['api'])
    assert.deepEqual((await rec.client.request({ t: 'proc-list', mine: true })).procs, [])

    // refusals
    await assert.rejects(rec.client.request({ t: 'proc-note', name: 'web', by: kai, note: {} }), /nada a anotar/)
    await assert.rejects(rec.client.request({ t: 'proc-note', name: 'web', by: kai, note: { needs: [{ who: 'x', what: '' }] } }), /quem e para quê/)
    await assert.rejects(rec.client.request({ t: 'proc-note', name: 'nao-existe', by: kai, note: { purpose: 'x' } }), /não há processo/)
    rec.close()
  })
})
