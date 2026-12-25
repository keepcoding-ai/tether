// The sync of an extension's files (`api.synced`) as two machines of one person live it: two homes, each with a real tetherd and
// the extension of test/fixtures/synced-ext, one bare repository, and every cycle run by the real CLI. No app: that a write asks
// the app for a sync is seen here, what the app does with it is in its own tests. The steps go in order, over the same homes.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { pidAlive, sleep } from '../unit/daemon.basics.ts'
import { bareRemote, PROBE, SyncHome } from './sync-homes.ts'

/** Each cycle is some twenty git processes. */
const SLOW = { timeout: 300_000 }

async function until(cond: () => Promise<boolean> | boolean, what: string, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !(await cond());) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`)
    await sleep(50)
  }
}

const pathsOf = (changes: { paths?: string[] }[]): string[] => {
  assert.ok(changes.every((c) => c.paths), 'every notice names its paths')
  return changes.flatMap((c) => c.paths!).sort()
}

describe('two homes, two tetherds and one repository', () => {
  let root: string
  let remote: string
  let a: SyncHome
  let b: SyncHome

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'tether-sync-'))
    remote = bareRemote(root)
    a = new SyncHome(root, 'a')
    b = new SyncHome(root, 'b')
    await a.start()
    await b.start()
  }, SLOW)
  after(async () => {
    const pids = [a, b].flatMap((m) => m?.client ? [m.client.hello.pid] : [])
    await a?.discard()
    await b?.discard()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    assert.deepEqual(pids.filter(pidAlive), [], 'no tetherd left behind')
  }, SLOW)

  test('machine, connected and isSent, before and after the first sync, and through a restart of tetherd', SLOW, async () => {
    const [ma, mb] = [await a.call<string>('machine'), await b.call<string>('machine')]
    assert.match(ma, /^[0-9a-f-]{36}$/)
    assert.notEqual(ma, mb)
    await a.write('start.json', '{"v":1}')
    assert.deepEqual([await a.call('connected'), await a.call('isSent', 'start.json')], [false, false])
    await a.heard()

    assert.equal((await a.connect(remote)).pushed, true)
    assert.deepEqual([await a.call('connected'), await a.call('isSent', 'start.json')], [true, true])
    assert.deepEqual(await a.heard(), { changes: [], sends: 1 }, 'told of the send, and never of its own write')

    await b.connect(remote)
    const got = await b.heard()
    assert.deepEqual([pathsOf(got.changes), got.sends], [['start.json'], 1])
    assert.equal(await b.call('isSent', 'start.json'), true, 'received is in the remote too')

    const before = a.client!.hello.pid
    await a.stop()
    assert.equal(pidAlive(before), false)
    await a.start()
    assert.notEqual(a.client!.hello.pid, before)
    assert.deepEqual([await a.call('machine'), await a.call('connected'), await a.call('isSent', 'start.json')], [ma, true, true])
    await a.write('start.json', '{"v":2}')
    assert.equal(await a.call('isSent', 'start.json'), false, 'changed since')
  })

  test('text and bytes arrive as they were written, and the other side is told exactly those paths', SLOW, async () => {
    const text = '\uFEFF{\r\n  "título": "ação ✓"\n}\r\n'
    const bytes = Buffer.from(Uint8Array.from({ length: 200_000 }, (_, i) => (i * 31 + (i >> 8)) % 256))
    await a.write('registros/7/registro.json', text)
    await a.writeBytes('registros/7/anexos/foto.bin', bytes)
    await a.writeBytes('registros/7/anexos/vazio.bin', new Uint8Array())
    await a.sync()
    await b.heard()
    await b.sync()
    assert.deepEqual(pathsOf((await b.heard()).changes), ['registros/7/anexos/foto.bin', 'registros/7/anexos/vazio.bin', 'registros/7/registro.json', 'start.json'])
    assert.equal(await b.read('registros/7/registro.json'), text)
    assert.ok((await b.readBytes('registros/7/anexos/foto.bin')).equals(bytes))
    for (const f of ['registros/7/registro.json', 'registros/7/anexos/foto.bin', 'registros/7/anexos/vazio.bin']) {
      assert.ok(readFileSync(join(b.folder, f)).equals(readFileSync(join(a.folder, f))), f)
    }
  })

  test('a write asks the app for a sync; one that changes nothing, and what arrives, do not', SLOW, async () => {
    const [appA, appB] = [await a.app(), await b.app()]
    try {
      let askedA = 0
      let askedB = 0
      appA.on('synced-written', () => { askedA++ })
      appB.on('synced-written', () => { askedB++ })
      a.client!.on('synced-written', () => assert.fail('only the app is asked'))
      await a.write('pedido.json', '1')
      await until(() => askedA === 1, 'the request for a sync')
      await sleep(1_200) // past the window that joins the writes of one second
      assert.deepEqual(await a.write('pedido.json', '1'), { changed: false })
      await a.sync()
      await b.sync()
      assert.equal(await b.read('pedido.json'), '1')
      assert.deepEqual([askedA, askedB], [1, 0])
    } finally { appA.close(); appB.close() }
  })

  test('different files changed on both sides, and one activity file per machine, all stay on both', SLOW, async () => {
    const log = (m: SyncHome): string => `registros/7/atividade/${m.name}.jsonl`
    for (const m of [a, b]) {
      await m.write(`registros/7/partes/${m.name}.json`, `from ${m.name}`)
      for (const n of [1, 2]) await m.call('appendLine', log(m), JSON.stringify({ by: m.name, n }))
    }
    await a.write('start.json', 'a changed the one b did not')
    await a.sync()
    assert.deepEqual((await b.sync()).conflicts, [])
    for (const m of [a, b]) await m.call('appendLine', log(m), JSON.stringify({ by: m.name, n: 3 }))
    assert.deepEqual((await a.sync()).conflicts, [])
    assert.deepEqual((await b.sync()).conflicts, [])
    assert.deepEqual((await a.sync()).conflicts, [])
    for (const m of [a, b]) {
      assert.equal(await m.read('start.json'), 'a changed the one b did not')
      for (const by of [a, b]) {
        assert.equal(await m.read(`registros/7/partes/${by.name}.json`), `from ${by.name}`)
        assert.equal(await m.read(log(by)), [1, 2, 3].map((n) => `${JSON.stringify({ by: by.name, n })}\n`).join(''))
      }
    }
  })

  test('the same file changed on both sides: the remote\'s stands, the other is in the trash and in the report', SLOW, async () => {
    const path = 'registros/7/registro.json'
    await a.write(path, 'from a')
    await b.write(path, 'from b')
    await b.heard()
    assert.deepEqual((await a.sync()).conflicts, [])
    assert.deepEqual((await b.sync()).conflicts, [{ path: `extensions/${PROBE}/${path}`, trashed: true }])
    await a.sync()
    for (const m of [a, b]) assert.equal(await m.read(path), 'from a')
    assert.ok(pathsOf((await b.heard()).changes).includes(path), 'the one that lost is told')
    const trash = join(b.home, 'sync-trash')
    const [stamp, ...more] = readdirSync(trash)
    assert.deepEqual(more, [])
    assert.equal(readFileSync(join(trash, stamp!, 'extensions', PROBE, ...path.split('/')), 'utf8'), 'from b')

    const [lost, ...others] = await b.conflicts()
    assert.deepEqual([lost!.path, others], [path, []])
    assert.equal((await b.readLost(lost!.id)).toString(), 'from b')
    assert.equal(await b.read(path), 'from a', 'the two versions, side by side')
    await b.call('settle', lost!.id)
    assert.deepEqual(await b.conflicts(), [])
    assert.deepEqual(await a.conflicts(), [], 'nothing to decide where it won')
    await b.stop()
    await b.start()
    assert.deepEqual(await b.conflicts(), [], 'settled for good')
    assert.equal((await b.readLost(lost!.id)).toString(), 'from b')
  })

  test('lines far apart of the same file changed on both sides are a conflict too: nothing nobody wrote', SLOW, async () => {
    const path = 'registros/8/registro.json'
    const text = (first: string, last: string): string => JSON.stringify({ a: first, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i])), z: last }, null, 2)
    await a.write(path, text('1', '1'))
    await a.sync()
    await b.sync()
    await a.write(path, text('from a', '1'))
    await b.write(path, text('1', 'from b'))
    await a.sync()
    await b.sync()
    const [lost, ...others] = await b.conflicts()
    assert.deepEqual([lost!.path, others], [path, []])
    assert.equal(await b.read(path), text('from a', '1'))
    assert.equal((await b.readLost(lost!.id)).toString(), text('1', 'from b'))
    const listed = await b.call<{ path: string; size: number }[]>('list', 'registros/8')
    assert.deepEqual(listed.map((f) => [f.path, f.size]), [[path, text('from a', '1').length]])
    await b.call('settle', lost!.id)
  })

  test('both reserve the same number before syncing: one confirms it, the other sees whose it is and confirms the next', SLOW, async () => {
    assert.deepEqual([await a.reserve(1), await b.reserve(1)], [1, 1])
    await a.sync()
    await until(async () => (await a.reservation()).confirmed === 1, 'a to confirm the block 1')
    assert.equal((await b.reservation()).confirmed, 0)
    await b.sync()
    await until(async () => (await b.reservation()).wanted === 2, 'b to try the next')
    assert.deepEqual(await b.reservation(), { wanted: 2, confirmed: 0, lost: [`1:${await a.call('machine')}`] })
    await b.sync()
    await until(async () => (await b.reservation()).confirmed === 2, 'b to confirm the block 2')
    await a.sync()
    assert.deepEqual(await a.reservation(), { wanted: 1, confirmed: 1, lost: [] })
    for (const m of [a, b]) {
      const holders = await Promise.all([1, 2].map(async (n) => (JSON.parse(await m.read(`blocks/${n}.json`)) as { machine: string }).machine))
      assert.deepEqual(holders, [await a.call('machine'), await b.call('machine')])
    }
  })

  test('a tetherd that was down during a cycle finds everything when it starts, and the next cycle tells it', SLOW, async () => {
    await b.stop()
    await a.write('fora/novo.json', 'while b was down')
    await a.write('start.json', 'changed while b was down')
    await a.call('rm', 'pedido.json')
    await a.sync()
    await b.sync()
    await b.start()
    assert.deepEqual(await b.heard(), { changes: [], sends: 0 })
    assert.equal(await b.read('fora/novo.json'), 'while b was down')
    assert.equal(await b.read('start.json'), 'changed while b was down')
    assert.ok(!(await b.call<{ name: string }[]>('readdir', '')).some((e) => e.name === 'pedido.json'))
    assert.equal(await b.call('isSent', 'fora/novo.json'), true)
    await b.sync()
    assert.deepEqual(pathsOf((await b.heard()).changes), ['fora/novo.json', 'pedido.json', 'start.json'])
    const tree = (m: SyncHome): string[] => readdirSync(m.folder, { recursive: true, encoding: 'utf8' }).sort()
    assert.deepEqual(tree(b), tree(a))
  })
})
