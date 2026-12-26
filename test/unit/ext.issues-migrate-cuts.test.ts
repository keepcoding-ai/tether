// The migration of the issues cut at every write, and run again (#84): the same folder as with no cut, and the original never touched.
import assert from 'node:assert/strict'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import type { DaemonIo } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { SAMPLES } from './issues-parts-fixture.ts'
import { assertSame, folderOf, migrate, newStore, plant, printOf, reading } from './issues-migrate-rig.ts'
import { machine, type Machine } from './synced-machine.ts'

const IDS = ['i_aaaa000', 'i_bbbb000']
async function smallHome(home: string): Promise<void> {
  const [, bare, marked] = SAMPLES()
  await plant(home, bare!, IDS[0]!, 3, ['{"at":"2026-01-01T00:00:00.000Z","by":"a1","byName":"ana","act":"note","text":"um"}'])
  await plant(home, marked!, IDS[1]!, 5)
  const dir = join(home, 'issues', IDS[0]!, 'attachments')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'a.txt'), 'a')
  await utimes(join(dir, 'a.txt'), 1_760_000_000, 1_760_000_000)
  await mkdir(join(home, 'issues', 'workflows'), { recursive: true })
  await writeFile(join(home, 'issues', 'workflows', 'w_ab12cd3.json'), JSON.stringify({ id: 'w_ab12cd3', name: 'Obra', line: 'l', rules: ['provar'], by: 'ana', at: '2026-01-01T00:00:00.000Z' }))
}

/** The process dies at the `at`-th write, of the folder or of the local area: that one and every one after it fail. */
function dying(m: Machine, at: number): { io: DaemonIo; writes: () => number } {
  let n = 0
  const hit = (): void => { if (++n >= at) throw new Error('cut') }
  for (let i = 1; i <= 1000; i++) m.beforeWrite(hit, i)
  const guard = <A extends unknown[], R>(run: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => { hit(); return run(...a) }
  return { io: { ...fsIo, writeTextAtomic: guard(fsIo.writeTextAtomic), rm: guard(fsIo.rm) }, writes: () => n }
}
const recordsIn = async (m: Machine): Promise<number> => (await m.synced.list('registros')).filter((f) => f.path.endsWith('/registro.json')).length

test('cut at each write: the old record is the good one until the first record is there, and a next try ends the same', async () => {
  const clean = machine('machine-a')
  await smallHome(clean.home)
  const whole = await migrate(clean)
  assert.equal(whole.use, 'new')
  const want = await folderOf(clean)
  const seen = new Set<string>()
  let cuts = 0
  for (let at = 1; ; at++) {
    const m = machine('machine-a')
    await smallHome(m.home)
    const before = await printOf(join(m.home, 'issues'))
    const { io } = dying(m, at)
    const r = await migrate({ ...m, home: m.home, synced: m.synced, io })
    if (!r.stopped) break
    cuts++
    seen.add(`${r.phase}:${r.use}`)
    if (await recordsIn(m) > 0) assert.notEqual(r.use, 'old', `${at}`)
    if (r.use === 'old') assert.equal(await recordsIn(m), 0, `${at}`)
    m.restart()
    const again = await migrate(m)
    assert.deepEqual([again.stopped, again.use, again.phase, again.late], [undefined, 'new', 'done', undefined], `${at} ${r.phase}`)
    assert.deepEqual(await folderOf(m), want, `${at} ${r.phase}`)
    assert.equal(await printOf(join(m.home, 'issues')), before, `${at}`)
    if (at % 10 === 0) { const now = await newStore(m); await assertSame(await reading(m.home), now, IDS); await now.dispose() }
  }
  assert.ok(cuts > 30, String(cuts))
  for (const p of ['build:old', 'scan:old', 'carry:old', 'records:none', 'mark:none']) assert.ok(seen.has(p), `${p} in ${[...seen].join(' ')}`)
})

test('cut twice, and the original changed before the first record: the next try carries what it is now, with nothing of before', async () => {
  const m = machine('machine-a')
  await smallHome(m.home)
  let at = 1
  for (; ; at++) { const r = await migrate({ ...m, home: m.home, synced: m.synced, io: dying(m, at).io }); m.restart(); if (r.phase === 'carry' && (await m.synced.list('registros')).length > 5) break }
  // The attachment has another content: another id, and the file of the first is gone.
  const path = join(m.home, 'issues', IDS[0]!, 'attachments', 'a.txt')
  await writeFile(path, 'outro')
  const r = await migrate(m)
  assert.equal(r.use, 'new')
  assert.equal((await m.synced.list(`registros/${IDS[0]!}/anexos`)).length, 1)
  await assertSame(await reading(m.home), await newStore(m), IDS)
})

test('cut after a record: what another machine changed meanwhile stays', async () => {
  const [m, other] = [machine('machine-a'), machine('machine-b')]
  await smallHome(m.home)
  for (let at = 1; await recordsIn(m) === 0; at++) { await migrate({ ...m, home: m.home, synced: m.synced, io: dying(m, at).io }); m.restart() }
  await other.arrive(m)
  const [path] = (await other.synced.list('registros')).map((f) => f.path).filter((p) => p.endsWith('partes/etiquetas.json'))
  const was = await other.synced.readText(path!)
  await other.synced.write(path!, was.replace('"v": 1', '"v": 1 '), { was })
  await m.arrive(other)
  const r = await migrate(m)
  assert.deepEqual([r.stopped, r.use, await recordsIn(m)], [undefined, 'new', 2])
  assert.match(await m.synced.readText(path!), /"v": 1 \n/)
})
