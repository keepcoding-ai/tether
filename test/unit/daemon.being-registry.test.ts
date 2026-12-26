// The registry of beings: ids, the private key file, digest only on disk, renewal and removal, an unreadable file kept as
// it is, and no key in anything the registry returns, logs or throws.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, parse } from 'node:path'
import { afterEach, describe, test } from 'node:test'
import { inspect } from 'node:util'
import { isBeingId } from '../../src/daemon/beings/id.ts'
import { beingKeyPath, BeingRegistry, beingsPath } from '../../src/daemon/beings/registry.ts'
import { readKeyFile } from '../../src/daemon/pipe-key.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

describe('registry of beings', () => {
  const homes: string[] = []
  const logs: string[] = []
  const log = (m: string): void => { logs.push(m) }
  const open = async (home = tempHome()): Promise<{ home: string; reg: BeingRegistry }> => {
    if (!homes.includes(home)) homes.push(home)
    const reg = new BeingRegistry(home, log)
    await reg.ready
    return { home, reg }
  }
  const keyIn = (path: string): string => readFileSync(path, 'utf8')

  afterEach(async () => {
    delete process.env.TETHER_TEST_KEY_ACL_FAIL
    logs.length = 0
    for (const home of homes.splice(0)) await removeHome(home)
  })

  test('isBeingId', () => {
    for (const ok of ['being-a', 'being-joao-2', `being-${'a'.repeat(40)}`]) assert.equal(isBeingId(ok), true, ok)
    for (const no of ['being-', 'a', 'being-A', 'being-a/b', 'being-a.', 'being--a', 'being-a-', `being-${'a'.repeat(41)}`]) assert.equal(isBeingId(no), false, no)
  })

  test('add: a slug id, a private key file, only the digest kept, and it survives a reopen', async () => {
    const { home, reg } = await open()
    const { being, keyPath } = await reg.add('  João da Silva! ')
    assert.equal(being.id, 'being-joao-da-silva')
    assert.equal(being.name, 'João da Silva!')
    assert.equal(keyPath, beingKeyPath(home, being.id))
    const key = keyIn(keyPath)
    assert.match(key, /^[0-9a-f]{64}$/)
    assert.ok(await readKeyFile(keyPath), 'the key file passes the private check')
    assert.equal(being.sha256, createHash('sha256').update(key).digest('hex'))
    assert.equal(readFileSync(beingsPath(home), 'utf8').includes(key), false)
    assert.equal(reg.verify(being.id, key), true)
    for (const wrong of [undefined, '', 'x', 'f'.repeat(64)]) assert.equal(reg.verify(being.id, wrong), false)
    assert.equal(reg.verify('being-nobody', key), false)

    const again = (await open(home)).reg
    assert.deepEqual(again.list(), [being])
    assert.deepEqual(again.get(being.id), being)
    assert.equal(again.verify(being.id, key), true)
  })

  test('the reach: isolated by default and when damaged; a change is told, kept, and refused when unknown', async () => {
    const { home, reg } = await open()
    const { being } = await reg.add('Ana')
    assert.deepEqual([being.reach, reg.reachOf(being.id), reg.reachOf('being-nobody')], Array(3).fill({ desks: 'own', house: 'no' }))
    const seen: unknown[] = []
    reg.onDidChange((c) => seen.push([c.type, c.being.reach]))
    await reg.setReach(being.id, { desks: 'all' })
    await reg.setReach(being.id, { desks: 'all' })
    await reg.setReach(being.id, { house: 'yes' })
    assert.deepEqual(seen, [['reach', { desks: 'all', house: 'no' }], ['reach', { desks: 'all', house: 'yes' }]])
    for (const bad of [{ desks: 'todas' }, { house: true }, { desks: null }]) await assert.rejects(reg.setReach(being.id, bad as never), /deve ser/)
    await assert.rejects(reg.setReach('being-nobody', { desks: 'all' }), /não existe/)
    reg.get(being.id)!.reach.house = 'no'
    assert.deepEqual((await open(home)).reg.reachOf(being.id), { desks: 'all', house: 'yes' })
    assert.deepEqual((await reg.renew(being.id)).being.reach, { desks: 'all', house: 'yes' })

    const file = JSON.parse(readFileSync(beingsPath(home), 'utf8')) as { beings: Record<string, unknown>[] }
    for (const reach of [undefined, null, 'all', [], {}, { desks: 'all' }, { desks: 'all', house: 'sim' }, { desks: ['all'], house: 'yes' }]) {
      writeFileSync(beingsPath(home), JSON.stringify({ ...file, beings: [{ ...file.beings[0], reach }] }))
      assert.deepEqual((await open(home)).reg.reachOf(being.id), { desks: 'own', house: 'no' }, JSON.stringify(reach))
    }

    // What cannot be written is not given; what is taken back is gone all the same.
    mkdirSync(`${beingsPath(home)}.${process.pid}.tmp`)
    await assert.rejects(reg.setReach(being.id, { desks: 'own' }), /não consegui gravar/)
    assert.deepEqual(reg.reachOf(being.id), { desks: 'own', house: 'yes' })
    await assert.rejects(reg.setReach(being.id, { desks: 'all' }), /não consegui gravar/)
    assert.deepEqual(reg.reachOf(being.id), { desks: 'own', house: 'yes' })
  })

  test('the home: none by default, kept with links resolved, told, taken away, and gone with the being', async () => {
    const { home, reg } = await open()
    const place = realpathSync.native(tempHome()); homes.push(place)
    const mine = join(place, 'mine'), other = join(place, 'other')
    mkdirSync(mine); mkdirSync(other); symlinkSync(mine, join(place, 'way'), 'junction')
    const { being } = await reg.add('Ana')
    assert.equal(Object.hasOwn(being, 'home'), false)
    assert.equal(await reg.homeOf(being.id), undefined)
    const seen: unknown[] = []
    reg.onDidChange((c) => seen.push([c.type, c.being.home]))
    assert.equal((await reg.setHome(being.id, join(place, 'way'))).home, mine)
    await reg.setHome(being.id, mine)
    assert.deepEqual(seen, [['home', mine]])
    assert.equal((await reg.setReach(being.id, { desks: 'all' })).home, mine)
    assert.equal((await reg.renew(being.id)).being.home, mine)
    await assert.rejects(reg.setHome('being-nobody', mine), /não existe o ser/)
    const again = (await open(home)).reg
    assert.deepEqual([again.get(being.id)!.home, await again.homeOf(being.id), await again.homeOf('being-nobody')], [mine, mine, undefined])

    renameSync(mine, join(place, 'moved')); symlinkSync(other, mine, 'junction')
    assert.equal(await again.homeOf(being.id), undefined, 'a link in its place gives nothing')
    assert.equal((await again.setHome(being.id, undefined)).home, undefined)
    assert.equal(readFileSync(beingsPath(home), 'utf8').includes('"home"'), false)
    await again.setHome(being.id, other)
    await again.remove(being.id)
    assert.equal((await again.add('Ana')).being.home, undefined)
  })

  test('the home: each folder that cannot be one is refused, and in the file it counts as none', async () => {
    const place = realpathSync.native(tempHome())
    const home = join(place, 'tether', 'data')
    mkdirSync(home, { recursive: true })
    const good = join(place, 'good'), user = join(place, 'users', 'me')
    mkdirSync(good); mkdirSync(user, { recursive: true }); writeFileSync(join(place, 'file.txt'), 'x')
    symlinkSync(join(home, 'beings'), join(place, 'into-data'), 'junction')
    const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME', had = process.env[key]
    try {
      process.env[key] = user
      homes.push(home, place)
      const { reg: r } = await open(home)
      const { being } = await r.add('Ana')
      await r.setHome(being.id, good)
      const textual: [unknown, RegExp][] = [
        ['', /absoluto/], ['good', /absoluto/], ['../good', /absoluto/], [7, /absoluto/], [`${good}\n`, /absoluto/],
        ['\\\\server\\share\\x', /rede/], ['//server/share/x', /rede/], ['\\\\?\\C:\\x', /rede/],
        [parse(place).root, /raiz/], [user, /usuário/], [dirname(user), /usuário/], [join(user, 'x', '..'), /usuário/],
        [home, /dados do tether/], [dirname(home), /dados do tether/], [join(home, 'beings'), /dados do tether/],
        ...(process.platform === 'win32' ? [['C:good', /absoluto/], ['\\good', /absoluto/]] as [unknown, RegExp][] : []),
      ]
      for (const [bad, why] of [...textual, [join(place, 'none'), /não existe/], [join(place, 'file.txt'), /de um arquivo/], [join(place, 'into-data'), /dados do tether/]] as [unknown, RegExp][]) {
        await assert.rejects(r.setHome(being.id, bad as string), (e: Error & { code?: string }) => why.test(e.message) && e.code === 'bad-home', String(bad))
      }
      assert.equal(r.get(being.id)!.home, good, 'a refusal changes nothing')
      const file = JSON.parse(readFileSync(beingsPath(home), 'utf8')) as { beings: Record<string, unknown>[] }
      for (const bad of [...textual.map(([b]) => b), null, {}, [good]]) {
        file.beings[0]!.home = bad
        writeFileSync(beingsPath(home), JSON.stringify(file))
        const read = (await open(home)).reg
        assert.deepEqual([read.size, read.get(being.id)!.home, await read.homeOf(being.id)], [1, undefined, undefined], String(bad))
      }
    } finally {
      if (had === undefined) delete process.env[key]; else process.env[key] = had
    }
  })

  test('two beings cannot share an id, also when added at once; bad names are refused', async () => {
    const { reg } = await open()
    const both = await Promise.allSettled([reg.add('Ana'), reg.add('aná')])
    assert.deepEqual(both.map((r) => r.status), ['fulfilled', 'rejected'])
    const { keyPath } = (both[0] as PromiseFulfilledResult<{ keyPath: string }>).value
    assert.equal(reg.verify('being-ana', keyIn(keyPath)), true)
    assert.match(String((both[1] as PromiseRejectedResult).reason), /já existe um ser/)
    for (const bad of ['', '  ', '!!!', 'a\nb', 'x'.repeat(81)]) await assert.rejects(reg.add(bad))
    assert.equal(reg.list().length, 1)
  })

  test('renew and remove end the old key; listeners are told until disposed', async () => {
    const { home, reg } = await open()
    const seen: string[] = []
    const sub = reg.onDidChange((c) => seen.push(`${c.type} ${c.being.id}`))
    const { being, keyPath } = await reg.add('Bia')
    const first = keyIn(keyPath)
    assert.equal((await reg.renew(being.id)).keyPath, keyPath)
    const second = keyIn(keyPath)
    assert.notEqual(second, first)
    assert.equal(reg.verify(being.id, first), false)
    assert.equal(reg.verify(being.id, second), true)

    const removal = reg.remove(being.id)
    assert.equal(reg.verify(being.id, second), false, 'refused from the call on')
    assert.equal(await removal, true)
    assert.equal(existsSync(keyPath), false)
    assert.equal(await reg.remove(being.id), false)
    await assert.rejects(reg.renew(being.id), /não existe/)
    assert.deepEqual((await open(home)).reg.list(), [])
    assert.deepEqual(seen, ['added being-bia', 'renewed being-bia', 'removed being-bia'])
    sub.dispose()
    await reg.add('Caio')
    assert.equal(seen.length, 3)
  })

  test('the port is kept, with or without beings', async () => {
    const { home, reg } = await open()
    assert.equal(reg.port(), undefined)
    await reg.setPort(4321)
    await reg.add('Dora')
    await assert.rejects(reg.setPort(70000))
    assert.equal((await open(home)).reg.port(), 4321)
  })

  test('a key file that cannot be made private registers nothing', { skip: process.platform !== 'win32' ? 'Windows ACLs' : false }, async () => {
    const { home, reg } = await open()
    process.env.TETHER_TEST_KEY_ACL_FAIL = '1'
    await assert.rejects(reg.add('Eva'), /nada foi registrado/)
    assert.deepEqual(reg.list(), [])
    assert.equal(existsSync(beingsPath(home)), false)
    assert.equal(existsSync(beingKeyPath(home, 'being-eva')), false)
  })

  test('an unreadable file is logged, never written over, and accepted again once readable', async () => {
    for (const bad of ['{ broken', '{"v":2,"beings":[]}', '{"v":1,"beings":[{"id":"../x"}]}']) {
      const home = tempHome()
      mkdirSync(dirname(beingsPath(home)), { recursive: true })
      writeFileSync(beingsPath(home), bad)
      logs.length = 0
      const { reg } = await open(home)
      assert.ok(logs.some((m) => m.includes('ilegível')))
      await assert.rejects(reg.add('Fia'), /não consigo ler/)
      await assert.rejects(reg.setPort(5000), /não consigo ler/)
      assert.equal(readFileSync(beingsPath(home), 'utf8'), bad)
      assert.equal(existsSync(beingKeyPath(home, 'being-fia')), false)
      writeFileSync(beingsPath(home), '{"v":1,"beings":[]}')
      assert.equal((await reg.add('Fia')).being.id, 'being-fia')
    }
  })

  test('a file that turns unreadable while open is not written over either', async () => {
    const { home, reg } = await open()
    const { being, keyPath } = await reg.add('Gil')
    const key = keyIn(keyPath)
    writeFileSync(beingsPath(home), 'broken')
    await assert.rejects(reg.add('Hugo'), /não consigo ler/)
    await assert.rejects(reg.renew(being.id), /não consigo ler/)
    assert.equal(keyIn(keyPath), key)
    await assert.rejects(reg.remove(being.id), /não consigo ler/)
    assert.equal(reg.verify(being.id, key), false)
    assert.equal(readFileSync(beingsPath(home), 'utf8'), 'broken')
  })

  test('the key is in no return value, event, log line or error', async () => {
    const { home, reg } = await open()
    const out: unknown[] = []
    reg.onDidChange((c) => out.push(c))
    reg.onDidChange(() => { throw new Error('listener') })
    const fails = async (p: Promise<unknown>): Promise<void> => { out.push(await p.then(() => assert.fail('should reject'), (e: unknown) => e)) }
    const keys: string[] = []
    const added = await reg.add('Iris')
    keys.push(keyIn(added.keyPath))
    const renewed = await reg.renew(added.being.id)
    keys.push(keyIn(renewed.keyPath))
    out.push(added, renewed, reg.list(), reg.get(added.being.id))
    await fails(reg.add('Iris'))
    await fails(reg.renew(keys[1]!))
    process.env.TETHER_TEST_KEY_ACL_FAIL = '1'
    if (process.platform === 'win32') await fails(reg.renew(added.being.id))
    delete process.env.TETHER_TEST_KEY_ACL_FAIL
    // A folder where the temp file goes makes the write fail.
    mkdirSync(`${beingsPath(home)}.${process.pid}.tmp`)
    await fails(reg.add('Juca'))
    assert.equal(reg.get('being-juca'), undefined)
    assert.equal(existsSync(beingKeyPath(home, 'being-juca')), false)
    await fails(reg.renew(added.being.id))
    keys.push(keyIn(added.keyPath))
    assert.equal(reg.verify(added.being.id, keys[2]), true, 'the record follows the key file')
    await fails(reg.remove(added.being.id))
    assert.equal(reg.verify(added.being.id, keys[2]), false)

    const text = [...logs, inspect(out, { depth: 8 })].join('\n')
    assert.ok(logs.length > 0)
    for (const key of keys) assert.equal(text.includes(key), false)
  })
})
