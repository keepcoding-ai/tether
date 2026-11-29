import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { EffortWork } from '../../src/core/sync/codecs/efforts.ts'
import { createDiskPorts, machineIdPath, readMachineId } from '../../src/core/sync/disk-ports.ts'
import { readEffortsWork, writeEffortsPlan } from '../../src/core/sync/efforts-disk.ts'
import { createSyncEngine, type SyncEngine } from '../../src/core/sync/engine.ts'
import { writePlaceMap } from '../../src/core/sync/places.ts'
import { createGitProvider } from '../../src/core/sync/providers/git.ts'
import type { ActivityEntry, Decision, Effort } from '../../extensions/efforts/rules.ts'

let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-sync-efforts-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

interface Box { name: string; base: string; home: string; dir: string; engine: SyncEngine }

const T = (n: number): string => `2026-11-29T10:00:${String(n).padStart(2, '0')}.000Z`

function newDesk(id: string, name: string): Record<string, unknown> {
  return { id, name, frames: { grid: { root: { type: 'leaf', data: { id: 'f1' } } }, views: { f1: { grid: { root: { type: 'leaf', data: { views: [] } } }, panels: {} } } } }
}

function box(name: string, bare: string): Box {
  const base = join(root, `${name}-${++seq}`)
  const b: Box = { name, base, home: join(base, 'tether'), dir: join(base, 'sync'), engine: undefined as never }
  const user = join(base, 'user')
  for (const d of [b.home, b.dir, user, join(base, 'userhome')]) mkdirSync(d, { recursive: true })
  let n = 0
  b.engine = createSyncEngine({
    dir: b.dir,
    home: b.home,
    provider: createGitProvider({ dir: b.dir, url: bare, trashDir: join(base, 'trash'), machine: name, now: () => Date.UTC(2026, 10, 29) }),
    ports: createDiskPorts({ home: b.home, userDir: user }),
    opts: { homedir: join(base, 'userhome'), newUid: () => `${name}${++n}` },
  })
  return b
}

const effort = (id: string, over: Partial<Effort> = {}): Effort => ({
  id, title: 'Primeiro', status: 'queued', owner: '', ownerName: '', labels: [], created: T(0), createdBy: 'user', createdByName: 'Guga', updated: T(0), updatedBy: 'user', updatedByName: 'Guga', ...over,
})
const entry = (at: string, field: string, to?: string): ActivityEntry => ({ at, by: 'user', byName: 'Guga', kind: 'change', field, ...(to ? { to } : {}) })

function put(home: string, w: EffortWork): void { writeEffortsPlan(home, { efforts: { [w.effort.id]: w } }) }
function edit(home: string, id: string, at: string, field: string, fn: (w: EffortWork) => void): void {
  const w = readEffortsWork(home)!.efforts[id]!
  fn(w)
  w.effort.updated = at
  w.activity.push(entry(at, field))
  put(home, w)
}
const effortOf = (b: Box, id: string): EffortWork => readEffortsWork(b.home)!.efforts[id]!
const folderOf = (b: Box, id: string): string => join(b.home, 'efforts', id)
const fileText = (b: Box, id: string, name: string): string => readFileSync(join(folderOf(b, id), name), 'utf8')
/** The log as data: the wire sorts the keys of a line, so the text of a line may differ in key order only. */
const logOf = (b: Box, id: string): unknown[] => fileText(b, id, 'activity.jsonl').split('\n').map((l) => l.trim()).filter((l) => l !== '').map((l) => JSON.parse(l) as unknown)

describe('efforts travel between two homes through a bare remote', () => {
  test('create, receive, edit apart, sync both ways: the two end equal and nothing is lost', async () => {
    const bare = join(root, `remote-${++seq}.git`)
    execFileSync('git', ['init', '-q', '-b', 'main', '--bare', bare])
    const a = box('a', bare)
    const b = box('b', bare)
    const aProj = join(a.base, 'proj')
    const bProj = join(b.base, 'proj')
    for (const [h, desk] of [[a.home, 'desk-1'], [b.home, 'desk-9']] as const) writeFileSync(join(h, 'layout.json'), JSON.stringify({ v: 4, desks: [newDesk(desk, `Mesa ${desk}`)], activeDesk: desk }))
    writePlaceMap(a.home, { proj: aProj, onlya: join(a.base, 'only-a') })
    writePlaceMap(b.home, { proj: bProj })
    assert.ok(existsSync(machineIdPath(a.home)), 'the ports make the machine id once')
    assert.equal(readMachineId(a.home), readMachineId(a.home))
    assert.notEqual(readMachineId(a.home), readMachineId(b.home))

    // A: an effort with a decision, an activity, two repositories and a label.
    const d1: Decision = { id: 'd1', question: 'Qual banco?', options: ['pg', 'sqlite'], askedBy: 'user', askedByName: 'Guga', askedAt: T(2) }
    put(a.home, {
      effort: effort('e_aaa1', { desk: 'desk-1', code: [{ repo: { place: 'proj', rel: 'app' }, branch: 'feat/x' }, { repo: { place: 'onlya', rel: 'lib' }, branch: 'main' }] }),
      body: 'corpo de A\n',
      decisions: [d1],
      activity: [entry(T(0), 'created', 'Primeiro'), { at: T(2), by: 'user', byName: 'Guga', kind: 'change', field: 'decision', to: 'd1: Qual banco?' }],
      attachments: [],
    })
    mkdirSync(join(folderOf(a, 'e_aaa1'), 'attachments'), { recursive: true })
    writeFileSync(join(folderOf(a, 'e_aaa1'), 'attachments', 'nota.txt'), 'olá')
    writeFileSync(join(a.home, 'efforts', 'labels.json'), JSON.stringify({ version: 1, labels: [{ id: 'l_aaa1', text: 'urgente', fg: '#000000', bg: '#ffeeee' }] }))

    await a.engine.connect()
    const rb = await b.engine.connect()
    assert.equal(rb.applied.efforts, true)
    assert.deepEqual(rb.unmappedPlaces, ['onlya'], 'the place with no folder here is only reported')

    const got = effortOf(b, 'e_aaa1')
    const arrivedDesk = (JSON.parse(readFileSync(join(b.home, 'layout.json'), 'utf8')).desks as { id: string; name: string }[]).find((d) => d.name === 'Mesa desk-1')!.id
    assert.equal(got.effort.desk, arrivedDesk, 'the desk came back as the local desk of the same uid')
    assert.equal(got.body, 'corpo de A\n')
    assert.deepEqual(got.decisions, [d1])
    assert.equal(got.activity.length, 2)
    assert.deepEqual(got.effort.code!.map((c) => c.repo), [{ place: 'proj', rel: 'app' }, { place: 'onlya', rel: 'lib' }])
    assert.deepEqual(JSON.parse(readFileSync(join(b.home, 'efforts', 'labels.json'), 'utf8')).labels.map((l: { id: string }) => l.id), ['l_aaa1'])
    assert.equal(existsSync(join(folderOf(b, 'e_aaa1'), 'attachments')), false, 'only the manifest travels')
    const names = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).split('\n').filter(Boolean)
    assert.ok(names.includes('efforts/e_aaa1.json') && names.includes('effort-activity/e_aaa1.json') && names.includes('effort-labels/l_aaa1.json'))
    const wire = JSON.parse(execFileSync('git', ['--git-dir', bare, 'show', 'main:efforts/e_aaa1.json'], { encoding: 'utf8' })) as { attachments: { name: string; size: number; sha256: string }[] }
    assert.deepEqual(wire.attachments.map((f) => [f.name, f.size, f.sha256.length]), [['nota.txt', 4, 64]])
    assert.doesNotMatch(execFileSync('git', ['--git-dir', bare, 'show', 'main:efforts/e_aaa1.json'], { encoding: 'utf8' }), /[A-Za-z]:[\\/]|tether-sync-efforts/)

    // Apart: B edits the title, A edits the body and asks a second question.
    edit(b.home, 'e_aaa1', T(10), 'title', (w) => { w.effort.title = 'Título de B' })
    edit(a.home, 'e_aaa1', T(11), 'body', (w) => { w.body = 'corpo novo de A\n' })
    await a.engine.sync()
    const rb2 = await b.engine.sync()
    assert.equal(rb2.applied.efforts, true)
    assert.ok(rb2.reexport?.includes('efforts/e_aaa1'), 'B merged and sent the result back')
    await a.engine.sync()
    for (const id of ['e_aaa1']) {
      assert.equal(effortOf(a, id).effort.title, 'Título de B')
      assert.equal(effortOf(b, id).body, 'corpo novo de A\n')
      assert.equal(fileText(a, id, 'EFFORT.md').replace(/^desk:.*\n/m, ''), fileText(b, id, 'EFFORT.md').replace(/^desk:.*\n/m, ''), 'the same effort on both')
      assert.deepEqual(logOf(a, id), logOf(b, id))
      assert.equal(fileText(a, id, 'decisions.json'), fileText(b, id, 'decisions.json'))
    }
    assert.equal(effortOf(a, 'e_aaa1').activity.length, 4)
    assert.equal(readdirSync(folderOf(b, 'e_aaa1')).some((n) => n.includes('conflito')), false, 'no body conflict: only one side wrote it')

    // Both write the body and ask a question with the same number: the newer body wins, the older stays in a file, both questions live.
    edit(a.home, 'e_aaa1', T(20), 'body', (w) => {
      w.body = 'versão de A\n'
      w.decisions.push({ id: 'd2', question: 'A pergunta?', askedBy: 'user', askedByName: 'Guga', askedAt: T(20) })
    })
    edit(b.home, 'e_aaa1', T(21), 'body', (w) => {
      w.body = 'versão de B\n'
      w.decisions.push({ id: 'd2', question: 'B pergunta?', askedBy: 'user', askedByName: 'Guga', askedAt: T(21) })
    })
    await a.engine.sync()
    const rb3 = await b.engine.sync()
    assert.deepEqual(rb3.bodyConflicts, ['e_aaa1'])
    await a.engine.sync()
    const fa = effortOf(a, 'e_aaa1')
    const fb = effortOf(b, 'e_aaa1')
    assert.equal(fa.body, 'versão de B\n')
    assert.equal(fb.body, 'versão de B\n')
    const lost = readdirSync(folderOf(b, 'e_aaa1')).filter((n) => n.startsWith('EFFORT.conflito-'))
    assert.equal(lost.length, 1)
    assert.equal(fileText(b, 'e_aaa1', lost[0]!), 'versão de A\n', 'the loser is kept')
    assert.deepEqual(fa.decisions.map((d) => d.question), fb.decisions.map((d) => d.question))
    assert.deepEqual(fa.decisions.map((d) => d.id), ['d1', 'd2', 'd3'])
    assert.deepEqual(new Set(fa.decisions.map((d) => d.question)), new Set(['Qual banco?', 'A pergunta?', 'B pergunta?']))
    assert.deepEqual(logOf(a, 'e_aaa1'), logOf(b, 'e_aaa1'))
    assert.ok(fa.activity.some((e) => e.kind === 'note' && /Conflito no corpo/.test(e.text ?? '')), 'the conflict is in the activity of both')

    // A quiet round writes nothing and changes nothing.
    const quiet = await a.engine.sync()
    assert.deepEqual([quiet.written, quiet.applied.efforts === true, quiet.reexport], [[], false, undefined])
    const quietB = await b.engine.sync()
    assert.deepEqual([quietB.written, quietB.applied.efforts === true, quietB.reexport], [[], false, undefined])
  })
})
