// The house does not know whether an act happened (`unsure`), under `window.tether` (remote/web/src/afar/api.ts): it never goes
// again by itself; she is told, with the way to check it; repeated by her it is a new act; left, who asked hears the words.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { Reply } from '../../src/daemon/protocol.ts'
import { opByCode, RES_STATUS, toHex } from '../../src/remote/index.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import { afarApi, type AfarApi, type AfarSession, type Unsure } from '../../remote/web/src/afar/api.ts'
import { UNSURE } from '../../remote/web/src/manage-rules.ts'

globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never

let api: AfarApi, sent: { op: string; actId?: string }[], unsure: number, told: Unsure[], choice: (again: boolean) => void
const session = {
  ended: undefined, sessionId: new Uint8Array(16),
  async request(code: number, _body: unknown, o: { actId?: Uint8Array } = {}) {
    const op = opByCode(code)!.name
    if (opByCode(code)!.mutates) {
      sent.push({ op, ...(o.actId ? { actId: toHex(o.actId as never) } : {}) })
      if (unsure > 0) { unsure--; return { status: RES_STATUS.failed, body: { error: 'unsure' } } }
    }
    return { status: RES_STATUS.ok, body: { ok: true } }
  },
} as unknown as AfarSession
const ask = (body: object): Promise<Reply & { message?: string }> => api.tether.request(body as never) as never
const speak = (text: string) => ask({ t: 'ext-request', ext: 'for-agents', name: 'direct.send', args: { slot: 'a1', text } })
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

beforeEach(async () => {
  sent = []; unsure = 0; told = []
  api = afarApi({
    house: 'h', kept: {}, save: async () => {}, manifests, active: [], houseName: 'Casa', prover: {} as never, onLocked: () => {}, reconnect: () => {},
    onUnsure: (u: Unsure) => { told.push(u); return new Promise<boolean>((r) => { choice = r }) },
  } as never)
  api.up(session)
  await settled()
})

describe('an act the house is not sure of', () => {
  test('goes once; she is told what it was and where to look; who asked still waits', async () => {
    unsure = 1
    const links: string[] = []
    api.tether.onTetherLink((url) => { links.push(url) })
    let over = false
    void speak('roda os testes').then(() => { over = true })
    await settled()
    assert.equal(sent.length, 1)
    assert.deepEqual([told.length, told[0]!.said, over], [1, 'roda os testes', false])
    told[0]!.check!()
    assert.deepEqual(links, ['tether://tab/a1'])
    assert.equal(sent.length, 1, 'looking sends nothing')
    choice(false)
    await settled()
  })

  test('repeated by her: a new act, and its answer is the answer', async () => {
    unsure = 1
    const r = speak('oi')
    await settled()
    choice(true)
    assert.equal((await r).t, 'ok')
    assert.equal(sent.length, 2)
    assert.ok(sent[0]!.actId && sent[1]!.actId)
    assert.notEqual(sent[0]!.actId, sent[1]!.actId)
  })

  test('unsure again: asked again; left: who asked hears the words, and nothing more goes', async () => {
    unsure = 2
    const r = speak('oi')
    await settled()
    choice(true)
    await settled()
    assert.equal(told.length, 2)
    choice(false)
    const a = await r
    assert.deepEqual([a.t, a.message], ['error', UNSURE])
    assert.equal(sent.length, 2)
  })

  test('what the screen does by itself asks her nothing', async () => {
    unsure = 1
    assert.equal((await ask({ t: 'seen', slotId: 'a1' })).t, 'error')
    assert.equal(told.length, 0)
  })
})
