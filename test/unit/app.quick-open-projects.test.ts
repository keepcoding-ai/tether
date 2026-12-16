// Ctrl+P in the other projects: the lists that outlive the box, the one ranking over all of them, the budget, and the
// service's second worker thread. The index runs here without threads, with the clock, the lister and the roots injected.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FileIndex, type FileList, listFiles, rankFiles, fileEntry } from '../../app/main/file-index.ts'
import { LIST_FRESH_MS, ProjectIndex, type ProjectIndexOptions } from '../../app/main/file-index-projects.ts'
import type { ProjectRef, QuickOpenResult } from '../../app/shared/quick-open.ts'
import { QuickOpenService } from '../../extensions/quick-open/service.ts'

const BASE = join(tmpdir(), 'qo-projects')
const ref = (name: string): ProjectRef => ({ path: join(BASE, name), name })
const native = (p: string): string => p.split('/').join(sep)

/** An index over folders that exist only in `disk`; a root in `held` is listed only when its release is called. */
function rig(disk: Record<string, string[]>, opts: ProjectIndexOptions = {}) {
  const state = { now: 1_000_000, calls: [] as string[], atOnce: 0, peak: 0 }
  const held = new Map<string, () => void>()
  const hold = new Set<string>()
  const list: typeof listFiles = async (root, o = {}): Promise<FileList> => {
    const name = root.slice(BASE.length + 1).split(sep).join('/')
    state.calls.push(name)
    state.peak = Math.max(state.peak, ++state.atOnce)
    if (hold.has(name)) await new Promise<void>(go => held.set(name, go))
    state.atOnce--
    const all = disk[name]
    if (!all) throw new Error(`${name} falhou`)
    const max = o.max ?? Infinity
    return { files: all.slice(0, max).map(native), source: 'walk', truncated: all.length > max, ms: 1 }
  }
  const index = new ProjectIndex({ list, now: () => state.now, roots: async projects => [...projects], ...opts })
  return { index, state, hold, release: (name: string): void => { hold.delete(name); held.get(name)?.(); held.delete(name) } }
}

const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)) }
const shown = (r: QuickOpenResult | null): string[] => r!.files.map(f => `${f.project!.name}:${f.description ? `${f.description.split(sep).join('/')}/` : ''}${f.label}`)
const ACTIVE = join(BASE, 'active')

test('other projects: results of two projects are ranked together, each with its project', async () => {
  const a = ['src/readme-notes.txt', 'docs/deep/readme.md', 'x.ts']
  const b = ['readme.md', 'lib/are-add-me.ts', 'src/readmes.ts']
  const { index } = rig({ a, b })
  const projects = [ref('a'), ref('b')]
  index.open(projects, ACTIVE)
  const first = (await index.search(projects, ACTIVE, 'readme'))!
  assert.deepEqual([first.files.length, first.pending], [0, true]) // nothing listed yet
  await settle()
  const r = (await index.search(projects, ACTIVE, 'readme'))!
  assert.equal(r.pending, false)
  assert.equal(r.total, 6)
  assert.equal(r.root, ACTIVE)
  assert.deepEqual(r.recent, [])
  // The order is the one a single list holding every file gets.
  const one = rankFiles([...a, ...b].map(p => fileEntry(native(p))), 'readme').best.map(m => m.entry.rel.split(sep).join('/'))
  assert.deepEqual(shown(r).map(s => s.slice(2)), one)
  assert.equal(shown(r)[0], 'b:readme.md')
  const deep = r.files.find(f => f.path === join(BASE, 'a', 'docs', 'deep', 'readme.md'))!
  assert.deepEqual(deep.project, ref('a'))
  assert.equal(deep.description, native('docs/deep'))
  assert.ok(deep.labelMatch.length > 0)
  // The maximum is over all the projects; an empty query asks for nothing.
  assert.deepEqual(shown(await index.search(projects, ACTIVE, 'readme', 2)), shown(r).slice(0, 2))
  const empty = (await index.search(projects, ACTIVE, '  '))!
  assert.deepEqual([empty.files.length, empty.pending], [0, false])
  index.dispose()
})

test('other projects: what is inside the active root never appears when an outer root contains it', async () => {
  const inside = Array.from({ length: 6 }, (_, i) => `apps/main/note${i}.md`)
  const { index } = rig({ outer: [...inside, 'apps/main2/note.md', 'docs/some-note.md'], 'outer/apps/main/ignored': ['note.md'] })
  const projects = [ref('outer'), { path: join(BASE, 'outer', 'apps', 'main', 'ignored'), name: 'ignored' }]
  const active = join(BASE, 'outer', 'apps', 'main')
  index.open(projects, active)
  await settle()
  const r = await index.search(projects, active, 'note', 2)
  // `ignored` is inside the active root, and is a root because the active listing leaves it out.
  assert.deepEqual(shown(r).sort(), ['ignored:note.md', 'outer:apps/main2/note.md'])
  index.dispose()
})

test('other projects: the lists survive the box closing and are read again only when old, the old one answering meanwhile', async () => {
  const disk: Record<string, string[]> = { a: ['one.ts'], b: ['b.ts'] }
  const { index, state, hold, release } = rig(disk)
  const projects = [ref('a'), ref('b')]
  index.open(projects, ACTIVE)
  await settle()
  index.close()
  disk['a'] = ['one.ts', 'onetwo.ts']

  state.now += LIST_FRESH_MS - 1
  index.open(projects, ACTIVE)
  await settle()
  assert.deepEqual(state.calls, ['a', 'b'])
  assert.deepEqual(shown(await index.search(projects, ACTIVE, 'one')), ['a:one.ts'])
  index.close()

  state.now += 2
  hold.add('a')
  index.open(projects, ACTIVE)
  // Before the roots are decided the previous ones answer.
  assert.deepEqual(shown(await index.search(projects, ACTIVE, 'one')), ['a:one.ts'])
  await settle()
  assert.deepEqual(state.calls, ['a', 'b', 'a', 'b'])
  const during = await index.search(projects, ACTIVE, 'one')
  assert.deepEqual([shown(during), during!.pending], [['a:one.ts'], true])
  release('a')
  await settle()
  const after = await index.search(projects, ACTIVE, 'one')
  assert.deepEqual([shown(after), after!.pending], [['a:one.ts', 'a:onetwo.ts'], false])

  // A root no longer wanted is dropped; wanted again, it is listed again.
  index.open([ref('b')], ACTIVE)
  await settle()
  assert.deepEqual(shown(await index.search([ref('b')], ACTIVE, 'one')), [])
  index.open(projects, ACTIVE)
  await settle()
  assert.deepEqual(state.calls, ['a', 'b', 'a', 'b', 'a'])
  index.dispose()
})

test('other projects: the previous roots answer only while still known and outside the new active root', async () => {
  const roots = [ref('a'), ref('a/in'), ref('b'), ref('c')]
  let decide: (r: ProjectRef[]) => void = () => undefined
  let held = false
  const { index } = rig({ a: ['x.ts'], 'a/in': ['x.ts'], b: ['x.ts'], c: ['x.ts'] }, {
    roots: projects => (held ? new Promise(r => { decide = r }) : Promise.resolve([...projects])),
  })
  index.open(roots, ACTIVE)
  await settle()
  assert.equal((await index.search(roots, ACTIVE, 'x'))!.files.length, 4)
  held = true
  const now = [ref('a'), ref('a/in'), ref('c')]
  index.open(now, ref('a').path)
  const r = await index.search(now, ref('a').path, 'x')
  assert.deepEqual([shown(r), r!.pending], [['c:x.ts'], true])
  decide([ref('a/in'), ref('c')])
  await settle()
  assert.deepEqual(shown(await index.search(now, ref('a').path, 'x')).sort(), ['a/in:x.ts', 'c:x.ts'])
  index.dispose()
})

test('other projects: at most two listings at once, in the order given', async () => {
  const names = ['a', 'b', 'c', 'd', 'e']
  const { index, state, hold, release } = rig(Object.fromEntries(names.map(n => [n, [`${n}.ts`]])), { max: 10 })
  for (const n of names) hold.add(n)
  index.open(names.map(ref), ACTIVE)
  await settle()
  assert.deepEqual(state.calls, ['a', 'b'])
  release('b')
  await settle()
  assert.deepEqual(state.calls, ['a', 'b', 'c'])
  for (const n of ['a', 'c', 'd', 'e']) { release(n); await settle() }
  assert.deepEqual(state.calls, names)
  assert.equal(state.peak, 2)
  index.dispose()
})

test('other projects: the budget leaves the remaining roots out and says so', async () => {
  const files = (n: number): string[] => Array.from({ length: n }, (_, i) => `f${i}.ts`)
  const { index, state } = rig({ a: files(6), b: files(6), c: files(1) }, { budget: 10 })
  const projects = [ref('a'), ref('b'), ref('c')]
  index.open(projects, ACTIVE)
  await settle()
  const r = (await index.search(projects, ACTIVE, 'f'))!
  assert.deepEqual([r.total, r.truncated, r.pending], [10, true, false])
  assert.deepEqual(state.calls, ['a', 'b'])
  // Room again: the root left out is listed.
  index.open([ref('a'), ref('c')], ACTIVE)
  await settle()
  const s = (await index.search([ref('a'), ref('c')], ACTIVE, 'f'))!
  assert.deepEqual([s.total, s.truncated], [7, false])
  index.dispose()
})

test('other projects: a root that fails is skipped, and a failed re-reading keeps the old list', async t => {
  t.mock.method(console, 'error', () => undefined)
  const disk: Record<string, string[]> = { good: ['x.ts'] }
  const { index, state } = rig(disk)
  const projects = [ref('bad'), ref('good')]
  index.open(projects, ACTIVE)
  await settle()
  const r = (await index.search(projects, ACTIVE, 'x'))!
  assert.deepEqual([shown(r), r.pending, r.error], [['good:x.ts'], false, undefined])
  delete disk['good']
  disk['bad'] = ['x.ts']
  state.now += LIST_FRESH_MS + 1
  index.open(projects, ACTIVE)
  await settle()
  assert.deepEqual(shown(await index.search(projects, ACTIVE, 'x')).sort(), ['bad:x.ts', 'good:x.ts'])
  index.dispose()
})

test('other projects: with shard workers the answer is the same, also after the caches are dropped; a newer search drops the older', async () => {
  const names = ['index.ts', 'main.ts', 'README.md', 'claude.md', 'appMain.ts']
  const files = (p: string): string[] => Array.from({ length: 900 }, (_, i) => `${p}${i % 23}/mod${i % 41}/${i}-${names[i % names.length]}`)
  const disk = { a: files('a'), outer: files('in'), small: ['main.ts'] }
  const projects = ['a', 'outer', 'small'].map(ref)
  const active = join(BASE, 'outer', 'in3')
  const path = fileURLToPath(new URL('../../app/main/file-index-shard-worker.ts', import.meta.url))
  const serial = rig(disk).index
  const par = rig(disk, { shards: { path, size: 2 }, parallelMin: 100 }).index
  try {
    for (const i of [serial, par]) i.open(projects, active)
    await settle()
    let seq = 0
    for (const q of ['m', 'ma', 'main', 'md', 'in3', 'a1 main', 'zzz']) {
      par.noteLatest(++seq)
      const [a, b] = [await serial.search(projects, active, q, 512), await par.search(projects, active, q, 512, seq)]
      assert.deepEqual(b?.files, a?.files, q)
      assert.equal(b?.total, 1801)
      if (q === 'main') par.close()
    }
    const older = par.search(projects, active, 'main', 512, seq + 1)
    par.noteLatest(seq + 2)
    const newer = par.search(projects, active, 'mai', 512, seq + 2)
    assert.equal(await older, null)
    assert.ok((await newer)!.files.length > 0)
  } finally { serial.dispose(); par.dispose() }
})

test('a list read again beside the one in use leaves the active session alone', async () => {
  const calls: (number | undefined)[] = []
  const index = new FileIndex({ list: async (_root, o) => { calls.push(o?.max); return { files: ['a.ts'], source: 'walk', truncated: false, ms: 1 } } })
  index.refresh(ACTIVE)
  await index.reread(ref('b').path, 7)
  await index.list(ACTIVE)
  assert.deepEqual(index.search(ACTIVE, 'a').files.map(f => f.label), ['a.ts'])
  index.close(ACTIVE)
  assert.equal((await index.best(ref('b').path, 'a', 5, 0))?.length, 1)
  assert.equal((await index.best(ACTIVE, 'a', 5, 0))?.length, 0)
  index.forget(ref('b').path)
  assert.equal((await index.best(ref('b').path, 'a', 5, 0))?.length, 0)
  assert.deepEqual(calls, [undefined, 7])
  index.dispose()
})

// ---------- the service, with the real worker ----------

function folders(): { base: string; projects: ProjectRef[]; done: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'tether-qo-others-'))
  for (const p of ['active/readme.md', 'one/docs/readme.md', 'two/src/readme.ts']) { mkdirSync(dirname(join(base, p)), { recursive: true }); writeFileSync(join(base, p), 'x') }
  return { base, projects: ['active', 'one', 'two'].map(name => ({ path: join(base, name), name })), done: () => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
}

const WORKER = fileURLToPath(new URL('../../app/main/file-index-worker.ts', import.meta.url))
const REPO = fileURLToPath(new URL('../..', import.meta.url))
const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function untilDone(ask: () => Promise<QuickOpenResult | null>): Promise<QuickOpenResult> {
  for (let i = 0; i < 600; i++) {
    const r = await ask()
    assert.ok(r)
    assert.equal(r.error, undefined)
    if (!r.pending) return r
    await pause(50)
  }
  throw new Error('still pending')
}

test('service: the other projects answer beside the active search, a newer query replaces the older, and idle ends the thread', async () => {
  const t = folders()
  const service = new QuickOpenService(WORKER, REPO, { othersIdleMs: 300 })
  // The thread's lists are gone when the first answer after the box opens again is an empty, pending one.
  try {
    const active = join(t.base, 'active')
    service.refresh(active, t.projects)
    const [mine, others] = await Promise.all([
      untilDone(() => service.search(active, 'readme', [])),
      untilDone(() => service.searchOthers(active, 'readme', t.projects)),
    ])
    assert.deepEqual(mine.files.map(f => [f.path, f.project]), [[join(active, 'readme.md'), undefined]])
    assert.deepEqual(others.files.map(f => f.project?.name).sort(), ['one', 'two'])

    const older = service.searchOthers(active, 'read', t.projects)
    const activeInFlight = service.search(active, 'read', [])
    const newer = service.searchOthers(active, 'readme.ts', t.projects)
    assert.equal(await older, null)
    assert.deepEqual((await newer)?.files.map(f => f.label), ['readme.ts'])
    assert.equal((await activeInFlight)?.files.length, 1) // another channel's newer query does not replace it

    // Closed and opened again before the delay, the lists are still there.
    service.end()
    service.refresh(active, t.projects)
    assert.equal((await service.searchOthers(active, 'readme', t.projects))?.files.length, 2)
    await pause(600) // open: the countdown does not run
    assert.equal((await service.searchOthers(active, 'readme', t.projects))?.files.length, 2)
    service.end()
    await pause(600)
    service.refresh(active, t.projects)
    const cold = await service.searchOthers(active, 'readme', t.projects)
    assert.deepEqual([cold?.files.length, cold?.pending], [0, true])
    assert.equal((await untilDone(() => service.search(active, 'readme', []))).files.length, 1)
  } finally { service.dispose(); await pause(200); t.done() }
})

test('service: a worker that does not load answers searchOthers with the reason', async t => {
  t.mock.method(console, 'error', () => undefined)
  const service = new QuickOpenService(join(tmpdir(), 'missing-worker.cjs'), tmpdir())
  const r = await service.searchOthers(tmpdir(), 'x', [ref('a')])
  assert.ok(r?.error)
  service.dispose()
})
