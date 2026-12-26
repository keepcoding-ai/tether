// The beings as functions (src/daemon/functions/beings.ts), on a door with a test home and no tetherd: a being of total reach
// manages them through find, describe and run; to any other caller they do not exist; no key in an answer, an error or the log.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import type { FunctionOutcome } from '../../app/shared/functions.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { beingKeyPath, type BeingReach } from '../../src/daemon/beings/registry.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import { beingFunctions } from '../../src/daemon/functions/beings.ts'
import { callFunctionTool } from '../../src/daemon/functions/mcp.ts'
import type { FunctionCaller } from '../../src/daemon/functions/registry.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const IDS = ['being.add', 'being.home', 'being.list', 'being.reach', 'being.remove', 'being.renew']
const TOTAL: BeingReach = { desks: 'all', house: 'yes' }
interface Row { id: string; name: string; reach: BeingReach; home?: string; keyPath: string; you: boolean }

describe('the beings as functions', () => {
  const home = tempHome()
  const logs: string[] = []
  const said: string[] = []
  const keys = new Set<string>()
  const places: string[] = []
  const door = new DoorHost({ log: (m) => logs.push(m), beings: true })
  const deps = { registry: () => door.beings?.registry, home, total: (id: string) => !door.isolated(id), log: (m: string) => { logs.push(m) } }
  const sol = beingFunctionCaller({ id: 'being-sol', name: 'Sol' })

  /** Every key file there is now: read after each call, so that no key of any moment is missed. */
  const readKeys = (): void => {
    for (const { id } of door.beings!.registry.list()) if (existsSync(beingKeyPath(home, id))) keys.add(readFileSync(beingKeyPath(home, id), 'utf8').trim())
  }
  const run = async (caller: FunctionCaller, id: string, input?: unknown): Promise<FunctionOutcome> => {
    readKeys()
    const r = (await callFunctionTool(door.functions, caller, 'run', { id, ...(input !== undefined ? { input } : {}) }))!
    said.push(JSON.stringify(r))
    readKeys()
    return r.structuredContent as FunctionOutcome
  }
  const done = async <T = { being: Row }>(caller: FunctionCaller, id: string, input?: unknown): Promise<T> => {
    const r = await run(caller, id, input)
    assert.ok(r.ok, JSON.stringify(r))
    return r.output as T
  }
  const code = async (caller: FunctionCaller, id: string, input?: unknown): Promise<string> => { const r = await run(caller, id, input); return r.ok ? 'ok' : r.code }

  before(async () => {
    door.attach({ home, stateOf: () => undefined, list: () => [], meta: () => undefined, broadcast: () => {} } as unknown as SlotPort)
    door.functions.declare(beingFunctions(deps))
    const { registry } = door.beings!
    await registry.add('Sol', TOTAL)
    await registry.add('Casa', { house: 'yes' })
    await registry.add('Mesas', { desks: 'all' })
    await registry.add('Ana')
  })
  after(async () => { await door.closing(); for (const h of [home, ...places]) await removeHome(h) })

  test('a being of total reach finds, reads, lists, adds, changes, renews and removes', async () => {
    assert.deepEqual(door.functions.search(sol, 'being', 50)!.found.map((f) => f.id).sort(), IDS)
    for (const id of IDS) {
      const info = door.functions.describe(sol, id)!
      assert.equal(info.scope, 'person')
      assert.equal(info.houseEffect === undefined, id === 'being.list', id)
    }
    const { beings } = await done<{ beings: Row[] }>(sol, 'being.list')
    assert.deepEqual(beings.filter((b) => b.you).map((b) => b.id), ['being-sol'])
    assert.deepEqual(Object.keys(beings[0]!).sort(), ['createdAt', 'id', 'keyPath', 'name', 'reach', 'you'])

    const lia = (await done(sol, 'being.add', { name: 'Lia' })).being
    assert.deepEqual([lia.id, lia.reach, lia.keyPath], ['being-lia', TOTAL, beingKeyPath(home, 'being-lia')])
    assert.deepEqual((await done(sol, 'being.add', { name: 'Rui', desks: 'own', house: 'no' })).being.reach, { desks: 'own', house: 'no' })
    assert.deepEqual((await done(sol, 'being.add', { name: 'Mel', desks: 'all' })).being.reach, { desks: 'all', house: 'no' })

    assert.deepEqual((await done(sol, 'being.reach', { being: 'being-lia', house: 'no' })).being.reach, { desks: 'all', house: 'no' })
    assert.equal(await code(sol, 'being.reach', { being: 'being-lia' }), 'invalid-input')

    const place = realpathSync.native(tempHome()); places.push(place)
    mkdirSync(join(place, 'lia'))
    assert.equal((await done(sol, 'being.home', { being: 'being-lia', home: join(place, 'lia') })).being.home, join(place, 'lia'))
    assert.equal((await done<{ beings: Row[] }>(sol, 'being.list')).beings.find((b) => b.id === 'being-lia')!.home, join(place, 'lia'))
    for (const bad of [home, join(place, 'none'), 'lia']) assert.equal(await code(sol, 'being.home', { being: 'being-lia', home: bad }), 'bad-home', bad)
    assert.equal(await code(sol, 'being.home', { being: 'being-lia', clear: false }), 'invalid-input', 'taking it away is said, never implied')
    assert.equal('home' in (await done(sol, 'being.home', { being: 'being-lia', clear: true })).being, false)

    const old = readFileSync(lia.keyPath, 'utf8')
    assert.equal((await done(sol, 'being.renew', { being: 'being-lia' })).being.keyPath, lia.keyPath)
    const fresh = readFileSync(lia.keyPath, 'utf8')
    assert.deepEqual([old, fresh].map((k) => door.beings!.registry.verify('being-lia', k)), [false, true])

    assert.equal(await code(sol, 'being.remove', { being: 'being-lia' }), 'needs-confirm')
    assert.ok(door.beings!.registry.has('being-lia'))
    await done(sol, 'being.remove', { being: 'being-lia', confirm: true })
    assert.deepEqual([door.beings!.registry.has('being-lia'), existsSync(lia.keyPath)], [false, false])
    const gone = { being: 'being-lia', confirm: true }
    for (const [id, input] of [['being.reach', { ...gone, desks: 'all' }], ['being.home', { being: 'being-lia', clear: true }], ['being.renew', gone], ['being.remove', gone]] as const) assert.equal(await code(sol, id, input), 'unknown-being', id)
    for (const did of ['registrou being-lia', 'mudou o alcance de being-lia', 'mudou a pasta de being-lia', 'tirou a pasta de being-lia', 'renovou a chave de being-lia', 'removeu being-lia']) {
      assert.equal(logs.filter((l) => l.startsWith(`beings: o ser "Sol" (being-sol) ${did}`)).length, 1, did)
    }
  })

  test('to a being with only the house, with only the desks, or isolated they do not exist, as an invented id; nor to who is no being', async () => {
    const before = door.beings!.registry.list()
    const input: Record<string, unknown> = { 'being.add': { name: 'Intrusa' }, 'being.list': {}, 'being.home': { being: 'being-ana', home: places[0] }, 'being.reach': { being: 'being-ana', ...TOTAL }, 'being.renew': { being: 'being-ana' }, 'being.remove': { being: 'being-ana', confirm: true } }
    const pane: FunctionCaller = { verb: { slotId: 's1', state: { slotId: 's1' } as SlotState, via: 'mcp', proven: true }, by: { slotId: 's1' } }
    const others = ['Casa', 'Mesas', 'Ana'].map((name) => beingFunctionCaller({ id: `being-${name.toLowerCase()}`, name }))
    for (const caller of others) {
      assert.deepEqual(door.functions.search(caller, 'being', 50)!.found, [])
      for (const id of IDS) {
        assert.equal(door.functions.describe(caller, id), undefined)
        const refused = await run(caller, id, input[id])
        assert.deepEqual(refused, JSON.parse(JSON.stringify(await run(caller, 'being.nope', {})).replace('being.nope', id)))
      }
    }
    // The function itself refuses, with no catalog in front of it.
    for (const caller of [...others, pane]) for (const fn of beingFunctions(deps)) await assert.rejects(async () => fn.run(caller, input[fn.info.id] as Record<string, unknown>), { code: 'unknown-function' })
    assert.deepEqual(door.beings!.registry.list(), before)
  })

  test('against itself only with confirm; and no key anywhere', async () => {
    // A key in the wrong place is not repeated.
    const key = readFileSync(beingKeyPath(home, 'being-ana'), 'utf8').trim()
    for (const input of [{ being: key, confirm: true }, { being: 'being-ana', [key]: 1, confirm: key }]) assert.notEqual(await code(sol, 'being.remove', input), 'ok')
    assert.equal(await code(sol, 'being.reach', { being: 'being-ana', desks: key }), 'invalid-input')

    const mine = { being: 'being-sol' }
    const before = door.beings!.registry.get('being-sol')
    for (const [id, input] of [['being.remove', mine], ['being.remove', { ...mine, confirm: false }], ['being.renew', mine], ['being.reach', { ...mine, desks: 'own' }], ['being.reach', { ...mine, house: 'no' }]] as const) assert.equal(await code(sol, id, input), 'needs-confirm', id)
    assert.deepEqual(door.beings!.registry.get('being-sol'), before)
    await done(sol, 'being.renew', { ...mine, confirm: true })
    await done(sol, 'being.reach', { ...mine, house: 'no', confirm: true })
    assert.equal(await code(sol, 'being.list'), 'unknown-function', 'it cut its own access')
    await door.beings!.registry.setReach('being-sol', TOTAL)
    await done(sol, 'being.remove', { ...mine, confirm: true })
    assert.equal(door.beings!.registry.has('being-sol'), false)

    said.push(JSON.stringify(door.functions.list()))
    const text = [...said, ...logs].join('\n')
    assert.ok(keys.size >= 9, `${keys.size} keys seen`)
    for (const k of keys) {
      assert.match(k, /^[0-9a-f]{64}$/)
      assert.equal(text.includes(k) || text.includes(createHash('sha256').update(k).digest('hex')), false)
    }
  })
})
