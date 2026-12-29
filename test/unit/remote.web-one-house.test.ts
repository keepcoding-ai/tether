// One house per device (remote/web/src/pair.ts, store.ts, main.ts): with a house stored nothing pairs with another, whatever link
// opened the page, and left with more than one record the device goes to the one it uses, never to the first by key.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, test } from 'node:test'
import { pair } from '../../remote/web/src/pair.ts'
import { houseOf, loadHouse } from '../../remote/web/src/store.ts'

type Row = { id: string; houseName: string; pairedAtMs: number; usedAtMs?: number }
let rows: Row[] = []
let sockets = 0

/** The little of IndexedDB that `loadHouse` uses: every record, in the order of the key. */
const fakeIndexedDB = {
  open() {
    const db = {
      transaction() {
        const tx: { oncomplete?: () => void; objectStore(): unknown } = {
          objectStore: () => ({
            getAll: () => {
              const req: { result: Row[]; onsuccess?: () => void } = { result: [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)) }
              queueMicrotask(() => { req.onsuccess?.(); tx.oncomplete?.() })
              return req
            },
          }),
        }
        return tx
      },
      close() {},
    }
    const req: { result: typeof db; onsuccess?: () => void } = { result: db }
    queueMicrotask(() => req.onsuccess?.())
    return req
  },
}

describe('one house per device', () => {
  const g = globalThis as Record<string, unknown>
  const kept = { indexedDB: g.indexedDB, WebSocket: g.WebSocket }
  before(() => {
    g.indexedDB = fakeIndexedDB
    g.WebSocket = class { constructor() { sockets++; throw new Error('no network in this test') } }
  })
  after(() => { Object.assign(g, kept) })
  beforeEach(() => { rows = []; sockets = 0 })

  test('with a house stored a code or a QR is refused before anything is sent, naming the house', async () => {
    rows = [{ id: 'bb', houseName: 'Casa', pairedAtMs: 1 }]
    for (const input of [{ code: '123456789012345' }, { qrFragment: '#pair=x' }]) {
      const r = await pair({ ...input, relayUrl: 'wss://relay.example', onSas: () => assert.fail('no ceremony') })
      assert.ok(!r.ok && r.kind === 'has-house')
      assert.equal(r.house.houseName, 'Casa')
    }
    assert.equal(sockets, 0)
  })

  test('with none, the code is read as before', async () => {
    const r = await pair({ code: '12', relayUrl: 'wss://relay.example', onSas: () => {} })
    assert.deepEqual(r, { ok: false, kind: 'bad-code' })
  })

  test('more than one record: the most recently used; none used yet, the one paired first; never the first by key', async () => {
    assert.equal(houseOf([]), undefined)
    rows = [{ id: '00', houseName: 'Outra', pairedAtMs: 9 }, { id: 'ff', houseName: 'Casa', pairedAtMs: 1 }]
    assert.equal((await loadHouse())?.houseName, 'Casa', 'the other came over it')
    rows = [{ id: '00', houseName: 'Outra', pairedAtMs: 1, usedAtMs: 5 }, { id: 'ff', houseName: 'Casa', pairedAtMs: 2, usedAtMs: 7 }]
    assert.equal((await loadHouse())?.houseName, 'Casa')
    rows = [{ id: '00', houseName: 'Outra', pairedAtMs: 9 }, { id: 'ff', houseName: 'Casa', pairedAtMs: 10, usedAtMs: 11 }]
    assert.equal((await loadHouse())?.houseName, 'Casa', 'one never used is not before one in use')
  })

  test('the page: `said` counts only with no house stored, and the refusal says which house and how to leave it', () => {
    const read = (f: string): string => readFileSync(new URL(`../../remote/web/src/${f}`, import.meta.url), 'utf8')
    assert.match(read('main.ts'), /if \(!record && \(said === 'revoked' \|\| said === 'pending-failed'\)\)/)
    assert.match(read('main.ts'), /case 'has-house': mount\(root, hasHouseScreen\(/)
    assert.match(read('screens.ts'), /Este aparelho já está ligado a \$\{house \|\| 'outra máquina'\}\. Saia dela antes\./)
  })
})
