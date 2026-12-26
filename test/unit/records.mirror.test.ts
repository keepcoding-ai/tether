// The mirror between a working copy and what travels (src/daemon/records/mirror.ts), over the real api.synced of a test machine
// (synced-machine.ts): who changed, a cut at every write of every case, two machines until they rest, the change under our feet.
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fsIo, fsSyncedDisk } from '../../src/daemon/ext-io.ts'
import { Held, openMirror, type Answer, type Conflict, type Files, type Mirror, type MirrorReport, type MirrorThings, type State } from '../../src/daemon/records/mirror.ts'
import { machine, type Machine } from './synced-machine.ts'

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const text = (b: Uint8Array | undefined): string => new TextDecoder().decode(b)
const missing = (e: unknown): undefined => { if ((e as { code?: string }).code === 'ENOENT') return undefined; throw e }
const json = (v: unknown): Uint8Array => bytes(`${JSON.stringify(v)}\n`)

/** Called before each write of the working copy and of the local area. */
type Hit = (what: string) => void | Promise<void>
type Decide = (c: Conflict) => Answer
const both: Decide = (c) => ({ stays: 'theirs', ...(c.ours === 'removed' ? {} : { beside: { id: `x_${c.key.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`, copy: c.ours } }) })
const ours: Decide = () => ({ stays: 'ours' })

/** A folder with a file per thing, and another where the removed ones go. */
function folderThings(m: Machine, hit: Hit): Pick<MirrorThings, 'list' | 'read' | 'write'> & { read: (id: string) => Promise<State | undefined> } {
  const file = (id: string): string => join(m.home, 'work', id)
  const gone = (id: string): string => join(m.home, 'removed', id)
  return {
    list: async () => (await fsSyncedDisk.list(join(m.home, 'work'))).map((f) => ({ id: f.path, size: f.size, mtimeMs: f.mtimeMs })),
    read: async (id) => {
      const b = await readFile(file(id)).catch(missing)
      return b ? { bytes: b } : await stat(gone(id)).catch(missing) ? 'removed' : undefined
    },
    write: async (id, to, was) => {
      await hit(`work ${id}`)
      if (to !== 'removed') { await fsIo.writeBytes(file(id), to.bytes, { was: was === 'removed' || was === null ? null : was.bytes }); return }
      if (was === null || was === 'removed' || !(await readFile(file(id))).equals(was.bytes)) throw Object.assign(new Error('mudou'), { code: 'changed' })
      await mkdir(join(m.home, 'removed'), { recursive: true })
      await rename(file(id), gone(id))
    },
  }
}

/** A note: raw text, and a part that says it was removed. */
function notes(m: Machine, hit: Hit, decide: Decide): MirrorThings {
  return {
    ...folderThings(m, hit),
    toFiles: (id, s, there) => {
      if (s !== 'removed' && text(s.bytes).includes('SEGREDO')) throw new Held('parece um segredo')
      return new Map([
        ['partes/nome.json', json(s === 'removed' ? { removed: true } : {})],
        ...(s === 'removed' ? [] : [['partes/texto.md', s.bytes] as const]),
        ['registro.json', there.get('registro.json') ?? json({ id, maquina: m.id })],
      ])
    },
    fromFiles: (_, files) => {
      if (!files.has('registro.json')) return 'waiting'
      if ((JSON.parse(text(files.get('partes/nome.json'))) as { removed?: boolean }).removed) return 'removed'
      return { bytes: files.get('partes/texto.md')! }
    },
    conflict: decide,
  }
}

interface Board { name: string; filter: string; view: string; fold: number }
const boardOf = (b: Uint8Array): Board => JSON.parse(text(b)) as Board
/** A board: one JSON that is several files, with a field that is only of this machine. */
function boards(m: Machine, hit: Hit, decide: Decide): MirrorThings {
  const PARTS = ['filter', 'name', 'view'] as const
  return {
    ...folderThings(m, hit),
    said: (_, w) => { const { fold: _f, ...rest } = boardOf(w.bytes); return JSON.stringify(rest) },
    toFiles: (id, s, there) => new Map([
      ...(s === 'removed' ? [] : PARTS.map((p) => [`partes/${p}.json`, json(boardOf(s.bytes)[p])] as const)),
      ['registro.json', there.get('registro.json') ?? json({ id })],
    ]),
    fromFiles: (_, files, here) => {
      if (!files.has('registro.json')) return 'waiting'
      const of = (p: string): string => JSON.parse(text(files.get(`partes/${p}.json`))) as string
      const fold = here === undefined || here === 'removed' ? 0 : boardOf(here.bytes).fold
      return { bytes: json({ name: of('name'), filter: of('filter'), view: of('view'), fold } satisfies Board) }
    },
    conflict: decide,
  }
}
type Kind = typeof notes

const none: Hit = () => {}
/** A new process over the same home. */
function mirror(m: Machine, kind: Kind = notes, decide: Decide = both, hit: Hit = none, change: Partial<MirrorThings> = {}): Mirror {
  return openMirror({
    synced: m.synced, local: join(m.home, 'note-local'), things: { ...kind(m, hit, decide), ...change },
    io: {
      ...fsIo,
      writeTextAtomic: async (p, t) => { await hit(`local ${p}`); await fsIo.writeTextAtomic(p, t) },
      writeBytes: async (p, b, options) => { await hit(`antes ${p}`); return fsIo.writeBytes(p, b, options) },
    },
  })
}
const work = (m: Machine, id: string): string => join(m.home, 'work', id)
async function save(m: Machine, id: string, content: string): Promise<void> {
  await mkdir(join(m.home, 'work'), { recursive: true })
  await writeFile(work(m, id), content)
}
async function removeIt(m: Machine, id: string): Promise<void> {
  await mkdir(join(m.home, 'removed'), { recursive: true })
  await rename(work(m, id), join(m.home, 'removed', id))
}
async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const f of await fsSyncedDisk.list(dir)) out[f.path] = await readFile(join(dir, f.path), 'utf8')
  return out
}
const working = (m: Machine): Promise<Record<string, string>> => tree(join(m.home, 'work'))
const before = async (m: Machine): Promise<string[]> => Object.values(await tree(join(m.home, 'note-local', 'antes'))).sort()
const quiet = (r: MirrorReport): void => assert.deepEqual(r, { sent: [], brought: [], conflicts: [], missing: [], waiting: [], moving: [], stopped: [] })
const fine = (r: MirrorReport): MirrorReport => { assert.deepEqual([r.stopped, r.moving, r.waiting, r.missing], [[], [], [], []]); return r }

/** Two machines that have the thing `n` with the same content. */
async function pair(content: string, kind: Kind = notes): Promise<[Machine, Machine]> {
  const [a, b] = [machine('machine-a'), machine('machine-b')]
  await save(a, 'n', content)
  fine(await mirror(a, kind).run())
  await b.arrive(a)
  fine(await mirror(b, kind).run())
  return [a, b]
}

interface Case { kind?: Kind; decide?: Decide; make: () => Promise<Machine>; after: (m: Machine, r: MirrorReport) => Promise<void> }
const board = (name: string, filter = 'f', view = 'v', fold = 0): string => text(json({ name, filter, view, fold }))
/** The machine whose version lost: `mine` was sent, and `theirs` got to the remote first. */
async function losing(base: string, mine: string, theirs: string, kind: Kind = notes): Promise<Machine> {
  const [a, b] = await pair(base, kind)
  await save(a, 'n', mine); fine(await mirror(a, kind).run())
  await save(b, 'n', theirs); fine(await mirror(b, kind).run())
  await a.arrive(b)
  assert.ok((await a.synced.conflicts()).length > 0)
  return a
}
const travels = async (m: Machine, id = 'n'): Promise<string> => m.synced.readText(`registros/${id}/partes/texto.md`)

const CASES: Record<string, Case> = {
  'new here': {
    make: async () => { const a = machine('machine-a'); await save(a, 'n', 'um'); return a },
    after: async (m, r) => { assert.deepEqual(r.sent, ['n']); assert.equal(await travels(m), 'um'); assert.deepEqual(await before(m), []) },
  },
  'changed only here': {
    make: async () => { const [a] = await pair('um'); await save(a, 'n', 'dois'); return a },
    after: async (m, r) => { assert.deepEqual(r.sent, ['n']); assert.equal(await travels(m), 'dois') },
  },
  'new there': {
    make: async () => { const [a] = await pair('um'); const c = machine('machine-c'); await c.arrive(a); return c },
    after: async (m, r) => { assert.deepEqual(r.brought, ['n']); assert.deepEqual(await working(m), { n: 'um' }) },
  },
  'changed only there': {
    make: async () => { const [a, b] = await pair('um'); await save(b, 'n', 'dois'); await mirror(b).run(); await a.arrive(b); return a },
    after: async (m, r) => { assert.deepEqual(r.brought, ['n']); assert.deepEqual(await working(m), { n: 'dois' }); assert.deepEqual(await before(m), ['um']) },
  },
  'changed on both, the two stay': {
    make: async () => { const [a, b] = await pair('um'); await save(b, 'n', 'de la'); await mirror(b).run(); await a.arrive(b); await save(a, 'n', 'daqui'); return a },
    after: async (m, r) => {
      const w = await working(m)
      assert.equal(w.n, 'de la')
      assert.deepEqual(Object.values(w).sort(), ['daqui', 'de la'])
      assert.equal(await travels(m, r.conflicts[0]!.beside), 'daqui')
      assert.deepEqual(await before(m), ['daqui'])
    },
  },
  'changed on both, ours stays': {
    decide: ours,
    make: async () => { const [a, b] = await pair('um'); await save(b, 'n', 'de la'); await mirror(b).run(); await a.arrive(b); await save(a, 'n', 'daqui'); return a },
    after: async (m) => { assert.deepEqual(await working(m), { n: 'daqui' }); assert.equal(await travels(m), 'daqui'); assert.deepEqual(await before(m), ['de la']) },
  },
  'equal, and an old base': {
    make: async () => { const [a] = await pair('um'); await save(a, 'n', 'dois'); await a.synced.write('registros/n/partes/texto.md', 'dois', { was: 'um' }); return a },
    after: async (m, r) => { quiet(r); assert.deepEqual(await working(m), { n: 'dois' }); assert.deepEqual(await before(m), []) },
  },
  'ours lost in a sync, the two stay': {
    make: () => losing('um', 'daqui', 'de la'),
    after: async (m) => { const w = await working(m); assert.equal(w.n, 'de la'); assert.deepEqual(Object.values(w).sort(), ['daqui', 'de la']); assert.deepEqual(await before(m), ['daqui']) },
  },
  'ours lost in a sync, and is chosen': {
    decide: ours,
    make: () => losing('um', 'daqui', 'de la'),
    after: async (m) => { assert.deepEqual(await working(m), { n: 'daqui' }); assert.equal(await travels(m), 'daqui') },
  },
  'ours lost in a sync, and the working copy went on from it: one copy only': {
    make: async () => { const a = await losing('um', 'daqui', 'de la'); await save(a, 'n', 'daqui e mais'); return a },
    after: async (m) => { assert.deepEqual(Object.values(await working(m)).sort(), ['daqui e mais', 'de la']); assert.deepEqual(await before(m), ['daqui', 'daqui e mais']) },
  },
  'removed here': {
    make: async () => { const [a] = await pair('um'); await removeIt(a, 'n'); return a },
    after: async (m, r) => { assert.deepEqual(r.sent, ['n']); assert.match(await m.synced.readText('registros/n/partes/nome.json'), /removed/) },
  },
  'removed there': {
    make: async () => { const [a, b] = await pair('um'); await removeIt(b, 'n'); await mirror(b).run(); await a.arrive(b); return a },
    after: async (m, r) => { assert.deepEqual(r.brought, ['n']); assert.deepEqual(await working(m), {}); assert.deepEqual(await before(m), ['um']) },
  },
  'a board changed here in every part': {
    kind: boards,
    make: async () => { const [a] = await pair(board('A'), boards); await save(a, 'n', board('B', 'g', 'w', 3)); return a },
    after: async (m, r) => { assert.deepEqual([r.sent, r.conflicts], [['n'], []]); assert.equal(await m.synced.readText('registros/n/partes/view.json'), '"w"\n') },
  },
  'a board changed on both': {
    kind: boards,
    make: async () => { const [a, b] = await pair(board('A'), boards); await save(b, 'n', board('L', 'l', 'l')); await mirror(b, boards).run(); await a.arrive(b); await save(a, 'n', board('B', 'g', 'w', 3)); return a },
    after: async (m) => { const w = await working(m); assert.equal(w.n, board('L', 'l', 'l', 3)); assert.equal(Object.keys(w).length, 2) },
  },
  'two parts of a board lost together, the two stay': {
    kind: boards,
    make: () => losing(board('A'), board('B', 'g', 'v', 3), board('L', 'l', 'l'), boards),
    after: async (m) => { const w = await working(m); assert.equal(w.n, board('L', 'l', 'l', 3)); assert.deepEqual(Object.values(w).map((x) => boardOf(bytes(x)).name).sort(), ['B', 'L']) },
  },
  'two parts of a board lost together, and are chosen': {
    kind: boards, decide: ours,
    make: () => losing(board('A'), board('B', 'g', 'v', 3), board('L', 'l', 'l'), boards),
    after: async (m) => { assert.deepEqual(await working(m), { n: board('B', 'g', 'l', 3) }) },
  },
}

/** The process dies at the `at`-th write of any kind: that one and every one after it fail. */
function dying(m: Machine, at: number): { hit: Hit; writes: () => number } {
  let n = 0
  const hit = (): void => { if (++n >= at) throw new Error('cut') }
  for (let i = 1; i <= 200; i++) m.beforeWrite(hit, i)
  return { hit, writes: () => n }
}
const sides = async (m: Machine): Promise<unknown> => ({ work: await working(m), there: await tree(m.folder), before: await before(m), lost: (await m.synced.conflicts()).length, removed: await readdir(join(m.home, 'removed')).catch(missing) })

for (const [name, c] of Object.entries(CASES)) {
  test(`${name}; cut at each write, the next pass ends the same, and the one after does nothing`, async () => {
    const clean = await c.make()
    await c.after(clean, fine(await mirror(clean, c.kind, c.decide).run()))
    const want = await sides(clean)
    assert.equal((want as { lost: number }).lost, 0)
    quiet(await mirror(clean, c.kind, c.decide).run())
    let at = 1
    for (; ; at++) {
      const m = await c.make()
      const { hit, writes } = dying(m, at)
      await mirror(m, c.kind, c.decide, hit).run()
      if (writes() < at) break
      m.restart()
      const again = mirror(m, c.kind, c.decide)
      fine(await again.run())
      assert.deepEqual(await sides(m), want, `cut at ${at}`)
      quiet(await again.run())
    }
    assert.ok(at > 1, 'there was something to cut')
  })
}

test('a send cut, and edited again before the next pass: it is still only ours', async () => {
  for (const kind of [notes, boards] as Kind[]) {
    const say = (s: string): string => (kind === notes ? s : board(s, s, s))
    for (let at = 1; ; at++) {
      const [a] = await pair(say('um'), kind)
      await save(a, 'n', say('dois'))
      const { hit, writes } = dying(a, at)
      await mirror(a, kind, both, hit).run()
      if (writes() < at) break
      a.restart()
      await save(a, 'n', say('tres'))
      const r = fine(await mirror(a, kind).run())
      assert.deepEqual([r.sent, r.conflicts, await working(a)], [['n'], [], { n: say('tres') }], `cut at ${at}`)
    }
  }
})

test('two versions of the same file lost in one sync are asked about one by one', async () => {
  const a = await losing('um', 'daqui', 'de la')
  const [stamp] = (await a.synced.conflicts()).map((c) => c.id.split('/')[0]!)
  const late = join(a.home, 'sync-trash', `${stamp}-late`, 'extensions', 'issues', 'registros', 'n', 'partes')
  await mkdir(late, { recursive: true })
  await writeFile(join(late, 'texto.md'), 'daqui, no meio da troca')
  assert.equal((await a.synced.conflicts()).length, 2)
  fine(await mirror(a).run())
  assert.deepEqual(Object.values(await working(a)).sort(), ['daqui', 'daqui, no meio da troca', 'de la'])
  assert.deepEqual(await a.synced.conflicts(), [])
})

test('two machines that write at will rest with the same content, with nothing left to ask, and no text is lost', async () => {
  let seed = 7
  const pick = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
  const [a, b] = [machine('machine-a'), machine('machine-b')]
  const written = new Set<string>()
  for (let round = 0; round < 40; round++) {
    const m = pick(2) ? a : b
    const other = m === a ? b : a
    if (pick(3)) { {
      const [id, now] = [`n${pick(3)}`, `texto ${round} de ${m.id}`]
      written.delete((await working(m))[id] ?? '') // she wrote over it herself
      written.add(now)
      await save(m, id, now)
    } }
    if (pick(2)) fine(await mirror(m).run())
    if (pick(3) === 0) await m.arrive(other)
  }
  for (let i = 0; i < 6; i++) for (const [m, other] of [[a, b], [b, a]] as const) { await m.arrive(other); fine(await mirror(m).run()) }
  assert.deepEqual(await working(a), await working(b))
  assert.deepEqual(await tree(a.folder), await tree(b.folder))
  for (const m of [a, b]) { assert.deepEqual(await m.synced.conflicts(), []); quiet(await mirror(m).run()) }
  assert.ok(Object.keys(await working(a)).length > 3, 'there were conflicts')
  const kept = new Set([...Object.values(await working(a)), ...await before(a), ...await before(b)])
  assert.deepEqual([...written].filter((t) => !kept.has(t)), [])
})

test('two machines where both changed the same: both end with the two versions', async () => {
  const [a, b] = await pair('um')
  await save(a, 'n', 'da a'); await mirror(a).run()
  await save(b, 'n', 'da b'); await mirror(b).run()
  await a.arrive(b)
  await mirror(a).run()
  await b.arrive(a)
  await mirror(b).run()
  assert.deepEqual(Object.values(await working(a)).sort(), ['da a', 'da b'])
  assert.deepEqual(await working(a), await working(b))
})

test('the working copy changes between the reading and the writing: it is looked at again, and nothing unread is written over', async () => {
  const [a, b] = await pair('um')
  await save(b, 'n', 'de la'); await mirror(b).run(); await a.arrive(b)
  let typed = false
  const r = fine(await mirror(a, notes, both, async (what) => { if (what === 'work n' && !typed) { typed = true; await save(a, 'n', 'letra nova') } }).run())
  assert.equal(r.conflicts.length, 1)
  assert.deepEqual(Object.values(await working(a)).sort(), ['de la', 'letra nova'])
})

test('a working copy that never stops is left as it is and told; it goes when it stops', async () => {
  const [a, b] = await pair('um')
  await save(b, 'n', 'de la'); await mirror(b).run(); await a.arrive(b)
  let n = 0
  const r = await mirror(a, notes, () => ({ stays: 'theirs' }), async (what) => { if (what === 'work n') await save(a, 'n', `letra ${++n}`) }).run()
  assert.deepEqual([r.moving, r.stopped, await working(a)], [['n'], [], { n: `letra ${n}` }])
  assert.equal(fine(await mirror(a).run()).conflicts.length, 1)
})

test('what travels changes between the reading and the writing: the version of the other machine is not written over', async () => {
  const [a, b] = await pair('um')
  await save(b, 'n', 'de la'); await mirror(b).run()
  await save(a, 'n', 'daqui')
  a.beforeWrite(() => a.arrive(b))
  const r = fine(await mirror(a).run())
  assert.equal(r.conflicts.length, 1)
  assert.equal(await travels(a), 'de la')
  assert.deepEqual(Object.values(await working(a)).sort(), ['daqui', 'de la'])
})

test('a folder that disappears whole removes nothing, and an absence is told, not taken for a removal', async () => {
  const a = machine('machine-a')
  for (let i = 0; i < 8; i++) await save(a, `n${i}`, `texto ${i}`)
  await mirror(a).run()
  const there = await tree(a.folder)
  await rename(join(a.home, 'work'), join(a.home, 'unplugged'))
  const r = await mirror(a).run()
  assert.equal(r.missing.length, 8)
  assert.deepEqual([r.sent, r.brought, await tree(a.folder), await working(a)], [[], [], there, {}])
  await assert.rejects(mirror(a, notes, both, none, { list: async () => { throw new Error('a pasta não está aqui') } }).run(), /não está aqui/)
  await rename(join(a.home, 'unplugged'), join(a.home, 'work'))
  quiet(await mirror(a).run())
  // The side that travels gone whole: the working copies stay, and are sent again.
  await rm(a.folder, { recursive: true })
  assert.equal(fine(await mirror(a).run()).sent.length, 8)
  assert.deepEqual(await tree(a.folder), there)
})

test('the missing ones the person wants back come from what travels, also what the other machine changed since; the others stay missing', async () => {
  const [a, b] = await pair('um')
  for (const id of ['outra', 'nova']) await save(a, id, id)
  await mirror(a).run()
  await save(b, 'n', 'mudou la'); await mirror(b).run(); await a.arrive(b)
  await rename(join(a.home, 'work'), join(a.home, 'unplugged'))
  const m = mirror(a)
  assert.deepEqual((await m.run()).missing.sort(), ['n', 'nova', 'outra'])
  await save(a, 'nova', 'escrita de novo')
  const r = await m.restore(['n', 'nova', 'nunca-houve'])
  assert.deepEqual([r.brought, r.sent, r.missing, r.stopped, r.conflicts], [['n'], ['nova'], ['outra'], [], []])
  assert.deepEqual(await working(a), { n: 'mudou la', nova: 'escrita de novo' })
  assert.deepEqual((await m.run()).missing, ['outra'], 'the wish is of one pass')
})

test('a restore cut at each write, and asked again, ends the same', async () => {
  const make = async (): Promise<Machine> => { const [a] = await pair('um'); await rename(join(a.home, 'work'), join(a.home, 'unplugged')); return a }
  const clean = await make()
  assert.deepEqual(fine(await mirror(clean).restore(['n'])).brought, ['n'])
  const want = await sides(clean)
  quiet(await mirror(clean).run())
  let at = 1
  for (; ; at++) {
    const m = await make()
    const { hit, writes } = dying(m, at)
    await mirror(m, notes, both, hit).restore(['n'])
    if (writes() < at) break
    m.restart()
    const again = mirror(m)
    fine(await again.restore(['n']))
    assert.deepEqual(await sides(m), want, `cut at ${at}`)
    quiet(await again.run())
  }
  assert.ok(at > 2)
})

test('a restore asked during a pass is of the next one', async () => {
  const [a] = await pair('um')
  await rename(join(a.home, 'work'), join(a.home, 'unplugged'))
  let during: Promise<MirrorReport> | undefined
  const { read } = notes(a, none, both)
  const m: Mirror = mirror(a, notes, both, none, { read: (id) => { during ??= m.restore([id]); return read(id) } })
  assert.deepEqual((await m.run()).missing, ['n'])
  assert.deepEqual((await during)!.brought, ['n'])
})

test('a removed thing changed on the other machine is asked about, and comes back', async () => {
  const [a, b] = await pair('um')
  await save(b, 'n', 'mais novo'); await mirror(b).run(); await a.arrive(b)
  await removeIt(a, 'n')
  assert.equal(fine(await mirror(a).run()).conflicts.length, 1)
  assert.deepEqual(await working(a), { n: 'mais novo' })
})

test('one that cannot be read, one held and one that did not all arrive stop only themselves', async () => {
  const a = machine('machine-a')
  await save(a, 'boa', 'texto'); await save(a, 'ruim', 'x'); await save(a, 'senha', 'SEGREDO')
  await a.synced.write('registros/meia/partes/texto.md', 'chegando')
  const read = notes(a, none, both).read
  const r = await mirror(a, notes, both, none, { read: async (id) => { if (id === 'ruim') throw new Error('arquivo preso'); return read(id) } }).run()
  assert.deepEqual([r.sent, r.waiting], [['boa'], ['meia']])
  assert.deepEqual(r.stopped, [{ id: 'ruim', held: false, why: 'arquivo preso' }, { id: 'senha', held: true, why: 'parece um segredo' }])
  assert.equal(await a.synced.exists('registros/senha'), false)
  await save(a, 'senha', 'sem nada')
  assert.deepEqual(fine(await mirror(a, notes, both, none).run().then((x) => ({ ...x, waiting: [] }))).sent.sort(), ['ruim', 'senha'])
})

test('files that would not say the same as the working copy are not written', async () => {
  const [a] = await pair('um')
  await save(a, 'n', 'dois')
  const r = await mirror(a, notes, both, none, { toFiles: (_, __, there: Files) => there }).run()
  assert.match(r.stopped[0]!.why, /não dizem o mesmo/)
  assert.equal(await travels(a), 'um')
})

test('a base that cannot be read makes a conflict of what differs, never a loss', async () => {
  const [a] = await pair('um')
  await writeFile(join(a.home, 'note-local', 'base', 'n.json'), '{"v":')
  await save(a, 'n', 'dois')
  await mirror(a).run()
  assert.deepEqual(Object.values(await working(a)).sort(), ['dois', 'um'])
})

test('passes do not overlap, and what is asked during one is one more after it', async () => {
  const a = machine('machine-a')
  await save(a, 'n', 'um')
  let [inside, most, passes] = [0, 0, 0]
  const things = notes(a, none, both)
  let during: Promise<MirrorReport>[] = []
  const m: Mirror = mirror(a, notes, both, none, {
    list: async () => { passes++; most = Math.max(most, ++inside); return things.list() },
    read: async (id): Promise<State | undefined> => {
      const w = await things.read(id)
      if (passes === 1) { await save(a, 'n', 'dois'); during = [m.run(), m.run(), m.run()] }
      inside = 0
      return w
    },
  })
  await m.run()
  assert.equal(during.length, 3)
  await Promise.all(during)
  assert.deepEqual([passes, most, await travels(a)], [2, 1, 'dois'])
  // One that fails does not hold the next.
  let fail = true
  const f = mirror(a, notes, both, none, { list: async () => { if (fail) { fail = false; throw new Error('uma vez') } return things.list() } })
  const [first, second] = [f.run(), f.run()]
  await assert.rejects(Promise.all([first, second]), /uma vez/)
  quiet(await f.run())
})

test('a thousand unchanged things: sizes and dates only, and one that changed is the only one read', async () => {
  const a = machine('machine-a')
  await mkdir(join(a.home, 'work'))
  const things = notes(a, none, both)
  await Promise.all(Array.from({ length: 1000 }, async (_, i) => {
    const copy = { bytes: bytes(`texto ${i}`) }
    await writeFile(work(a, `n${i}`), copy.bytes)
    for (const [p, b] of await things.toFiles(`n${i}`, copy, new Map())) {
      await mkdir(join(a.folder, 'registros', `n${i}`, 'partes'), { recursive: true })
      await writeFile(join(a.folder, 'registros', `n${i}`, p), b)
    }
  }))
  quiet(await mirror(a).run()) // reads each once, finds them equal, and records what the listing said
  let [reads, writes] = [0, 0]
  const readBytes = a.synced.readBytes
  a.synced.readBytes = (p) => { reads++; return readBytes(p) }
  const m = mirror(a, notes, both, () => { writes++ }, { read: (id) => { reads++; return things.read(id) } })
  quiet(await m.run())
  assert.deepEqual([reads, writes], [0, 0])
  await save(a, 'n500', 'outro texto')
  assert.deepEqual(fine(await m.run()).sent, ['n500'])
  assert.equal(reads, 4, 'its working copy and its three files')
})
