// The person's name in the channels (setting `extensions.channels.moderatorName`): what agents get as the `from` of her
// speech, read live, by one rule on both hosts; her role never changes. No daemon: the API is a stub.
import assert from 'node:assert/strict'
import { createECDH, randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { settingsFunctions } from '../../app/main/functions/settings.ts'
import type { DeliveryMessage } from '../../src/daemon/ext-api.ts'
import { OP_CODES } from '../../src/remote/index.ts'
import type { PipeReads } from '../../src/remoted/reads.ts'
import { MODERATOR_NAME_KEY, wireChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { whoByRef, type VerbDeps } from '../../extensions/channels/daemon/verbs/common.ts'
import { manifest } from '../../extensions/channels/manifest.ts'
import { MarkBoard } from '../../extensions/channels/mark-board.ts'
import { isForPerson } from '../../extensions/channels/renderer/notify-rules.ts'
import { rowsOf } from '../../extensions/channels/renderer/view-model.ts'
import { personName, USER, type Line } from '../../extensions/channels/rules.ts'
import { removeHome, tempHome } from './daemon.basics.ts'
import { actId, ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench } from './remoted.house-bench.ts'
import { until } from './remoted.helpers.ts'
import { idleIo } from './channels.idle-io.ts'

describe('channels: the person\'s name', () => {
  let home: string
  let ch: Channels
  let deps: VerbDeps
  let id: string
  /** The value of the setting, changed by each test with the record open. */
  let setting: unknown
  const delivered: DeliveryMessage[] = []
  const SLOT = { slotId: 'A', kind: 'claude', status: 'running', name: 'alfa', cwd: '/x' }
  const idle = idleIo()

  before(async () => {
    home = tempHome()
    const none = { dispose: () => {} }
    const api = {
      slots: { get: (s: string) => (s === 'A' ? SLOT : undefined), list: () => [SLOT], onState: () => none, userTypedAt: () => undefined },
      delivery: {
        onDidDeliver: () => none,
        deliver: async (s: string, msg: DeliveryMessage) => { delivered.push(msg); return { id: `r${delivered.length}`, slotId: s, state: 'inside' } },
        pending: () => [], cancel: () => false, routeOf: () => 'inside', hasTools: () => true,
      },
      attention: { seen: () => {} },
      events: { emit: () => {} },
      settings: { get: (key: string) => (key === MODERATOR_NAME_KEY ? setting : undefined) }, log: () => {},
      verbs: { register: () => none, instructions: () => none },
      io: idle.io, home,
      onStarted: (l: () => void) => { setImmediate(l); return none },
      onSlot: () => none,
    } as unknown as ChannelsApi & VerbDeps['api'] & Parameters<typeof wireChannels>[0]
    ch = await wireChannels(api, (a) => openStore(a.io, a.home)).ready
    deps = { api, channels: ch }
    const made = await ch.create(USER, { name: 'obra' })
    assert.ok(made.ok)
    id = made.channel.id
    assert.ok((await ch.join(USER, id, 'A')).ok)
    await idle.idle()
  })
  after(async () => { ch?.dispose(); await removeHome(home) })

  /** The person speaks to the agent: what reached it. */
  const speak = async (body: string): Promise<DeliveryMessage['from']> => {
    delivered.length = 0
    assert.ok((await ch.say(USER, id, { body, to: ['alfa'] })).ok)
    await idle.idle()
    const got = delivered.find((m) => m.body.includes(body))
    assert.ok(got, `"${body}" reached the agent`)
    return got.from
  }

  test('a written name is the `from` of her speech, with the role she had without one', async () => {
    setting = undefined
    const unnamed = await speak('sem nome')
    setting = 'Guga'
    const named = await speak('com nome')
    assert.equal(named.name, 'Guga')
    assert.equal(named.role, 'moderator')
    assert.equal(named.role, unnamed.role)
    assert.equal(named.id, unnamed.id)
  })

  test('no name, empty, blank or not a text: `usuário`, in the daemon and in the window', async () => {
    const line: Line = { seq: 1, at: '2026-12-26T10:00:00.000Z', kind: 'message', from: { id: 'A', name: 'alfa', role: 'member' }, body: 'oi', to: ['usuário'] }
    for (const [i, value] of [undefined, '', '   ', ' \n\t ', 7, null, { name: 'x' }].entries()) {
      setting = value
      assert.equal((await speak(`vazio ${i}`)).name, 'usuário')
      // The window: the same rule, so a line to `usuário` still reads as hers.
      assert.equal(personName(value), 'usuário')
      const row = rowsOf([line], { moderatorName: value as string }).find((r) => r.kind === 'say')
      assert.deepEqual(row?.kind === 'say' && row.to, [{ name: 'você', you: true }])
    }
  })

  test('line breaks and control characters do not pass; a long name is cut', async () => {
    setting = '  Ana\r\n\tMaria\u0000\u001b[2J  da\u2028Silva\u007f '
    assert.equal((await speak('com controle')).name, 'Ana Maria [2J da Silva')
    setting = 'a'.repeat(200)
    assert.equal((await speak('longo')).name, 'a'.repeat(40))
    assert.equal(personName(`${'a'.repeat(39)} bcd`), 'a'.repeat(39))
    assert.equal(personName(`${'a'.repeat(39)}🙂b`), `${'a'.repeat(39)}🙂`)
  })

  test('a changed name holds for the next speech, with no restart', async () => {
    setting = 'Primeiro'
    assert.equal((await speak('um')).name, 'Primeiro')
    setting = 'Segundo'
    assert.equal((await speak('dois')).name, 'Segundo')
  })

  test('an agent still addresses her as `usuário`, and by the new name too', () => {
    setting = '  Guga \n'
    const open = ch.store.get(id)!
    for (const ref of ['usuário', 'usuario', 'Guga']) assert.equal(whoByRef(deps, open, ref), USER, ref)
  })

  test('the setting is declared, with title, description and default', () => {
    const s = manifest.contributes?.settings?.moderatorName
    assert.ok(s)
    assert.equal(MODERATOR_NAME_KEY, `extensions.${manifest.id}.moderatorName`)
    assert.equal(s.type, 'string')
    assert.equal(s.default, 'usuário')
    assert.equal(s.title, 'Seu nome nos canais')
    assert.equal(s.description, 'Com que nome a sua fala chega aos agentes nos canais, para eles saberem quem falou. O papel não muda: a sua fala continua valendo como a da pessoa dona deste tether. Vazio: "usuário".')
  })
})

describe('channels: a line said to `usuário` is still hers under another name', () => {
  const to = (name: string, seq = 1): Line => ({ seq, at: '2026-12-26T10:00:00.000Z', kind: 'message', from: { id: 'A', name: 'alfa', role: 'member' }, body: 'oi', to: [name] })
  const rowTo = (line: Line) => { const row = rowsOf([line], { moderatorName: 'Guga' }).find((r) => r.kind === 'say'); return row?.kind === 'say' ? row.to : undefined }

  test('on the screen it reads `você`, it is a mark for her and it pops up; a line to another member does none', () => {
    for (const name of ['usuário', 'Usuário', 'Guga']) {
      assert.deepEqual(rowTo(to(name)), [{ name: 'você', you: true }], name)
      const board = new MarkBoard()
      board.load('c', [to(name)], 0, 'Guga')
      assert.equal(board.of('c').toMe, 1, name)
      assert.equal(isForPerson(to(name), 'Guga'), true, name)
    }
    assert.deepEqual(rowTo(to('beta')), [{ name: 'beta', you: false }])
    const board = new MarkBoard()
    board.load('c', [to('beta')], 0, 'Guga')
    assert.equal(board.of('c').toMe, 0)
    assert.equal(isForPerson(to('beta'), 'Guga'), false)
    const poll: Line = { ...to('beta'), kind: 'poll', to: [], poll: { type: 'ok', question: 'q', options: ['ok', 'não ok'], to: [{ id: USER, name: 'usuário' }], closesAt: 'x' } }
    assert.equal(isForPerson(poll, 'Guga'), true)
  })

  test('the tether\'s old lines name her `Você` too; an agent\'s activity keeps its own words', () => {
    const notice = (type: 'create' | 'activity', body: string): Line => ({ seq: 1, at: '2026-12-26T10:00:00.000Z', kind: 'notice', from: { id: 'tether', name: 'tether', role: 'system' }, body, event: { type } } as Line)
    const text = (line: Line): string => { const row = rowsOf([line], { moderatorName: 'Guga' }).find((r) => r.kind === 'notice'); return row?.kind === 'notice' ? row.text : '' }
    assert.equal(text(notice('create', 'usuário abriu #obra')), 'Você abriu #obra')
    assert.equal(text(notice('create', 'Guga abriu #obra')), 'Você abriu #obra')
    assert.equal(text(notice('activity', 'editou o cadastro de usuário')), 'editou o cadastro de usuário')
  })

  test('the portal tells her phone of it, and not of a line to another', async () => {
    const reads: PipeReads = { read: async () => ({ channels: [], moderator: { name: 'Guga' } }) }
    const sent: string[] = []
    const bench = await startHouseBench({ origin: ORIGIN, reads, push: { send: async () => { sent.push('x'); return 201 } } })
    try {
      await registerAndUnlock(bench.fresh, bench.device.kD.pub)
      const keys = createECDH('prime256v1')
      keys.generateKeys()
      const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/pessoa', p256dh: keys.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') }
      await bench.fresh.request(OP_CODES['attention.push-on'], sub, { actId: actId() })
      await bench.fresh.request(OP_CODES['session.visible'], { visible: false })
      const hear = (channelId: string, name: string): void => { bench.house.extEvent('channels', 'line', { channelId, room: channelId, line: to(name) }) }
      hear('c_outro', 'beta')
      await new Promise((r) => setTimeout(r, 200))
      await bench.push!.idle()
      assert.equal(sent.length, 0, 'a line to another')
      hear('c_velha', 'usuário')
      await until(() => sent.length > 0 || undefined, 5_000, 'a notice')
    } finally {
      await bench.stop()
    }
  })
})

test('an agent that changes the name is turned to its own function, which carries the warning of the whole house', async () => {
  const key = `extensions.${manifest.id}.moderatorName`
  const schema = manifest.contributes!.settings!.moderatorName!
  const written: unknown[] = []
  const functions = settingsFunctions({
    list: () => ({ errors: [], entries: [{ key, node: manifest.id, nodeTitle: manifest.displayName, schema, value: 'usuário', configured: false }] }),
    write: (_key, value) => { written.push(value); return { ok: true } },
    saved: async () => true,
  })
  const run = async (id: string, input: Record<string, unknown>): Promise<unknown> => functions.find((f) => f.id === id)!.run(input)
  await assert.rejects(run('settings.set', { key, value: 'outro' }), { code: 'own-function' })
  assert.deepEqual(written, [])
  assert.match(functions.find((f) => f.id === `setting.${key}`)!.houseEffect!, /person's own name/)
  await run(`setting.${key}`, { value: 'outro' })
  assert.deepEqual(written, ['outro'])
})
