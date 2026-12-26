// The synced folder of an extension (api.synced): the door over both disks (the executor's operations and node's async API), and
// the trip of its files between two homes through the real sync (engine + git) and a bare repository.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { SYNCED_FILE_MAX } from '../../src/core/storage/areas.ts'
import type { DaemonSynced, TetherDaemon } from '../../src/daemon/ext-api.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { createExecutorIo, createExecutorSyncedDisk, fsIo, fsSyncedDisk } from '../../src/daemon/ext-io.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { createSynced, syncFolder, syncLink, SyncedChanges, WRITTEN_WINDOW_MS } from '../../src/daemon/ext-synced.ts'
import { machineId, machineIdPath } from '../../src/core/machine-id.ts'
import { inRollout, machineId as updaterMachineId, rolloutBucket } from '../../src/update/rollout.ts'
import { createSyncEngine, type Working } from '../../src/core/sync/engine.ts'
import { memoryKeyStore } from '../../src/core/sync/keystore.ts'
import { SyncError } from '../../src/core/sync/provider.ts'
import { createGitProvider, type GitProviderOpts } from '../../src/core/sync/providers/git.ts'
import { createExecutor } from '../../src/exec/executor.ts'

let root: string
let seq = 0
before(() => { root = mkdtempSync(join(tmpdir(), 'tether-ext-synced-')) })
after(() => { rmSync(root, { recursive: true, force: true }) })

const newDir = (name: string): string => join(root, `${name}-${++seq}`)
const refused = { code: 'invalid-path' }
const executor = createExecutor({ mode: 'inline' })
const disks = { executor: createExecutorSyncedDisk(executor), node: fsSyncedDisk }

for (const [name, io] of Object.entries({ executor: createExecutorIo(executor), node: fsIo })) {
  test(`api.io over the ${name}: bytes are written whole, and never over what was not read`, async () => {
    const file = join(newDir('io'), 'a', 'b.png')
    const [one, two] = [Uint8Array.of(0, 255, 1), Uint8Array.of(9)]
    await assert.rejects(io.readBytes(file), { code: 'ENOENT' })
    await assert.rejects(io.writeBytes(file, one, { was: two }), { code: 'changed' })
    assert.equal(existsSync(dirname(file)), false)
    assert.equal(await io.writeBytes(file, one, { was: null }), true)
    assert.deepEqual([...await io.readBytes(file)], [...one])
    await assert.rejects(io.writeBytes(file, two, { was: null }), { code: 'changed' })
    await assert.rejects(io.writeBytes(file, two, { was: undefined } as never), TypeError)
    assert.equal(await io.writeBytes(file, one), false)
    assert.equal(await io.writeBytes(file, two, { was: one }), true)
    assert.equal(await io.writeBytes(file, one), true)
    assert.deepEqual([[...await io.readBytes(file)], readdirSync(dirname(file))], [[...one], ['b.png']])
  })
}

for (const [name, disk] of Object.entries(disks)) {
  describe(`api.synced over the ${name} disk`, () => {
    const door = (): { synced: DaemonSynced; own: string } => {
      const sync = newDir('sync')
      return { synced: createSynced({ id: 'issues', disk, folder: async () => sync, trash: join(sync, '..', 'none'), machine: async () => 'm', connected: async () => false }), own: join(sync, 'extensions', 'issues') }
    }

    test('a path that leaves the folder, or with a name another system cannot hold, is refused before the disk', async () => {
      const { synced, own } = door()
      const bad = ['', '.', '..', '../x.json', 'a/../b.json', 'a//b', '/a', 'a/', 'C:/x', 'a\\b', 'A.json', 'ação.json', 'a b', 'a:b', '.git/config', 'a/.gitattributes', 'a.', 'a.tmp', 'con', 'a/nul.json', 'com1.txt', 'a\0', 'a\n', 'x'.repeat(600)]
      for (const path of bad) {
        for (const op of [synced.write(path, 'x'), synced.appendLine(path, 'x'), synced.rm(path), synced.readText(path), synced.tryReadText(path), synced.readBytes(path), synced.exists(path)]) {
          await assert.rejects(op, refused, JSON.stringify(path))
        }
      }
      await assert.rejects(synced.readdir('..'), refused)
      await assert.rejects(synced.list('..'), refused)
      await assert.rejects(synced.write(undefined as unknown as string, 'x'), refused)
      assert.equal(existsSync(own), false)
    })

    test('writes whole files, leaves the same bytes alone and leaves no temp', async () => {
      const { synced, own } = door()
      const path = 'registros/3f2a/registro.json'
      assert.deepEqual(await synced.readdir(''), [])
      assert.equal(await synced.tryReadText(path), undefined)
      await assert.rejects(synced.readText(path), { code: 'ENOENT' })
      await assert.rejects(synced.readBytes(path), { code: 'ENOENT' })
      assert.deepEqual(await synced.write(path, '{"é":1}\r\n'), { changed: true })
      const file = join(own, ...path.split('/'))
      const { mtimeMs } = statSync(file)
      assert.deepEqual(await synced.write(path, '{"é":1}\r\n'), { changed: false })
      assert.equal(statSync(file).mtimeMs, mtimeMs)
      assert.deepEqual(await synced.write(path, '{"e":1}\r\n '), { changed: true }) // the same size, other bytes
      assert.equal(await synced.readText(path), '{"e":1}\r\n ')
      assert.equal(await synced.exists(path), true)
      assert.deepEqual(readdirSync(dirname(file)), ['registro.json'])
    })

    test('a write that fails leaves the old state and no temp, and does not hold the next', async () => {
      const { synced, own } = door()
      await synced.write('a/b.json', 'x')
      const failed = synced.write('a', 'a folder is there')
      const next = synced.write('c.json', 'y')
      await assert.rejects(failed)
      assert.deepEqual(await next, { changed: true })
      assert.deepEqual(readdirSync(own).sort(), ['a', 'c.json'])
    })

    test('bytes come back as they went, whatever the caller does with its buffer', async () => {
      const { synced } = door()
      const bytes = Uint8Array.from({ length: 1024 }, (_, i) => i % 256)
      const writing = synced.write('anexos/a.png', bytes)
      const sent = bytes.slice()
      bytes.fill(0)
      assert.deepEqual(await writing, { changed: true })
      assert.deepEqual(await synced.readBytes('anexos/a.png'), sent)
      assert.deepEqual(await synced.write('anexos/a.png', sent), { changed: false })
      assert.deepEqual(await synced.write('empty', new Uint8Array()), { changed: true })
      assert.equal((await synced.readBytes('empty')).length, 0)
    })

    test('appends complete lines in the order of the calls, and closes one a crash cut short', async () => {
      const { synced, own } = door()
      const path = 'atividade/m1.jsonl'
      await Promise.all(Array.from({ length: 20 }, (_, i) => synced.appendLine(path, `{"id":${i}}`)))
      assert.equal(await synced.readText(path), Array.from({ length: 20 }, (_, i) => `{"id":${i}}\n`).join(''))
      writeFileSync(join(own, 'atividade', 'm1.jsonl'), '{"id":1}\n{"id"')
      await synced.appendLine(path, '{"id":2}')
      assert.equal(await synced.readText(path), '{"id":1}\n{"id"\n{"id":2}\n')
      for (const line of ['', 'a\nb', 'a\n', 'a\r']) await assert.rejects(synced.appendLine(path, line), TypeError)
    })

    test('a write that says what it read never covers a version that came meanwhile', async () => {
      const { synced, own } = door()
      const changed = { code: 'changed' }
      const file = join(own, 'r.json')
      assert.deepEqual(await synced.write('r.json', 'á1', { was: null }), { changed: true })
      assert.deepEqual(await synced.write('r.json', '2', { was: 'á1' }), { changed: true })
      assert.deepEqual(await synced.write('r.json', '3', { was: new TextEncoder().encode('2') }), { changed: true })
      writeFileSync(file, 'from the other machine')
      for (const was of ['3', '', null, new Uint8Array()]) await assert.rejects(synced.write('r.json', '4', { was }), changed)
      assert.equal(readFileSync(file, 'utf8'), 'from the other machine')
      await assert.rejects(synced.write('gone.json', 'x', { was: 'there' }), changed)
      await assert.rejects(synced.write('r.json', 'x', { was: await synced.tryReadText('gone.json') } as never), TypeError, 'undefined is not "no check"')
      assert.deepEqual(readdirSync(own), ['r.json'], 'no temp, nothing created')
      assert.deepEqual(await synced.write('r.json', '5'), { changed: true }, 'without the option, as always')
    })

    test('conflicts: what lost and waits for a decision, of this extension alone; settling keeps the file and lasts', async () => {
      const [sync, trash] = [newDir('sync'), newDir('trash')]
      const door = (id: string): DaemonSynced => createSynced({ id, disk, folder: async () => sync, trash, machine: async () => 'm', connected: async () => true })
      const issues = door('issues')
      assert.deepEqual(await issues.conflicts(), [], 'no trash yet')
      const [t1, t2] = ['2026-11-22T101112.123Z', '2026-11-23T000000.000Z']
      const lose = (stamp: string, path: string, text: string | Uint8Array): void => {
        const file = join(trash, ...stamp.split('/'), ...path.split('/'))
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, text)
      }
      const bytes = Uint8Array.from({ length: 300 }, (_, i) => i % 256)
      lose(t2, 'extensions/issues/r/a.json', 'newer')
      lose(`${t1}-late`, 'extensions/issues/r/a.json', 'late')
      lose(t1, 'extensions/issues/r/a.json', bytes)
      lose(t1, 'extensions/issues/r/gone.json', 'x')
      lose(t1, 'extensions/issues/same.json', 'the same')
      for (const hidden of ['Not A Name', 'losing.tmp', '.x/a']) lose(t1, `extensions/issues/${hidden}`, 'x')
      lose(t1, 'extensions/other/a.json', 'of the other')
      lose(t1, 'desks/d.json', 'of the engine')
      lose('not-a-stamp', 'extensions/issues/r/a.json', 'x')
      await issues.write('r/a.json', 'winner')
      await issues.write('same.json', 'the same')
      const list = await issues.conflicts()
      assert.deepEqual(list.map(({ path, at }) => [path, at]), [
        ['r/a.json', '2026-11-22T10:11:12.123Z'], ['r/gone.json', '2026-11-22T10:11:12.123Z'],
        ['r/a.json', '2026-11-22T10:11:12.123Z'], ['r/a.json', '2026-11-23T00:00:00.000Z'],
      ])
      assert.equal(new Date(list[0]!.at).toISOString(), list[0]!.at)
      assert.deepEqual(await issues.readLost(list[0]!.id), bytes)
      const text = async (id: string): Promise<string> => new TextDecoder().decode(await issues.readLost(id))
      assert.deepEqual([await text(list[2]!.id), await text(list[3]!.id)], ['late', 'newer'])

      const [theirs] = await door('other').conflicts()
      assert.equal(theirs!.path, 'a.json')
      for (const id of ['', t1, `${t1}/`, `${t1}/r`, `${t1}/none.json`, `${t1}/../other/a.json`, `${t1}/..\\other\\a.json`, `../${t1}/r/a.json`, 'settled/issues.json', 'not-a-stamp/r/a.json', `${t1}/Not A Name`, theirs!.id, undefined as unknown as string]) {
        await assert.rejects(issues.readLost(id), { code: 'ENOENT' }, String(id))
        await issues.settle(id)
      }
      assert.equal(existsSync(join(trash, 'settled')), false, 'nothing to record')

      await Promise.all([issues.settle(list[0]!.id), issues.settle(list[1]!.id), issues.settle(list[0]!.id)])
      const left = [list[2], list[3]]
      assert.deepEqual(await issues.conflicts(), left)
      assert.deepEqual(await door('issues').conflicts(), left, 'another tetherd')
      assert.deepEqual(await issues.readLost(list[0]!.id), bytes, 'settled, not deleted')
      assert.equal((await door('other').conflicts()).length, 1)

      rmSync(join(trash, t1), { recursive: true }) // the person emptied part of it
      await issues.settle(list[2]!.id)
      assert.deepEqual(JSON.parse(readFileSync(join(trash, 'settled', 'issues.json'), 'utf8')), [list[2]!.id], 'the record keeps only what is there')
      writeFileSync(join(trash, 'settled', 'issues.json'), '[half')
      assert.equal((await issues.conflicts()).length, 2, 'a broken record asks again')
      await issues.write('r/a.json', 'newer')
      assert.deepEqual((await issues.conflicts()).map((c) => c.id), [list[2]!.id], 'the file holds that version now')
    })

    test('list: every file below, with the size and date the disk has, and only what a path can name', async () => {
      const { synced, own } = door()
      assert.deepEqual(await synced.list(), [])
      for (const path of ['z.json', 'r/1/registro.json', 'r/1/partes/p.json', 'r/2/registro.json']) await synced.write(path, path)
      for (const f of ['a.json.1.0.tmp', '.DS_Store', 'Not A Name']) writeFileSync(join(own, f), 'x')
      mkdirSync(join(own, '.git'))
      writeFileSync(join(own, '.git', 'config'), 'x')
      mkdirSync(join(own, 'empty'))
      const all = await synced.list()
      assert.deepEqual(all.map((f) => f.path), ['r/1/partes/p.json', 'r/1/registro.json', 'r/2/registro.json', 'z.json'])
      for (const f of all) {
        const { size, mtimeMs } = statSync(join(own, ...f.path.split('/')))
        assert.deepEqual(f, { path: f.path, size, mtimeMs })
      }
      assert.deepEqual(await synced.list(''), all)
      assert.deepEqual((await synced.list('r/1')).map((f) => f.path), ['r/1/partes/p.json', 'r/1/registro.json'])
      for (const none of ['missing', 'empty', 'z.json']) assert.deepEqual(await synced.list(none), [], none)
    })

    test('a file over the limit is refused and nothing is written; one at the limit is not', async () => {
      const { synced, own } = door()
      const tooBig = { code: 'too-big', message: /95 MB/ }
      const over = new Uint8Array(SYNCED_FILE_MAX + 1)
      await assert.rejects(synced.write('a.bin', over), tooBig)
      await assert.rejects(synced.write('A.bin', over), refused, 'the path first')
      await assert.rejects(synced.appendLine('a.jsonl', 'x'.repeat(SYNCED_FILE_MAX)), tooBig)
      assert.equal(existsSync(own), false)
      await synced.appendLine('a.jsonl', '1')
      const file = join(own, 'a.jsonl')
      truncateSync(file, SYNCED_FILE_MAX - 4)
      await synced.appendLine('a.jsonl', '12') // the cut line's feed, two digits and a feed
      assert.equal(statSync(file).size, SYNCED_FILE_MAX)
      await assert.rejects(synced.appendLine('a.jsonl', '3'), tooBig)
      assert.equal(statSync(file).size, SYNCED_FILE_MAX)
    })

    test('writeNew creates many files, the last of the order only after every other is in its place', async () => {
      const sync = newDir('sync')
      const own = join(sync, 'extensions', 'issues')
      const files = Array.from({ length: 600 }, (_, i): [string, string | Uint8Array] => [`r/1/partes/${i}.json`, i % 2 ? `é${i}` : new TextEncoder().encode(`b${i}`)])
      files.splice(3, 0, ['r/1/anexos/a.bin', new Uint8Array(9 * 1024 * 1024)], ['r/1/anexos/empty', ''])
      files.push(['r/1/registro.json', '{}'])
      const calls: { files: number; write: boolean }[] = []
      const watched = { ...disk, createNew: async (chunk: Parameters<typeof disk.createNew>[0], write: boolean) => {
        calls.push({ files: chunk.length, write })
        if (write && chunk.some(([file]) => file.endsWith('registro.json'))) {
          assert.equal(chunk.length, 1)
          for (const [path] of files.slice(0, -1)) assert.ok(existsSync(join(own, ...path.split('/'))), path)
        }
        return await disk.createNew(chunk, write)
      } }
      const synced = createSynced({ id: 'issues', disk: watched, folder: async () => sync, trash: join(sync, '..', 'none'), machine: async () => 'm', connected: async () => false })
      const paths = files.map(([path]) => path)
      assert.deepEqual(await synced.writeNew(new Map(files)), { written: paths, there: [] })
      assert.ok(calls.every((c) => c.files <= 250))
      assert.equal(calls.filter((c) => c.write).at(-1)!.files, 1)
      for (const [path, data] of files) assert.deepEqual(readFileSync(join(own, ...path.split('/'))), Buffer.from(data as string), path)
      assert.equal((await synced.list()).length, files.length)
      assert.deepEqual(readdirSync(join(own, 'r', '1')).sort(), ['anexos', 'partes', 'registro.json'])
      assert.equal(readdirSync(join(own, 'r', '1', 'partes')).length, 600, 'no temp')
      calls.length = 0
      assert.deepEqual(await synced.writeNew(files), { written: [], there: paths })
      assert.ok(calls.every((c) => !c.write), 'nothing to write')
      assert.deepEqual(await synced.writeNew([]), { written: [], there: [] })
    })

    test('writeNew never writes over a file: the same bytes are "there", other bytes refuse the whole call', async () => {
      const { synced, own } = door()
      await synced.write('r/a.json', 'á')
      await synced.write('r/b.json', 'old')
      const { mtimeMs } = statSync(join(own, 'r', 'a.json'))
      for (const other of ['new', 'longer than it was']) { // the same size, and another
        await assert.rejects(synced.writeNew([['r/a.json', 'á'], ['r/0.json', '0'], ['r/b.json', other]]), { code: 'changed', paths: ['r/b.json'], written: [], message: /r\/b\.json/ })
      }
      assert.deepEqual(readdirSync(join(own, 'r')).sort(), ['a.json', 'b.json'])
      assert.equal(await synced.readText('r/b.json'), 'old')
      assert.deepEqual(await synced.writeNew([['r/a.json', 'á'], ['r/0.json', '0']]), { written: ['r/0.json'], there: ['r/a.json'] })
      assert.equal(statSync(join(own, 'r', 'a.json')).mtimeMs, mtimeMs)
    })

    test('writeNew: a file that comes between the look and the write is left alone, and the last one is not written', async () => {
      const sync = newDir('sync')
      const own = join(sync, 'extensions', 'issues')
      const late = { ...disk, createNew: async (chunk: Parameters<typeof disk.createNew>[0], write: boolean) => {
        if (write) { mkdirSync(join(own, 'r'), { recursive: true }); writeFileSync(join(own, 'r', 'a.json'), 'from the other machine') }
        return await disk.createNew(chunk, write)
      } }
      const synced = createSynced({ id: 'issues', disk: late, folder: async () => sync, trash: join(sync, '..', 'none'), machine: async () => 'm', connected: async () => false })
      await assert.rejects(synced.writeNew([['r/a.json', 'mine'], ['r/registro.json', '{}']]), { code: 'changed', paths: ['r/a.json'], written: [] })
      assert.equal(await synced.readText('r/a.json'), 'from the other machine')
      assert.deepEqual(readdirSync(join(own, 'r')), ['a.json'])
    })

    test('writeNew that fails midway leaves whole files and not the last, says which, and calling again finishes it', async () => {
      const { synced, own } = door()
      await synced.write('blocked', 'a file where a folder should be')
      const files: [string, string][] = [...Array.from({ length: 300 }, (_, i): [string, string] => [`r/${i}.json`, `part ${i}`]), ['blocked/x.json', 'x'], ['r/registro.json', '{}']]
      const failed = await synced.writeNew(files).then(() => assert.fail('it was written'), (e: Error & { code?: string; paths: string[]; written: string[] }) => e)
      assert.notEqual(failed.code, 'changed')
      assert.ok(failed.code)
      assert.deepEqual(failed.paths, ['blocked/x.json'])
      assert.ok(failed.written.length >= 250, 'the first operation, at least')
      const texts = new Map(files)
      const left = readdirSync(join(own, 'r')).map((name) => `r/${name}`)
      assert.deepEqual(left.sort(), [...failed.written].sort())
      for (const path of left) assert.equal(await synced.readText(path), texts.get(path))
      await synced.rm('blocked')
      const again = await synced.writeNew(files)
      assert.deepEqual(again.there, failed.written)
      assert.equal(again.written.length + again.there.length, files.length)
      assert.equal(again.written.at(-1), 'r/registro.json')
    })

    test('writeNew checks every path, content and size before it writes anything', async () => {
      const { synced, own } = door()
      const ok: [string, string] = ['a.json', '1']
      await assert.rejects(synced.writeNew([ok, ['../x', '2']]), refused)
      await assert.rejects(synced.writeNew([ok, ['b.json', undefined as unknown as string]]), TypeError)
      await assert.rejects(synced.writeNew([ok, ok]), TypeError)
      await assert.rejects(synced.writeNew([ok, ['b.bin', new Uint8Array(SYNCED_FILE_MAX + 1)]]), { code: 'too-big', paths: ['b.bin'] })
      assert.equal(existsSync(own), false)
    })

    test('writeNew takes its place among the other writes, with the bytes of the moment of the call', async () => {
      const { synced } = door()
      const bytes = Uint8Array.of(1, 2, 3)
      const before = synced.write('log.jsonl', '0\n')
      const created = synced.writeNew([['log.jsonl', '0\n'], ['b.bin', bytes], ['gone.json', 'x']])
      const line = synced.appendLine('log.jsonl', '1')
      const removed = synced.rm('gone.json')
      bytes.fill(0)
      await Promise.all([before, line, removed])
      assert.deepEqual(await created, { written: ['b.bin', 'gone.json'], there: ['log.jsonl'] })
      assert.equal(await synced.readText('log.jsonl'), '0\n1\n')
      assert.deepEqual(await synced.readBytes('b.bin'), Uint8Array.of(1, 2, 3))
      assert.equal(await synced.exists('gone.json'), false)
    })

    test('lists only what a path can name, and removes a file or a whole thing', async () => {
      const { synced, own } = door()
      await synced.write('b/partes/p.json', '1')
      await synced.write('a.json', '2')
      writeFileSync(join(own, 'a.json.1.0.tmp'), '')
      writeFileSync(join(own, '.DS_Store'), '')
      assert.deepEqual(await synced.readdir(''), [{ name: 'a.json', isFile: true, isDirectory: false }, { name: 'b', isFile: false, isDirectory: true }])
      await synced.rm('a.json')
      await synced.rm('b')
      await synced.rm('b')
      assert.deepEqual(await synced.readdir(''), [])
    })
  })
}

/** Timers fired by hand. */
function fakeTimers() {
  const timers = new Map<number, () => void>()
  let n = 0
  return {
    clock: { setTimeout: (fn: () => void, ms: number) => { assert.equal(ms, WRITTEN_WINDOW_MS); timers.set(++n, fn); return n }, clearTimeout: (h: unknown) => { timers.delete(h as number) } },
    fire: () => { const due = [...timers.values()]; timers.clear(); for (const fn of due) fn() },
    get pending() { return timers.size },
  }
}

test('what really changed asks for a sync, once at the start of the window and once at its end', async () => {
  const t = fakeTimers()
  let asked = 0
  const changes = new SyncedChanges({ ask: () => { asked++ }, log: () => {}, clock: t.clock })
  const sync = newDir('sync')
  const synced = createSynced({ id: 'issues', disk: fsSyncedDisk, folder: async () => sync, trash: join(sync, '..', 'none'), changes, machine: async () => 'm', connected: async () => false })
  await synced.write('a.json', '1')
  assert.equal(asked, 1, 'the first one at once')
  for (let i = 0; i < 20; i++) await synced.appendLine('log.jsonl', String(i))
  assert.equal(asked, 1)
  t.fire()
  assert.equal(asked, 2, 'the others share one, after the last')
  t.fire()
  assert.equal(asked, 2)
  assert.equal(t.pending, 0, 'idle: no timer')
  // Nothing changed: nothing is asked.
  await synced.write('a.json', '1')
  await synced.rm('missing')
  await assert.rejects(synced.write('a.json', '2', { was: 'x' }), { code: 'changed' })
  await assert.rejects(synced.write('A', '2'), refused)
  assert.equal(asked, 2)
  await synced.rm('a.json')
  assert.equal(asked, 3)
  changes.dispose()
  assert.equal(t.pending, 0)
})

test('writeNew tells the change once, also when it fails after writing something, and not when it wrote nothing', async () => {
  let told = 0
  const changes = new SyncedChanges({ ask: () => {}, log: () => {} })
  Object.defineProperty(changes, 'written', { value: () => { told++ } })
  const sync = newDir('sync')
  let down = false
  const disk = { ...fsSyncedDisk, createNew: async (...a: Parameters<typeof fsSyncedDisk.createNew>) => {
    if (down && a[1]) throw new Error('executor worker died')
    return await fsSyncedDisk.createNew(...a)
  } }
  const synced = createSynced({ id: 'issues', disk, folder: async () => sync, trash: join(sync, '..', 'none'), changes, machine: async () => 'm', connected: async () => false })
  const files = Array.from({ length: 20 }, (_, i): [string, string] => [`${i}.json`, 'x'])
  await synced.writeNew(files)
  assert.equal(told, 1)
  await synced.writeNew(files)
  await assert.rejects(synced.writeNew([['new.json', 'x'], ['0.json', 'y']]), { code: 'changed' })
  await assert.rejects(synced.writeNew([['new.json', 'x'], ['A', 'y']]), refused)
  assert.equal(told, 1, 'nothing was written')
  await assert.rejects(synced.writeNew([['new.json', 'x'], ['0.json/under', 'y']]))
  assert.equal(told, 2)
  down = true
  await assert.rejects(synced.writeNew([['other.json', 'x']]), { message: /died/, written: [] })
  assert.equal(told, 3, 'it may have written before it died')
  changes.dispose()
})

test('the sync folder is the one of the connection, else the default of the home', async () => {
  const home = newDir('home')
  mkdirSync(home)
  const other = join(root, 'elsewhere')
  assert.equal(await syncFolder(home, fsSyncedDisk, {}), join(home, 'sync'))
  assert.equal(await syncFolder(home, fsSyncedDisk, { TETHER_USER_DIR: other }), join(other, 'sync'))
  writeFileSync(join(home, 'sync.json'), JSON.stringify({ provider: 'git', url: 'u', machine: 'm', dir: other }))
  assert.equal(await syncFolder(home, fsSyncedDisk, {}), other)
  writeFileSync(join(home, 'sync.json'), '{')
  assert.equal(await syncFolder(home, fsSyncedDisk, {}), join(home, 'sync'))
})

test('the machine has one id, the updater\'s, whoever asks first and however many at once', async () => {
  const home = newDir('home')
  const ids = await Promise.all([machineId(home), updaterMachineId(home), machineId(home), machineId(home)])
  assert.equal(new Set(ids).size, 1)
  assert.equal(readFileSync(machineIdPath(home), 'utf8'), ids[0])
  assert.equal(machineIdPath(home), join(home, 'update', 'machine-id'))
  assert.equal(await inRollout(home, rolloutBucket(ids[0]!)), false)
  writeFileSync(machineIdPath(home), 'half') // a write a crash cut short
  const again = await machineId(home)
  assert.match(again, /^[0-9a-f-]{36}$/)
  assert.equal(await machineId(home), again)
})

test('the host gives each extension its own folder', async () => {
  const home = newDir('home')
  const sync = newDir('sync')
  mkdirSync(home)
  writeFileSync(join(home, 'sync.json'), JSON.stringify({ dir: sync })) // never the folder of a variable left in the environment
  const apis: TetherDaemon[] = []
  const manifests = ['one', 'two'].map((id) => ({ id, displayName: id, hosts: ['daemon'], contributes: {} }))
  const host = new DaemonExtensionHost({
    home, log: () => {}, executor, catalog: manifests as never, product: { builtin: ['one', 'two'], default: [], companions: {} },
    extensions: manifests.map((manifest) => ({ manifest, activate: (api: TetherDaemon) => { apis.push(api); return [] } })) as never,
  })
  host.activate()
  assert.deepEqual(host.failed, [])
  for (const api of apis) {
    assert.equal(await api.synced.machine(), await updaterMachineId(home))
    assert.equal(await api.synced.connected(), false, 'a sync.json that is not a link')
  }
  writeFileSync(join(home, 'sync.json'), JSON.stringify({ provider: 'git', url: 'u', machine: 'm', dir: sync }))
  assert.equal(await apis[0]!.synced.connected(), true)
  assert.equal(await apis[0]!.synced.isSent('x.json'), false, 'a folder that is no repository, inside of whatever is above it')
  await assert.rejects(apis[0]!.synced.isSent('../x'), refused)
  for (const api of apis) await api.synced.write('x.json', api.id)
  assert.equal(readFileSync(join(sync, 'extensions', 'one', 'x.json'), 'utf8'), 'one')
  assert.equal(readFileSync(join(sync, 'extensions', 'two', 'x.json'), 'utf8'), 'two')
  host.dispose()
})

test('the host: a write reaches the app alone; what a sync brought reaches each extension with its own paths', async () => {
  const home = newDir('home')
  const sync = newDir('sync')
  mkdirSync(home)
  writeFileSync(join(home, 'sync.json'), JSON.stringify({ dir: sync }))
  const logs: string[] = []
  const sent: unknown[] = []
  const door = new DoorHost({ log: () => {} })
  Object.defineProperty(door, 'port', { value: { broadcast: (...a: unknown[]) => { sent.push(a) } } })
  const apis: TetherDaemon[] = []
  const heard: [string, unknown][] = []
  const manifests = ['one', 'two', 'mute'].map((id) => ({ id, displayName: id, hosts: ['daemon'], contributes: {} }))
  const host = new DaemonExtensionHost({
    home, log: (m) => logs.push(m), executor, door, catalog: manifests as never, product: { builtin: ['one', 'two', 'mute'], default: [], companions: {} },
    extensions: manifests.map((manifest) => ({ manifest, activate: (api: TetherDaemon) => {
      apis.push(api)
      if (api.id === 'mute') return []
      if (api.id === 'one') api.synced.onDidChange(() => { throw new Error('broken listener') })
      return [api.synced.onDidChange((e) => { heard.push([api.id, e]) })]
    } })) as never,
  })
  host.activate()
  assert.deepEqual(host.failed, [])
  await apis[0]!.synced.write('x.json', '1')
  assert.deepEqual(sent, [[{ t: 'synced-written' }, ['app']]])
  const arrive = (extensions: unknown) => door.requestHandler('synced-arrived')!({ t: 'synced-arrived', id: 1, extensions } as never, { client: 'cli' } as never)
  await arrive({ one: ['a/b.json', 'gone.json', 'Not A Name'], mute: ['z.json'], unknown: ['y.json'] })
  assert.deepEqual(heard.splice(0), [['one', { paths: ['a/b.json', 'gone.json'] }]])
  assert.equal(logs.filter((l) => l.includes('broken listener')).length, 1)
  await arrive({ two: 'all' })
  assert.deepEqual(heard.splice(0), [['two', {}]])
  await arrive('all')
  assert.deepEqual(heard.splice(0), [['one', {}], ['two', {}]])
  let sentOne = 0
  let sentTwo = 0
  apis[0]!.synced.onDidSend(() => { sentOne++; throw new Error('broken sent') })
  const off = apis[1]!.synced.onDidSend(() => { sentTwo++ })
  const finished = () => door.requestHandler('synced-sent')!({ t: 'synced-sent', id: 1 } as never, { client: 'cli' } as never)
  await finished()
  assert.deepEqual([sentOne, sentTwo], [1, 1])
  off.dispose()
  for (const bad of [undefined, 7, ['a'], { one: 'a' }, { one: [1] }]) await assert.rejects(async () => { await arrive(bad) }, { code: 'bad-request' })
  assert.equal(sent.length, 1, 'what arrives asks for no sync')
  host.discard({ id: 'one', error: 'taken back' })
  await finished()
  assert.deepEqual([sentOne, sentTwo], [1, 1], 'gone with the extension, or given back')
  await arrive({ one: ['a.json'], two: ['b.json'] })
  assert.deepEqual(heard.splice(0), [['two', { paths: ['b.json'] }]])
  host.dispose()
  assert.equal(door.requestHandler('synced-arrived'), undefined)
})

// ---- two homes and a bare repository -------------------------------------------------------------------------------

/** Each cycle is some twenty git processes: on a loaded Windows machine they take a second each. */
const SLOW = { timeout: 300_000 }

function newRemote(): string {
  const dir = join(root, `remote-${++seq}.git`)
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir])
  return dir
}

function machine(url: string, name: string, extra: Partial<GitProviderOpts> = {}) {
  const home = newDir(name)
  const dir = join(home, 'sync')
  const trashDir = join(home, 'sync-trash')
  mkdirSync(home)
  const provider = createGitProvider({ dir, url, trashDir, machine: name, now: () => 0, ...extra })
  const work: Working = { profiles: [], layout: { v: 4 } as never, slots: [], settings: {}, keybindings: undefined }
  const changes = new SyncedChanges({ ask: () => {}, log: () => {} })
  const engine = createSyncEngine({ dir, home, provider, keys: memoryKeyStore(), ports: { read: async () => work, apply: async () => {} }, opts: { isOutside: () => false }, onArrived: async (a) => changes.arrived(a) })
  /** The API as a tetherd that just started gives it. */
  const start = (): DaemonSynced => createSynced({
    id: 'issues', disk: disks.executor, folder: () => syncFolder(home, fsSyncedDisk, {}), trash: trashDir, changes,
    machine: () => machineId(home), connected: async () => (await syncLink(home, fsSyncedDisk)) !== undefined,
  })
  const link = (): void => writeFileSync(join(home, 'sync.json'), JSON.stringify({ provider: 'git', url, machine: name, dir }))
  return { dir, trashDir, provider, engine, synced: start(), start, link, own: join(dir, 'extensions', 'issues') }
}

const remoteFiles = (remote: string): string[] =>
  execFileSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).split('\n').filter(Boolean)

describe('the files of an extension between two homes', () => {
  test('a record, a jsonl and a binary arrive identical, whatever the repository carries, and a temp never goes', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    const b = machine(remote, 'b')
    const binary = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 7 + (i >> 8)) % 256)
    const record = 'registros/3f2a/registro.json'
    await a.synced.write(record, '{\r\n  "v": 1\r\n}\n') // written before any sync was connected
    await a.synced.appendLine('registros/3f2a/atividade/ma.jsonl', '{"id":"1"}')
    await a.synced.write('registros/3f2a/anexos/x.log', binary)
    // What a repository made from a template brings: it must neither rewrite line endings nor hold files back.
    writeFileSync(join(a.dir, '.gitattributes'), '* text=auto eol=lf\n')
    writeFileSync(join(a.dir, '.gitignore'), '*.log\n')
    writeFileSync(join(a.own, 'registros', '3f2a', 'registro.json.9.9.tmp'), 'half')
    await a.engine.connect()
    assert.equal((await b.engine.connect()).pulled.filter((p) => p.startsWith('extensions/')).length, 3)
    assert.ok(!remoteFiles(remote).some((f) => f.endsWith('.tmp')))
    assert.equal(await b.synced.readText(record), '{\r\n  "v": 1\r\n}\n')
    assert.equal(await b.synced.readText('registros/3f2a/atividade/ma.jsonl'), '{"id":"1"}\n')
    assert.deepEqual(await b.synced.readBytes('registros/3f2a/anexos/x.log'), binary)
    const status = await a.engine.status() // the temp still there is not a change to send
    assert.deepEqual([status.dirty, status.ahead], [0, 0])
  })

  test('different files changed on both sides all stay, and a thing removed leaves the other side', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    const b = machine(remote, 'b')
    const record = 'registros/3f2a/registro.json'
    await a.synced.write(record, 'base')
    await a.synced.appendLine('registros/3f2a/atividade/ma.jsonl', '{"id":"1"}')
    await a.engine.connect()
    await b.engine.connect()
    await a.synced.write('registros/3f2a/partes/p1.json', 'from a')
    await a.synced.appendLine('registros/3f2a/atividade/ma.jsonl', '{"id":"2"}')
    await b.synced.write(record, 'from b')
    await b.synced.appendLine('registros/3f2a/atividade/mb.jsonl', '{"id":"3"}')
    await a.engine.sync()
    assert.deepEqual((await b.engine.sync()).conflicts, [])
    await a.engine.sync()
    for (const m of [a, b]) {
      assert.equal(await m.synced.readText(record), 'from b')
      assert.equal(await m.synced.readText('registros/3f2a/partes/p1.json'), 'from a')
      assert.equal(await m.synced.readText('registros/3f2a/atividade/ma.jsonl'), '{"id":"1"}\n{"id":"2"}\n')
      assert.equal(await m.synced.readText('registros/3f2a/atividade/mb.jsonl'), '{"id":"3"}\n')
    }
    await a.synced.rm('registros/3f2a')
    await a.engine.sync()
    await b.engine.sync()
    assert.deepEqual(await b.synced.readdir('registros'), [])
  })

  test('a thing removed on one side and a similar new one do not swallow the other side\'s change', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    const b = machine(remote, 'b')
    const text = Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join('')
    await a.synced.write('registros/x/registro.json', text)
    await a.engine.connect()
    await b.engine.connect()
    await a.synced.rm('registros/x')
    await a.synced.write('registros/y/registro.json', text)
    await a.engine.sync()
    await b.synced.write('registros/x/registro.json', `${text}mine\n`)
    const r = await b.engine.sync()
    assert.deepEqual(r.conflicts, [{ path: 'extensions/issues/registros/x/registro.json', trashed: true }])
    assert.equal(await b.synced.readText('registros/y/registro.json'), text)
  })

  test('a write between the commit and the merge survives: the cycle fails and the next one carries it', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    let late: (() => void) | undefined
    const b = machine(remote, 'b', { guard: () => { late?.(); late = undefined; return [] } }) // runs after the add
    await a.synced.write('r.json', 'base\n')
    await a.engine.connect()
    await b.engine.connect()
    await a.synced.write('r.json', 'from a\n')
    await a.engine.sync()
    await b.synced.write('other.json', 'x')
    const file = join(b.own, 'r.json')
    late = () => writeFileSync(file, 'late\n')
    await assert.rejects(b.engine.sync(), (e: unknown) => e instanceof SyncError && e.code === 'git')
    assert.equal(readFileSync(file, 'utf8'), 'late\n')
    const r = await b.engine.sync()
    assert.deepEqual(r.conflicts, [{ path: 'extensions/issues/r.json', trashed: true }])
    assert.equal(readFileSync(join(b.trashDir, '1970-01-01T000000.000Z', 'extensions', 'issues', 'r.json'), 'utf8'), 'late\n')
    assert.equal(readFileSync(file, 'utf8'), 'from a\n')
  })

  test('a write while a conflict is resolved goes to the trash too; a merge left half done is finished by the next cycle', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    let onConflict: (() => void) | undefined
    const b = machine(remote, 'b', { now: () => { onConflict?.(); onConflict = undefined; return 0 } }) // asked once the merge has stopped
    await a.synced.write('r.json', 'base\n')
    await a.engine.connect()
    await b.engine.connect()
    await a.synced.write('r.json', 'from a\n')
    await a.engine.sync()
    await b.synced.write('r.json', 'from b\n')
    onConflict = () => { throw new Error('died here') }
    await assert.rejects(b.engine.sync(), /died here/)
    const file = join(b.own, 'r.json')
    assert.equal(readFileSync(file, 'utf8'), 'from b\n', 'whole, with no marks')
    onConflict = () => writeFileSync(file, 'later\n')
    const r = await b.engine.sync()
    assert.deepEqual(r.conflicts, [{ path: 'extensions/issues/r.json', trashed: true }])
    assert.deepEqual(r.pulled, ['extensions/issues/r.json'])
    const trashed = (folder: string): string => readFileSync(join(b.trashDir, folder, 'extensions', 'issues', 'r.json'), 'utf8')
    assert.equal(trashed('1970-01-01T000000.000Z'), 'from b\n')
    assert.equal(trashed('1970-01-01T000000.000Z-late'), 'later\n')
    assert.equal(readFileSync(file, 'utf8'), 'from a\n')
    await a.engine.sync()
    assert.equal(await a.synced.readText('r.json'), 'from a\n')
  })

  test('isSent: only what the remote holds, byte for byte, also after a restart; a refused push proves nothing', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    const b = machine(remote, 'b')
    await a.synced.write('r/a.json', '{\r\n"v":1}')
    assert.equal(await a.synced.isSent('r/a.json'), false, 'not connected')
    a.link()
    b.link()
    assert.equal(await a.synced.isSent('r/a.json'), false, 'connected, never sent')
    await a.engine.connect()
    assert.equal(await a.synced.isSent('r/a.json'), true)
    assert.equal(await a.start().isSent('r/a.json'), true, 'another tetherd')
    assert.equal(await a.synced.isSent('r'), false, 'a folder')
    assert.equal(await a.synced.isSent('r/missing.json'), false)
    await b.engine.connect()
    assert.equal(await b.synced.isSent('r/a.json'), true, 'received')
    await a.synced.write('r/a.json', '2')
    assert.equal(await a.synced.isSent('r/a.json'), false, 'changed since')
    await b.synced.write('r/b.json', 'b')
    await b.engine.sync()
    assert.deepEqual(await a.provider.push(), { pushed: false, reason: 'behind' }) // committed here, refused there
    assert.equal(await a.synced.isSent('r/a.json'), false, 'refused')
    await a.engine.sync()
    assert.equal(await a.synced.isSent('r/a.json'), true)
    await a.synced.rm('r/a.json')
    assert.equal(await a.synced.isSent('r/a.json'), false, 'no file here')
  })

  test('conflicts: the machine that lost sees its version, also of a file the other one removed; the winner has nothing to decide', SLOW, async () => {
    const remote = newRemote()
    const a = machine(remote, 'a')
    const b = machine(remote, 'b')
    for (const path of ['r/both.json', 'r/removed.json']) await a.synced.write(path, 'base')
    await a.engine.connect()
    await b.engine.connect()
    await a.synced.write('r/both.json', 'from a')
    await a.synced.rm('r/removed.json')
    await a.engine.sync()
    await b.synced.write('r/both.json', 'from b')
    await b.synced.write('r/removed.json', 'still wanted')
    const heard: string[] = []
    b.synced.onDidChange((e) => { heard.push(...e.paths!) })
    await b.engine.sync()
    await a.engine.sync()
    assert.deepEqual(await a.synced.conflicts(), [])
    const [both, removed, ...more] = await b.start().conflicts()
    assert.deepEqual([both!.path, removed!.path, more], ['r/both.json', 'r/removed.json', []])
    assert.ok([both, removed].every((c) => heard.includes(c!.path)), 'told by onDidChange')
    assert.equal(Buffer.from(await b.synced.readLost(both!.id)).toString(), 'from b')
    assert.equal(await b.synced.tryReadText('r/removed.json'), undefined)
    await b.synced.write('r/removed.json', await b.synced.readLost(removed!.id), { was: null }) // she wants it back
    await b.synced.settle(removed!.id)
    await b.synced.settle(both!.id)
    assert.deepEqual(await b.start().conflicts(), [])
    await b.engine.sync()
    await a.engine.sync()
    assert.equal(await a.synced.readText('r/removed.json'), 'still wanted')
  })

  for (const met of [true, false]) test(`two machines claim the same thing before syncing (${met ? 'both known to the repository' : 'both new to it'}): one keeps it, the other sees whose it is`, SLOW, async () => {
    const remote = newRemote()
    const [a, b] = [machine(remote, 'a'), machine(remote, 'b')]
    for (const m of [a, b]) {
      m.link()
      if (met) { await m.synced.write(`start-${m === a ? 'a' : 'b'}.json`, 'x'); await m.engine.connect() }
    }
    const claim = 'blocks/7.json'
    const heard: string[][] = []
    b.synced.onDidChange((e) => { if (e.paths?.includes(claim)) heard.push(e.paths) })
    for (const m of [a, b]) await m.synced.write(claim, JSON.stringify({ machine: await m.synced.machine() }), { was: null })
    const cycle = (m: typeof a) => met ? m.engine.sync() : m.engine.connect()
    await cycle(a)
    assert.equal(await b.synced.isSent(claim), false, 'not yet known')
    assert.deepEqual((await cycle(b)).conflicts, [{ path: `extensions/issues/${claim}`, trashed: true }])
    await a.engine.sync()
    const owner = async (m: typeof a): Promise<string> => (JSON.parse(await m.synced.readText(claim)) as { machine: string }).machine
    const winner = await a.synced.machine()
    assert.notEqual(winner, await b.synced.machine())
    for (const m of [a, b]) {
      assert.equal(await owner(m), winner)
      assert.equal(await m.synced.isSent(claim), true)
    }
    assert.equal(heard.length, 1)
    await assert.rejects(b.synced.write(claim, 'mine', { was: null }), { code: 'changed' })
  })

  test('the secrets guard sees an attachment that is not text', async () => {
    const a = machine(newRemote(), 'a')
    await a.synced.write('anexos/a.bin', Buffer.concat([Buffer.from([0xff, 0, 0xc3]), Buffer.from(`tsk1:${'A'.repeat(43)}`), Buffer.from([0xfe])]))
    await assert.rejects(a.engine.connect(), (e: unknown) => e instanceof SyncError && e.code === 'guard' && e.message.includes('extensions/issues/anexos/a.bin'))
  })
})
