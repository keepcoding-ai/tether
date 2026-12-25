// The sync's secret commands with an input (an agent's) and without one. A marker stands for every secret and is looked for in
// all that comes out: the answer, the errors, the console, the boxes.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { commandFunction } from '../../app/renderer/window-functions.ts'
import { invalidInputText, validateInput } from '../../src/daemon/functions/validate.ts'
import { withInput } from '../../extensions/command-input.ts'
import { syncActs } from '../../extensions/sync/agent-acts.ts'
import { CMD, manifest } from '../../extensions/sync/manifest.ts'
import type { PassphraseRequest, SyncView } from '../../extensions/sync/rules.ts'
import { assertDeclared, windowOf } from './window-commands.ts'

const MARK = 'MARKER-not-a-secret'
const URL = `https://${MARK}@example.test/x.git`

function setup(o: { connected?: boolean; ok?: boolean; throws?: boolean } = {}) {
  const w = windowOf(manifest)
  const sent: unknown[] = []
  const boxes: string[] = []
  const view: SyncView = { connected: o.connected ?? false, running: false, last: null }
  const answer = async (what: unknown): Promise<never> => {
    sent.push(what)
    if (o.throws) throw new Error(`main broke with ${MARK}`)
    return (o.ok === false ? { ok: false, message: `no: ${MARK}` } : { ok: true, view, message: MARK }) as never
  }
  const acts = syncActs({ view: () => view, connect: answer, passphrase: (r: PassphraseRequest) => answer(r), askForgot: async () => { boxes.push('forgot') } })
  w.commands.registerCommand(CMD.connect, withInput(acts.connect, () => { boxes.push('connect') }))
  w.commands.registerCommand(CMD.passphrase, withInput(acts.passphrase, () => { boxes.push('passphrase') }))
  return { ...w, sent, boxes }
}

/** Runs `body` with the console caught; returns everything it printed. */
async function printed(body: () => Promise<unknown>): Promise<string> {
  const out: unknown[] = []
  const caught = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => mock.method(console, m, (...a: unknown[]) => { out.push(...a.map(x => (x instanceof Error ? `${x.message}\n${x.stack}` : JSON.stringify(x)))) }))
  try { await body() } finally { for (const c of caught) c.mock.restore() }
  return out.join('\n')
}

test('sync.connect and sync.passphrase: declared, secret and of the house; without an input, the person\'s box', () => {
  const s = setup()
  for (const id of [CMD.connect, CMD.passphrase]) { assertDeclared(s.info(id), undefined, 'house'); assert.equal(s.info(id).secret, true); s.person(id) }
  assert.deepEqual([s.boxes, s.sent], [['connect', 'passphrase'], []])
})

test('sync.connect: links with no box and answers nothing of the address; connected already, it is refused', async () => {
  const s = setup()
  assert.deepEqual(await s.agent(CMD.connect, { url: URL }), { call: 'c', ok: true, output: { outcome: 'ran' } })
  assert.deepEqual([s.sent, s.boxes], [[URL], []])
  const linked = setup({ connected: true })
  assert.equal((await linked.agent(CMD.connect, { url: URL })).ok, false)
  assert.equal((await s.agent(CMD.connect, { url: MARK })).ok, false)
  assert.deepEqual([linked.sent, s.sent.length], [[], 1])
})

test('sync.passphrase: each `op` sends what it needs; a forgotten one is asked of the person without `confirmed`', async () => {
  const s = setup({ connected: true })
  for (const input of [{ op: 'set', next: MARK }, { op: 'unlock', passphrase: MARK }, { op: 'change', passphrase: MARK, next: MARK }]) {
    assert.deepEqual(await s.agent(CMD.passphrase, input), { call: 'c', ok: true, output: { outcome: 'ran' } })
    assert.deepEqual(s.sent.at(-1), input)
  }
  await s.agent(CMD.passphrase, { op: 'forgot', next: MARK })
  assert.deepEqual([s.sent.length, s.boxes], [3, ['forgot']])
  await s.agent(CMD.passphrase, { op: 'forgot', next: MARK, confirmed: true })
  assert.deepEqual([s.sent.at(-1), s.boxes.length], [{ op: 'forgot', next: MARK }, 1])
  for (const input of [{ op: 'unlock' }, { op: 'set', next: 'short' }]) assert.equal((await s.agent(CMD.passphrase, input)).ok, false)
  assert.equal((await setup().agent(CMD.passphrase, { op: 'set', next: MARK })).ok, false)
  assert.equal(s.sent.length, 4)
})

test('the marker shows up in no answer, no error, no box and no line of the console', async () => {
  const seen: unknown[] = []
  const console_ = await printed(async () => {
    for (const o of [{}, { ok: false }, { throws: true }]) for (const connected of [false, true]) {
      const s = setup({ ...o, connected })
      seen.push(await s.agent(CMD.connect, { url: URL }), await s.agent(CMD.connect, { url: MARK }), await s.agent(CMD.connect, { url: URL }, 0))
      for (const op of ['set', 'unlock', 'change', 'forgot']) seen.push(await s.agent(CMD.passphrase, { op, passphrase: MARK, next: MARK, confirmed: true }))
      seen.push(s.boxes)
      for (const id of [CMD.connect, CMD.passphrase]) {
        const info = commandFunction(s.registry.get(id)!)
        for (const bad of [{ url: [MARK] }, { op: MARK }, { [MARK]: MARK }]) seen.push(invalidInputText(info.id, validateInput(info.input, bad, { secret: true })))
      }
    }
  })
  assert.ok(seen.length > 60)
  assert.equal(JSON.stringify(seen).includes(MARK), false)
  assert.equal(console_.includes(MARK), false)
})
