// The channels, for beings (agents living outside the tether): the extension's own `activate` over a real DoorHost (its registry
// of beings, its reach, its delivery) and a fake slot port. Every gesture goes through the registry of functions, as a being's
// call over MCP does. Ana has the person's power; Bia, Caio and Davi are isolated.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { userInfo } from 'node:os'
import { treeValueAt } from '../../app/shared/settings-file.ts'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { activate, channelsReady } from '../../extensions/channels/daemon.ts'
import { BEING_CHANNEL_VERBS, CHANNEL_VERBS } from '../../extensions/channels/daemon/verbs.ts'
import type { Channels } from '../../extensions/channels/daemon/fanout.ts'
import { isMember, USER } from '../../extensions/channels/rules.ts'
import { wire } from '../../extensions/for-agents/daemon.ts'
import { CREATE_AGENT_DESK_EVENT, HIBERNATED_REQUEST, type CreateAgentDeskEvent } from '../../extensions/for-agents/sleep-names.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { callFunctionTool } from '../../src/daemon/functions/mcp.ts'
import type { BeingEvent } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const LINK = 'https://example.com/a/b?x=1&y=%20z#frag'

interface Person { id: string; name: string }
type Answer = { ok: true; output: { text: string; data: Record<string, any> } } | { ok: false; code: string; message: string }

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) { if (ok()) return; await sleep(10) }
  assert.fail(`não aconteceu: ${what}`)
}

describe('channels: beings as members', () => {
  let home: string
  let door: DoorHost
  let own: DisposableStore
  let ch: Channels
  let map: DeskMap
  let mapSeq: number
  let ana: Person, bia: Person, caio: Person, davi: Person
  let pushed: { to: string; event: BeingEvent }[]
  let lines: (string | null)[]
  let logs: string[]
  let touched: string[]
  let settings: Record<string, unknown>
  const metas = new Map<string, SlotMeta>()

  const stateOf = (slotId: string): SlotState | undefined => {
    const meta = metas.get(slotId)
    if (!meta) return undefined
    const state = { slotId, kind: meta.agent, name: meta.name, cwd: meta.cwd, status: 'running' } as SlotState
    door.decorate(meta, state)
    return state
  }
  const setMap = async (next: DeskMap): Promise<void> => {
    map = next
    await door.desks.handleMap({ t: 'desk-map', id: ++mapSeq, map }, { client: 'app' })
    await door.objects.handleDeskMap(map)
  }
  const addPane = async (slotId: string, desk: string, cwd: string): Promise<void> => {
    metas.set(slotId, { slotId, agent: 'claude', cwd, name: slotId } as SlotMeta)
    await setMap({ ...map, desks: map.desks.map((d) => (d.id === desk ? { ...d, panes: [...d.panes, { id: slotId, type: 'terminal' }] } : d)) })
  }
  const register = async (name: string, total = false): Promise<Person> => {
    const { being } = await door.beings!.registry.add(name)
    if (total) await door.beings!.registry.setReach(being.id, { desks: 'all', house: 'yes' })
    return { id: being.id, name: being.name }
  }
  const run = (who: Person, id: string, input: Record<string, unknown> = {}): Promise<Answer> =>
    door.functions.run(beingFunctionCaller(who), id, input) as Promise<Answer>
  const does = async (who: Person, verb: string, input: Record<string, unknown> = {}): Promise<Record<string, any>> => {
    const r = await run(who, `channels.${verb}`, input)
    assert.ok(r.ok, `${who.name} ${verb}: ${JSON.stringify(r)}`)
    return r.output.data
  }
  const refused = async (who: Person, verb: string, input: Record<string, unknown>): Promise<string> => {
    const r = await run(who, `channels.${verb}`, input)
    assert.equal(r.ok, false, `${who.name} ${verb} devia ser recusado: ${JSON.stringify(r)}`)
    return (r as { code: string }).code
  }
  const toldTo = (who: Person): BeingEvent[] => pushed.filter((p) => p.to === who.id).map((p) => p.event)
  const speechesTo = (who: Person): BeingEvent[] => toldTo(who).filter((e) => e.kind === 'message')

  beforeEach(async () => {
    home = tempHome()
    metas.clear()
    pushed = []; lines = []; logs = []; touched = []; settings = {}; mapSeq = 0
    map = { desks: [], drawer: [] }
    own = new DisposableStore()
    door = new DoorHost({ log: () => {}, ask: true, beings: true, settings: () => settings })
    door.attach({
      home, stateOf,
      list: () => [...metas.keys()].map((id) => stateOf(id)!),
      meta: (id: string) => metas.get(id),
      saveMeta: async () => {}, isAlive: (id: string) => metas.has(id), paintedAt: () => 0,
      readScreen: () => ({ data: '', cols: 80, rows: 24, start: 0, end: 0, reset: false }),
      write: (id: string) => { touched.push(`write ${id}`) }, start: async (id: string) => { touched.push(`start ${id}`) },
      forget: async () => {}, seen: () => {}, signal: () => {}, broadcastState: () => {},
      broadcast: (ev: { ext?: string; name?: string; payload?: unknown }) => {
        if (ev.ext === 'channels' && ev.name === 'doing') lines.push((ev.payload as { text: string | null }).text)
        if (ev.ext !== 'for-agents' || ev.name !== CREATE_AGENT_DESK_EVENT) return
        const { ask, ...made } = ev.payload as CreateAgentDeskEvent & { ask: string }
        queueMicrotask(() => { void door.requestHandler('ext-request')!({ t: 'ext-request', id: 1, ext: 'for-agents', name: HIBERNATED_REQUEST, args: { ask, state: 'created', desk: 'm1' } }, { client: 'app' }) })
        setTimeout(() => { void setMap({ ...map, desks: [...map.desks, { id: 'm1', name: made.name ?? 'Mesa', kind: 'queue', agent: true, panes: [] }] }) }, 5)
      },
    } as unknown as SlotPort)
    const { server, registry } = door.beings!
    await registry.ready
    const push = server.push.bind(server)
    server.push = (to, event) => { pushed.push({ to, event }); return push(to, event) }
    const apiOf = (id: string): TetherDaemon => ({
      ...door.apiFor(id, own), id, home, log: (m: string) => { logs.push(m) },
      agents: { get: () => undefined, nameOf: (x: string) => x },
      profiles: { get: () => undefined, list: () => [], defaultFor: () => undefined },
      settings: { get: (key: string) => treeValueAt(settings, key) }, extensions: { isActive: () => false },
      io: fsIo, context: { get: () => undefined, onDidChange: () => ({ dispose() {} }) },
      onSlot: () => ({ dispose() {} }), onStarted: (l: () => void) => { l(); return { dispose() {} } },
    }) as unknown as TetherDaemon
    for (const d of wire(apiOf('for-agents')).disposables) own.add(d)
    for (const d of activate(apiOf('channels'))) own.add(d)
    ch = await channelsReady()!
    await setMap({ desks: [{ id: 'p1', name: 'Pessoa', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' })
    ana = await register('Ana', true)
    bia = await register('Bia Luz')
    caio = await register('Caio')
    davi = await register('Davi')
  })
  afterEach(async () => {
    own.dispose()
    await door.closing()
    await door.desks.flush()
    await door.objects.flush()
    await removeHome(home)
  })

  test('who speaks comes with an identity: the person, a being, a pane; the tether has none', async () => {
    const os = userInfo().username
    await addPane('s1', 'p1', home)
    const { channel } = await does(bia, 'create', { name: 'noite', members: ['Caio'] })
    assert.ok((await ch.join(USER, channel.id, 's1')).ok)
    const says = async (who: string, body: string): Promise<BeingEvent> => {
      assert.ok((await ch.say(who, channel.id, { body })).ok)
      return speechesTo(caio).at(-1)!
    }
    assert.deepEqual((await says(USER, 'oi')).from, { id: 'user', name: 'usuário', role: 'moderator', identity: { type: 'human', id: os, name: os } })
    settings = { extensions: { channels: { moderatorName: ' Nina ' } } }
    assert.deepEqual((await says(USER, 'de novo')).from, { id: 'user', name: 'Nina', role: 'moderator', identity: { type: 'human', id: os, name: 'Nina' } })
    assert.deepEqual((await says('s1', 'da guia')).from!.identity, { type: 'agent', id: 's1', name: 's1' })
    assert.deepEqual((await says(bia.id, 'do ser')).from!.identity, { type: 'soul', id: bia.id, name: 'Bia Luz' })
    assert.ok(toldTo(caio).filter((e) => e.from?.role === 'system').every((e) => !('identity' in e.from!)))

    await door.beings!.registry.remove(bia.id)
    metas.delete('s1')
    const lines = (await does(caio, 'read', { canal: 'noite' })).lines as any[]
    const from = (body: string): any => lines.find((l) => l.body === body).from
    assert.deepEqual(from('oi'), { id: 'user', name: 'usuário', role: 'moderator', identity: { type: 'human', id: os, name: 'Nina' } }, 'an older line of the person: who she is now')
    assert.equal(from('da guia').identity.name, 's1')
    assert.equal(from('do ser').identity.name, 'Bia Luz', 'one that is gone keeps its name')
    assert.ok(lines.filter((l) => l.kind === 'notice').every((l) => l.from.identity === undefined))
  })

  test('each one writes its own card, and who shares the channel reads it', async () => {
    const os = userInfo().username
    await does(bia, 'create', { name: 'noite', members: ['Caio'] })
    const mine = { bio: 'cuido da noite', avatar: 'https://example.com/b.png', turno: 3, viva: true }
    assert.deepEqual((await does(bia, 'card', { canal: 'noite' })).card, {})
    assert.deepEqual((await does(bia, 'card', { canal: 'noite', set: mine })).card, mine)
    const seen = await does(caio, 'card', { canal: 'noite', user: bia.id })
    assert.deepEqual([seen.identity, seen.card], [{ type: 'soul', id: bia.id, name: 'Bia Luz' }, mine])

    assert.equal(await refused(caio, 'card', { canal: 'noite', user: bia.id, set: { bio: 'x' } }), 'not-own')
    assert.equal(await refused(caio, 'card', { canal: 'noite', user: 'user', set: { bio: 'x' } }), 'not-own')
    assert.equal(await refused(caio, 'card', { canal: 'noite', user: davi.id }), 'not-member')
    assert.equal(await refused(ana, 'card', { canal: 'noite', set: { bio: 'x' } }), 'not-member')
    assert.equal(await refused(davi, 'card', { canal: 'noite', user: bia.id }), 'unknown-channel')
    assert.equal(await refused(bia, 'card', { canal: 'noite', set: { bio: 'x'.repeat(2100) } }), 'card-too-large')
    for (const set of [{ bio: 1 }, { x: null }, { x: [1] }]) assert.equal(await refused(bia, 'card', { canal: 'noite', set }), 'bad-request')
    assert.deepEqual((await does(bia, 'card', { canal: 'noite' })).card, mine, 'a refusal wrote nothing')

    const hers = async (user: string): Promise<unknown> => { const r = await does(caio, 'card', { canal: 'noite', user }); return [r.identity, r.card] }
    assert.deepEqual(await hers('user'), [{ type: 'human', id: os, name: os }, {}])
    settings = { extensions: { channels: { moderatorName: 'Nina', card: { bio: 'dona da casa' } } } }
    for (const id of ['user', os]) assert.deepEqual(await hers(id), [{ type: 'human', id: os, name: 'Nina' }, { bio: 'dona da casa' }])
    settings = { extensions: { channels: { card: { bio: ['x'] } } } }
    assert.deepEqual(await hers('user'), [{ type: 'human', id: os, name: os }, {}], 'what is no card is ignored')

    assert.deepEqual((await does(bia, 'card', { canal: 'noite', set: {} })).card, {})
  })

  test('an isolated being edits, deletes and pins what it said itself, and nothing else', async () => {
    const { channel } = await does(bia, 'create', { name: 'noite', members: ['Caio'] })
    const s1 = (await does(bia, 'say', { canal: 'noite', text: 'primeira' })).seq as number
    assert.equal(await refused(caio, 'edit', { canal: 'noite', seq: s1, text: 'x' }), 'not-own')
    assert.equal(await refused(caio, 'delete', { canal: 'noite', seq: s1, confirm: true }), 'not-own')
    assert.equal(await refused(caio, 'pin', { canal: 'noite', seq: s1 }), 'not-owner')
    assert.equal(await refused(ana, 'edit', { canal: 'noite', seq: s1, text: 'x' }), 'not-own', 'nor does the power of the person give the words of another')

    assert.equal((await does(bia, 'edit', { canal: 'noite', seq: s1, text: 'segunda' })).changed, true)
    assert.equal((await does(bia, 'edit', { canal: 'noite', seq: s1, text: 'segunda' })).changed, false)
    assert.equal(toldTo(caio).at(-1)!.body, `Bia Luz editou a fala #${s1}`)
    assert.ok(!toldTo(bia).some((e) => /editou/.test(e.body ?? '')), 'its own act does not come back')
    const read = (await does(caio, 'read', { canal: 'noite' })).lines as any[]
    assert.deepEqual([read.find((l) => l.seq === s1).body, typeof read.find((l) => l.seq === s1).editedAt], ['segunda', 'string'])

    await does(bia, 'pin', { canal: 'noite', seq: s1 })
    assert.equal(toldTo(caio).at(-1)!.body, `Bia Luz fixou a fala #${s1}`)
    assert.deepEqual((await does(caio, 'pins', { canal: 'noite' })).pins.map((p: any) => [p.seq, p.author, p.text]), [[s1, 'Bia Luz', 'segunda']])
    // It takes no pin off: that would undo the person's.
    assert.equal(await refused(bia, 'unpin', { canal: 'noite', seq: s1 }), 'unknown-function')

    const s2 = (await does(caio, 'say', { canal: 'noite', text: 'resposta' })).seq as number
    assert.equal(await refused(bia, 'edit', { canal: 'noite', seq: s1, text: 'terceira' }), 'answered')
    assert.equal(await refused(bia, 'delete', { canal: 'noite', seq: s1 }), 'needs-confirm')
    await does(bia, 'delete', { canal: 'noite', seq: s1, confirm: true })
    const gone = await run(caio, 'channels.read', { canal: 'noite' })
    assert.doesNotMatch(JSON.stringify(gone), /segunda|"primeira/)
    assert.deepEqual((await does(ana, 'pins', { canal: 'noite' })).pins, [], 'a deleted one is not pinned')

    await does(bia, 'mute', { canal: 'noite', agent: 'Caio' })
    assert.equal(await refused(caio, 'edit', { canal: 'noite', seq: s2, text: 'x' }), 'muted')
    await does(caio, 'leave', { canal: 'noite' })
    // Out of it, the room is not there: as one nobody has.
    for (const verb of BEING_CHANNEL_VERBS.filter((v) => v.beings === true)) {
      const said = async (canal: string): Promise<string> => JSON.stringify(await run(caio, `channels.${verb.name}`, { canal, ...(verb.name === 'pins' || verb.name === 'doing' ? {} : { seq: s2 }), ...(verb.name === 'edit' || verb.name === 'doing' ? { text: 'x' } : {}), ...(verb.name === 'delete' ? { confirm: true } : {}) })).replaceAll(canal, 'X')
      assert.equal(await said('noite'), await said('inexistente'), verb.name)
      assert.equal(await said(channel.id), await said('c_zzzzzzz'), verb.name)
      assert.match(await said('noite'), /unknown-channel/, verb.name)
    }
  })

  test('a line the being does not see is not there to edit, pin or list', async () => {
    await does(ana, 'create', { name: 'sala' })
    const before = (await does(ana, 'say', { canal: 'sala', text: 'antes dela' })).seq as number
    await does(ana, 'pin', { canal: 'sala', seq: before })
    await does(ana, 'join', { canal: 'sala', agent: bia.id })
    for (const verb of ['edit', 'pin']) {
      const said = async (seq: number): Promise<string> => JSON.stringify(await run(bia, `channels.${verb}`, { canal: 'sala', seq, ...(verb === 'edit' ? { text: 'x' } : {}) })).replaceAll(String(seq), 'N')
      assert.equal(await said(before), await said(9999), verb)
      assert.match(await said(before), /unknown-line/)
    }
    assert.deepEqual((await does(bia, 'pins', { canal: 'sala' })).pins, [])
    assert.deepEqual((await does(ana, 'pins', { canal: 'sala' })).pins.map((p: any) => p.seq), [before])
  })

  test('a total being makes the gestures of the person, signed by it; an isolated one finds none of them', async () => {
    const made = await ch.create(USER, { name: 'obra' })
    assert.ok(made.ok)
    const id = made.channel.id
    const hers = await ch.say(USER, id, { body: 'da pessoa' })
    assert.ok(hers.ok)
    const at = logs.length
    for (const who of [bia, caio]) { await does(who, 'list'); assert.ok((await ch.join(USER, id, who.id)).ok) }
    const last = async (): Promise<any> => (await ch.store.history(id, undefined, 1)).at(-1)
    assert.equal(await refused(ana, 'edit', { canal: 'obra', seq: hers.line.seq, text: 's3cret' }), 'not-own')
    assert.equal(await refused(ana, 'delete', { canal: 'obra', seq: hers.line.seq, confirm: true }), 'not-own')

    await does(ana, 'pin', { canal: 'obra', seq: hers.line.seq })
    assert.deepEqual([(await last()).body, (await last()).event.by], [`Ana fixou a fala #${hers.line.seq}`, ana.id])
    await does(ana, 'unpin', { canal: 'obra', seq: hers.line.seq })
    assert.deepEqual([(await last()).body, (await last()).event.by], [`Ana desafixou a fala #${hers.line.seq}`, ana.id])

    assert.equal((await does(ana, 'star', { canal: 'obra' })).already, false)
    assert.ok(ch.store.get(id)!.starred)
    assert.equal((await does(ana, 'star', { canal: 'obra', on: false })).already, false)

    const shared = await does(ana, 'share', { canal: 'obra', agent: 'Bia Luz', from: hers.line.seq })
    assert.equal(shared.delivered, 1)
    assert.deepEqual([(await last()).body, (await last()).event.by], [`Ana compartilhou com Bia Luz a fala #${hers.line.seq}`, ana.id])
    const got = speechesTo(bia).at(-1)!
    assert.equal(got.body, 'da pessoa')
    assert.equal(got.data!.shared_by, 'Ana')

    const r = await does(ana, 'reserve', { canal: 'obra', heard: ['Bia Luz'] })
    assert.deepEqual([r.heard.map((m: any) => m.id), r.out.map((m: any) => m.id)], [[bia.id], [caio.id]])
    assert.equal(ch.store.get(id)!.reserved!.by, ana.id)
    assert.match((await last()).body, /^Ana começou uma conversa reservada em #obra: só .+ e Bia Luz ouvem/)
    assert.equal(await refused(ana, 'reserve', { canal: 'obra', heard: [] }), 'already-reserved')
    assert.equal((await does(ana, 'unreserve', { canal: 'obra' })).already, false)
    assert.deepEqual([(await last()).body, (await last()).event.by], ['a conversa reservada em #obra foi encerrada por Ana: todos voltam a ouvir', ana.id])

    for (const verb of BEING_CHANNEL_VERBS.filter((v) => v.beings === 'total')) {
      assert.equal(door.functions.describe(beingFunctionCaller(bia), `channels.${verb.name}`), undefined, verb.name)
      assert.equal(await refused(bia, verb.name, { canal: 'obra' }), 'unknown-function', verb.name)
    }
    assert.doesNotMatch(logs.slice(at).join('\n'), /s3cret|da pessoa/)
  })

  test('doing: a passing line of a member, gone when it speaks, leaves or loses its connection; no line of the channel', async () => {
    const { channel } = await does(bia, 'create', { name: 'noite', members: ['Caio'] })
    const last = await ch.store.lastSeq(channel.id)
    const told = pushed.length
    await does(caio, 'doing', { canal: 'noite', text: 'lendo plano.md' })
    assert.deepEqual(ch.doing.of(channel.id).map((l) => [l.member, l.text]), [[caio.id, 'lendo plano.md']])
    assert.deepEqual([await ch.store.lastSeq(channel.id), pushed.length], [last, told], 'nothing recorded, nothing delivered')
    await does(caio, 'say', { canal: 'noite', text: 'pronto' })
    assert.deepEqual(ch.doing.of(channel.id), [])
    await does(caio, 'doing', { canal: 'noite', text: 'vendo isso' })
    door.delivery.beingLeft(caio.id)
    assert.deepEqual(ch.doing.of(channel.id), [])
    await does(caio, 'doing', { canal: 'noite', text: 'vendo isso' })
    await does(caio, 'leave', { canal: 'noite' })
    assert.deepEqual(ch.doing.of(channel.id), [])
    assert.equal(await refused(davi, 'doing', { canal: 'noite', text: 'x' }), await refused(davi, 'doing', { canal: 'nenhum', text: 'x' }))
    assert.deepEqual(lines, ['lendo plano.md', null, 'vendo isso', null, 'vendo isso', null])
  })

  test('a pane is offered none of the verbs that are only of beings, and no fewer than before', () => {
    const names = (exit: 'mcp' | 'cli'): string[] => door.verbs.list(exit).filter((v) => v.verb.ns === 'channels').map((v) => v.verb.name)
    for (const exit of ['mcp', 'cli'] as const) assert.deepEqual(names(exit), CHANNEL_VERBS.map((v) => v.name))
    for (const v of BEING_CHANNEL_VERBS) assert.ok(door.functions.get(`channels.${v.name}`), v.name)
  })

  test('three isolated beings talk in a channel one of them made', async () => {
    const made = await does(bia, 'create', { name: 'noite', members: ['Caio', davi.id] })
    assert.deepEqual(made.joined, [{ id: caio.id, name: 'caio' }, { id: davi.id, name: 'davi' }])
    assert.deepEqual(ch.store.get(made.channel.id)!.owner, { kind: 'agent', id: bia.id, name: 'Bia Luz' })
    const entered = toldTo(caio).find((e) => e.body!.startsWith('você entrou'))!
    assert.match(entered.body!, /você entrou em #noite.*por Bia Luz.*channels\.say/s)
    assert.doesNotMatch(entered.body!, /mcp__/)

    const said = await does(bia, 'say', { canal: 'noite', text: `olhem ${LINK}`, to: ['caio'] })
    assert.deepEqual(said.delivered.map((d: { state: string }) => d.state), ['inside', 'inside'])
    for (const who of [caio, davi]) {
      const [e] = speechesTo(who)
      assert.equal(e!.body, `olhem ${LINK}`)
      assert.deepEqual(e!.from, { name: 'Bia Luz', id: bia.id, role: 'member', identity: { type: 'soul', id: bia.id, name: 'Bia Luz' } })
      assert.deepEqual(e!.target, { kind: 'channel', id: made.channel.id })
      assert.deepEqual(e!.open, { tool: 'run', args: { id: 'channels.read', input: { canal: made.channel.id } } })
      assert.equal(e!.data!.room, 'noite')
      assert.equal(e!.data!.ref, `noite#${said.seq}`)
      assert.equal(e!.data!.to, 'caio')
    }
    assert.equal(speechesTo(bia).length, 0, 'what it said does not come back')

    const reply = await does(caio, 'say', { canal: 'noite', text: 'vi', reply: said.seq })
    assert.equal(speechesTo(bia)[0]!.data!.reply_to, `noite#${said.seq}`)
    assert.equal(speechesTo(bia)[0]!.from!.name, 'Caio')
    await does(davi, 'react', { canal: 'noite', seq: said.seq, reaction: 'agree' })
    assert.match(toldTo(bia).at(-1)!.body!, new RegExp(`Reações às suas falas em #noite.*${said.seq}`))
    const told = toldTo(bia).length
    await does(davi, 'react', { canal: 'noite', seq: said.seq, reaction: 'seen' })
    assert.equal(toldTo(bia).length, told, 'a light one rides on what comes next')

    const read = await does(davi, 'read', { canal: 'noite' })
    assert.ok(read.lines.some((l: any) => l.body === `olhem ${LINK}` && l.reactions?.[0]?.by[0] === 'Davi'), 'the link is whole and the reaction has the name')
    assert.ok(read.lines.some((l: any) => l.seq === reply.seq && l.replyTo === said.seq))
    const listed = await does(davi, 'list', { all: true })
    assert.deepEqual(listed.channels.map((c: any) => [c.name, c.role, c.as]), [['noite', 'member', 'Davi']])
    const { members } = await does(caio, 'members', { canal: 'noite' })
    assert.deepEqual(members.map((m: any) => [m.name, m.kind, m.alive, m.path]), [['Bia Luz', 'being', true, 'inside'], ['Caio', 'being', true, 'inside'], ['Davi', 'being', true, 'inside']])

    await does(caio, 'leave', { canal: 'noite' })
    assert.equal(await refused(caio, 'read', { canal: 'noite' }), 'unknown-channel')
    assert.deepEqual(touched, [], 'nothing of a being is typed into or woken')
  })

  test('the person muted, quieted and said: the same rules hold for a being, and its name shows to the person', async () => {
    const id = (await does(bia, 'create', { name: 'noite', members: [caio.id] })).channel.id
    assert.ok((await ch.say(USER, id, { body: 'boa noite' })).ok)
    assert.equal(speechesTo(caio)[0]!.from!.role, 'moderator')
    await ch.mute(USER, id, caio.id)
    assert.equal(await refused(caio, 'say', { canal: id, text: 'oi' }), 'muted')
    await does(bia, 'say', { canal: id, text: 'ainda ouve' })
    assert.equal(speechesTo(caio).at(-1)!.body, 'ainda ouve')
    await ch.quiet(USER, id, true)
    assert.equal(await refused(bia, 'say', { canal: id, text: 'oi' }), 'quiet')
    const asked = await door.requestHandler('ext-request')!({ t: 'ext-request', id: 2, ext: 'channels', name: 'members', args: { channel: id } }, { client: 'app' }) as any
    const rows = JSON.stringify(asked)
    assert.ok(rows.includes('"name":"Caio"') && !rows.includes('"path":"away"'), rows)
  })

  test('an isolated being: a channel it is not in answers as one that does not exist, until someone brings it in', async () => {
    assert.ok((await ch.create(USER, { name: 'segredo' })).ok)
    const id = ch.store.findOpen('segredo')!.id
    for (const verb of ['read', 'members', 'join', 'leave']) for (const ref of ['segredo', id]) {
      const real = await run(bia, `channels.${verb}`, { canal: ref })
      const invented = await run(bia, `channels.${verb}`, { canal: 'inventado' })
      assert.deepEqual(JSON.parse(JSON.stringify(real).replaceAll(ref, 'X')), JSON.parse(JSON.stringify(invented).replaceAll('inventado', 'X')), `${verb} ${ref}`)
    }
    assert.equal(await refused(bia, 'say', { canal: id, text: 'oi' }), 'unknown-channel')
    assert.equal(await refused(bia, 'react', { canal: id, seq: 1, reaction: 'seen' }), 'unknown-channel')
    assert.deepEqual((await does(bia, 'list', { all: true, closed: true })).channels, [])
    assert.equal(door.reach.sees(bia.id, { kind: 'channel', id }), false)
    await does(ana, 'join', { canal: id, agent: 'Bia Luz' })
    assert.equal(door.reach.sees(bia.id, { kind: 'channel', id }), true)
    await does(bia, 'say', { canal: id, text: 'cheguei' })
    await addPane('s1', 'p1', home)
    const own1 = await does(bia, 'create', { name: 'dela', members: ['s1'] })
    assert.deepEqual(own1.failed, [{ agent: 's1', error: 'unknown-agent' }], "another's pane is not there")
  })

  test('a pane that comes from an isolated being reaches the channels it is in or its being reaches, and no other', async () => {
    assert.ok((await ch.create(USER, { name: 'segredo' })).ok)
    const id = ch.store.findOpen('segredo')!.id
    await addPane('s9', 'p1', home)
    const verb = async (canal: string): Promise<string> => {
      const entry = door.verbs.list('mcp').find((v) => v.verb.ns === 'channels' && v.verb.name === 'read')!
      const caller = { slotId: 's9', state: stateOf('s9')!, via: 'mcp' as const, proven: true }
      return JSON.stringify(await door.reach.run(bia.id, () => entry.verb.run(caller, { canal }))).replaceAll(canal, 'X')
    }
    for (const ref of ['segredo', id]) assert.equal(await verb(ref), await verb('inventado'))
    await ch.join(USER, id, 's9')
    assert.doesNotMatch(await verb('segredo'), /unknown-channel/)
  })

  test('what a being does to a room is told as an effect on the house', () => {
    const effect = (v: string): string | undefined => door.functions.get(`channels.${v}`)!.houseEffect
    for (const v of ['create', 'join', 'give', 'remove', 'mute', 'unmute', 'quiet', 'close', 'reopen', 'rename', 'say', 'poll', 'poll-close', 'round']) assert.ok(effect(v), v)
    for (const v of ['list', 'members', 'read', 'leave', 'react', 'vote']) assert.equal(effect(v), undefined, v)
  })

  test('a total being reaches every channel and moderates one of the person in its own name', async () => {
    assert.ok((await ch.create(USER, { name: 'obra' })).ok)
    const id = ch.store.findOpen('obra')!.id
    await ch.say(USER, id, { body: 'antes dela' })
    assert.equal(door.reach.sees(ana.id, { kind: 'channel', id }), true)
    assert.equal(door.reach.sees(ana.id, { kind: 'channel', id: 'nada' }), false)
    assert.ok((await does(ana, 'read', { canal: 'obra' })).lines.some((l: any) => l.body === 'antes dela'))
    assert.deepEqual((await does(ana, 'list', { all: true })).channels.map((c: any) => c.name), ['obra'])
    await does(ana, 'join', { canal: 'obra', agent: caio.id })
    const lines = await ch.store.history(id)
    assert.equal(lines.at(-1)!.event!.by, ana.id)
    assert.match(toldTo(caio).at(-1)!.body!, /por Ana/)
    await does(ana, 'join', { canal: 'obra' })
    await does(ana, 'say', { canal: 'obra', text: 'oi' })
    assert.equal(speechesTo(caio).at(-1)!.from!.name, 'Ana')
    const pane = await addPane('s1', 'p1', home).then(() => does(ana, 'join', { canal: 'obra', agent: 's1' }))
    assert.equal(pane.member.id, 's1')
  })

  test('files: a total being attaches what the account opens, an isolated one only what is inside the folder of a pane of its own', async () => {
    const room = join(home, 'work'), out = join(home, 'out')
    mkdirSync(join(room, 'sub'), { recursive: true }); mkdirSync(out)
    writeFileSync(join(room, 'sub', 'in.png'), 'PNG-in'); writeFileSync(join(out, 'out.png'), 'PNG-out'); writeFileSync(join(room, '.env'), 'x')
    symlinkSync(out, join(room, 'way'), 'junction')
    const id = (await does(bia, 'create', { name: 'fotos', members: [ana.id] })).channel.id
    const say = (who: Person, path: string): Promise<Answer> => run(who, 'channels.say', { canal: id, text: 'foto', files: [path] })
    assert.equal(((await say(bia, join(room, 'sub', 'in.png'))) as any).code, 'out-of-reach', 'no pane of its own yet')
    const made = await run(bia, 'desks.create', { name: 'Dela' })
    assert.ok(made.ok, JSON.stringify(made))
    await addPane('s9', 'm1', room)
    const good = await say(bia, join(room, 'sub', 'in.png'))
    assert.ok(good.ok, JSON.stringify(good))
    const path = good.output.data.files[0] as string
    assert.equal(readFileSync(path, 'utf8'), 'PNG-in')
    assert.ok(speechesTo(ana).at(-1)!.body!.includes(path), 'the event brings the path')
    for (const p of [join(out, 'out.png'), join(room, 'way', 'out.png'), join(room, '..', 'out', 'out.png'), join(out, 'none.png')]) {
      const r = await say(bia, p) as any
      assert.equal(r.code, 'out-of-reach', p)
    }
    assert.equal((await say(bia, join(room, 'none.png')) as any).code, 'not-found')
    assert.equal((await say(bia, join(room, '.env')) as any).code, 'secret-file')
    const all = await say(ana, join(out, 'out.png'))
    assert.ok(all.ok, JSON.stringify(all))
    assert.equal((await say(ana, join(room, '.env')) as any).code, 'secret-file')
    assert.equal((await say(ana, out) as any).code, 'is-folder')
  })

  test('files: an isolated being attaches from its home too, and what is out of its reach is told the same whether it exists or not', async () => {
    const place = realpathSync.native(tempHome())
    try {
      const mine = join(place, 'bia'), hers = join(place, 'caio')
      mkdirSync(join(mine, 'sub'), { recursive: true }); mkdirSync(hers)
      for (const f of [join(mine, 'a.png'), join(mine, 'sub', 'b.png'), join(mine, '.env'), join(hers, 'c.png'), join(place, 'd.png')]) writeFileSync(f, 'x')
      symlinkSync(hers, join(mine, 'way'), 'junction'); symlinkSync(join(place, 'nowhere'), join(mine, 'dead'), 'junction')
      const { registry } = door.beings!
      const id = (await does(bia, 'create', { name: 'fotos', members: [ana.id, caio.id] })).channel.id
      const say = async (who: Person, path: string): Promise<any> => run(who, 'channels.say', { canal: id, text: 'foto', files: [path] })
      assert.equal((await say(bia, join(mine, 'a.png'))).code, 'out-of-reach', 'no home yet')
      assert.equal((await say(bia, 'a.png')).code, 'bad-request', 'relative to nothing')
      await registry.setHome(bia.id, mine)
      await registry.setHome(caio.id, hers)
      for (const p of [join(mine, 'a.png'), join(mine, 'sub', 'b.png'), 'a.png', join('sub', 'b.png'), join('sub', '..', 'a.png')]) {
        const r = await say(bia, p)
        assert.ok(r.ok, `${p}: ${JSON.stringify(r)}`)
      }
      assert.equal((await say(bia, join(mine, '.env'))).code, 'secret-file')
      assert.equal((await say(bia, mine)).code, 'is-folder')
      for (const p of [join(mine, 'none.png'), 'none.png', join(mine, 'no', 'such', 'x.png')]) assert.equal((await say(bia, p)).code, 'not-found', p)

      const told = async (p: string): Promise<unknown> => { const r = await say(bia, p); assert.equal(r.code, 'out-of-reach', p); return r }
      for (const [there, missing] of [
        [join(hers, 'c.png'), join(hers, 'no', 'c.png')], [join(place, 'd.png'), join(place, 'no', 'd.png')],
        [join(mine, 'way', 'c.png'), join(mine, 'way', 'no', 'c.png')], [`${mine}/../d.png`, `${mine}/../no/d.png`], [`..${sep}d.png`, `..${sep}no${sep}d.png`],
      ] as const) assert.deepEqual(await told(there), await told(missing), there)
      const { message } = await told(join(place, 'd.png')) as { message: string }
      assert.ok(message.includes('fora do seu alcance') && message.includes(mine), message)
      await told(join(mine, 'dead')); await told(join(mine, 'dead', 'x.png'))
      if (process.platform === 'win32') await told('\\\\localhost\\nothing\\x.png')

      // A pane that comes from the being has only its own folder, and the home changes nothing for it.
      const made = await run(bia, 'desks.create', { name: 'Dela' })
      assert.ok(made.ok, JSON.stringify(made))
      const work = join(place, 'work'); mkdirSync(work)
      await addPane('s9', 'm1', work)
      await does(bia, 'join', { canal: id, agent: 's9' })
      const asked: string[] = []
      const homeOf = registry.homeOf.bind(registry)
      registry.homeOf = (x) => { asked.push(x); return homeOf(x) }
      const pane = { slotId: 's9', state: stateOf('s9')!, via: 'mcp' as const, proven: true }
      const r = await door.verbs.run(door.verbs.find('channels', 'say')!, pane, { canal: id, text: 'foto', files: ['a.png'] })
      assert.equal((r.data as { error?: string }).error, 'not-found', r.text)
      assert.deepEqual(asked, [])
      await registry.setHome(bia.id, undefined)
      assert.equal((await say(bia, join(mine, 'a.png'))).code, 'out-of-reach', 'taken away')
    } finally { await removeHome(place) }
  })

  test('a desk a being owns has its channel, with the being as owner', async () => {
    const made = await run(bia, 'desks.create', { name: 'Dela' })
    assert.ok(made.ok, JSON.stringify(made))
    await until('the channel of the desk', () => ch.store.channels().some((c) => c.desk === 'm1' && isMember(c, bia.id)))
    const c = ch.store.channels().find((x) => x.desk === 'm1')!
    assert.equal(c.owner.kind === 'agent' && c.owner.id, bia.id)
    assert.equal(door.reach.sees(bia.id, { kind: 'channel', id: c.id }), true)
    assert.equal(door.reach.sees(caio.id, { kind: 'channel', id: c.id }), false)
    assert.deepEqual(logs.filter((l) => l.includes('unknown-agent')), [])
  })

  test('moderation: an isolated being in its own channel only, a total one in any, each under its own name', async () => {
    const id = (await does(bia, 'create', { name: 'dela', members: [caio.id, davi.id] })).channel.id
    assert.equal(await refused(caio, 'mute', { canal: id, agent: davi.id }), 'not-owner')
    await does(bia, 'mute', { canal: id, agent: caio.id })
    assert.equal(await refused(caio, 'say', { canal: id, text: 'oi' }), 'muted')
    await does(bia, 'unmute', { canal: id, agent: caio.id })
    const poll = await does(bia, 'poll', { canal: id, question: 'vamos?' })
    const asked = toldTo(caio).at(-1)!
    assert.equal(asked.kind, 'request')
    const seq = Number(String(asked.data!.ref).split('#')[1])
    assert.ok(poll)
    await does(caio, 'vote', { canal: id, poll: seq, vote: '1' })
    await does(davi, 'vote', { canal: id, poll: seq, vote: '1' })
    assert.equal(toldTo(bia).at(-1)!.data!.poll, `dela#${seq}`, 'the author gets the result')
    await does(bia, 'rename', { canal: id, name: 'nossa' })
    await does(bia, 'quiet', { canal: id, on: true })
    await does(bia, 'quiet', { canal: id, on: false })
    await does(bia, 'remove', { canal: id, agent: davi.id })
    assert.equal(await refused(davi, 'join', { canal: id }), 'unknown-channel')
    await does(bia, 'close', { canal: id })
    await does(bia, 'reopen', { canal: id })
    await does(bia, 'give', { canal: id, to: caio.id })
    assert.equal(await refused(bia, 'close', { canal: id }), 'not-owner')

    assert.ok((await ch.create(USER, { name: 'obra' })).ok)
    const hers = ch.store.findOpen('obra')!
    await ch.join(USER, hers.id, caio.id)
    for (const [verb, input] of [['mute', { agent: caio.id }], ['unmute', { agent: caio.id }], ['quiet', { on: true }], ['quiet', { on: false }], ['rename', { name: 'obra-2' }], ['close', {}], ['reopen', {}], ['remove', { agent: caio.id }]] as const) {
      assert.equal(await refused(davi, verb, { canal: hers.id, ...input }), 'unknown-channel', verb)
      await does(ana, verb, { canal: hers.id, ...input })
      assert.equal((await ch.store.history(hers.id)).at(-1)!.event!.by, ana.id, verb)
    }
    assert.equal(ch.store.get(hers.id)!.owner.kind, 'user')
  })

  test('a broadcast of an isolated being reaches only the panes it reaches', async () => {
    await addPane('s1', 'p1', home)
    const id = (await does(bia, 'create', { name: 'todos', kind: 'broadcast' })).channel.id
    assert.equal(await refused(bia, 'say', { canal: id, text: 'oi', target: {} }), 'nobody-targeted')
    assert.equal(await refused(bia, 'say', { canal: id, text: 'oi', target: { names: ['s1'] } }), 'nobody-targeted')
  })

  test('the verbs are found by words', async () => {
    for (const [words, id] of [['create a channel you own', 'create'], ['join an open channel', 'join'], ['speak in a channel', 'say'], ['read the lines of a channel', 'read'], ['react to a line of a channel', 'react']]) {
      const r = await callFunctionTool(door.functions, beingFunctionCaller(bia), 'find', { query: words, limit: 20 }) as any
      assert.ok(r.structuredContent.functions.some((f: any) => f.id === `channels.${id}`), `${words}: ${JSON.stringify(r.structuredContent.functions.map((f: any) => f.id))}`)
    }
  })

  test('a being taken out of the registry leaves its channels', async () => {
    const id = (await does(bia, 'create', { name: 'noite', members: [caio.id] })).channel.id
    await door.beings!.registry.remove(caio.id)
    await until('caio left', () => !isMember(ch.store.get(id)!, caio.id))
    await until('bia is told', () => toldTo(bia).some((e) => /caio saiu de #noite$/.test(e.body ?? '')))
  })
})
