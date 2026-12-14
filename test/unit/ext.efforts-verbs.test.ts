// The verbs and requests of `efforts` (extensions/efforts/daemon/verbs.ts, requests.ts over ops.ts) in a real tetherd on a test
// home and test pipe, with the real channels (store, fan-out, linked gestures) and the real efforts store. Two fake agents
// (test/fixtures/channels/agent.cjs, no LLM); the person is the requests' `app` client. The MCP exit is the door's verb registry;
// the CLI exit is the pipe's `verb` request. The user's home, pipe and tetherd are never touched.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import '../../src/agents/load.ts'
import { agentRegistry, type AgentContribution } from '../../src/agents/registry.ts'
import type { AgentAdapter, LaunchPlan } from '../../src/agents/types.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorApi, ExtRequestContext, VerbResult } from '../../src/daemon/door/types.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { createChannels, type Channels, type ChannelsApi } from '../../extensions/channels/daemon/fanout.ts'
import { openStore } from '../../extensions/channels/daemon/store.ts'
import { agentOwnerOf, isMember } from '../../extensions/channels/rules.ts'
import { emitChanges, type EffortEvent } from '../../extensions/efforts/daemon.ts'
import { createEffort, type EffortsCtx } from '../../extensions/efforts/daemon/ops.ts'
import { EFFORT_REQUESTS, registerEffortRequests } from '../../extensions/efforts/daemon/requests.ts'
import { openEffortsStore } from '../../extensions/efforts/daemon/store.ts'
import { EFFORT_VERBS, INSTRUCTIONS, registerEffortVerbs } from '../../extensions/efforts/daemon/verbs.ts'
import { EXT_ID } from '../../extensions/efforts/manifest.ts'
import { effortLine } from '../../extensions/efforts/daemon/verbs/common.ts'
import type { Summary } from '../../extensions/efforts/rules.ts'
import { Recorder, removeHome, tempHome, uniquePipe, waitUntil } from './daemon.helpers.ts'

const AGENT = fileURLToPath(new URL('../fixtures/channels/agent.cjs', import.meta.url))
const data = (r: VerbResult): Record<string, any> => r.data as Record<string, any>
const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error

describe('efforts verbs and requests (M1 T2)', () => {
  let home: string
  let daemon: Daemon
  let rec: Recorder
  let door: DoorHost
  let doorApi: DoorApi
  let ch: Channels
  let ctx: EffortsCtx
  const own = new DisposableStore()
  const logs: string[] = []
  const events: { name: string; payload: unknown }[] = []
  type Handler = (args: unknown, ctx: ExtRequestContext) => Promise<unknown>
  const handlers = new Map<string, Handler>()

  const fake: AgentAdapter = {
    name: 'claude',
    plan: (input): LaunchPlan => {
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
      delete env.NODE_TEST_CONTEXT
      env.ECHO_LOG = join(home, `echo-${input.slot.slotId}.log`)
      env.CHAN_LOG = join(home, `chan-${input.slot.slotId}.log`)
      env.OPEN_STREAM = '0'
      return { command: process.execPath, args: [AGENT], cwd: input.slot.cwd, env }
    },
    sessionExists: async () => 'unknown',
    title: async (b) => b.title,
  }
  const contribution = agentRegistry.get('claude')! as { channels?: AgentContribution['channels'] }
  const savedChannels = contribution.channels
  before(() => { contribution.channels = () => [] })
  after(() => { contribution.channels = savedChannels })

  before(async () => {
    home = tempHome()
    door = new DoorHost({ log: (m) => logs.push(m) })
    daemon = await startDaemon({
      home, pipe: uniquePipe(home), memoryIntervalMs: 0, readyFallbackMs: 300, minAgentAgeMs: 0, adapters: { claude: fake }, channelOf: () => undefined, door,
      log: (m) => logs.push(m),
    })
    rec = await Recorder.connect(daemon.pipe)
    const chApi = door.apiFor('channels', own)
    own.add(chApi.delivery.enable())
    const api: ChannelsApi = {
      slots: chApi.slots, attention: chApi.attention, delivery: chApi.delivery,
      events: { emit: () => {} }, settings: { get: () => undefined }, log: (m) => logs.push(m),
    }
    ch = createChannels(api, await openStore(fsIo, home))
    doorApi = door.apiFor(EXT_ID, own)
    const store = openEffortsStore({ io: fsIo, home })
    await store.ready
    ctx = { store, slots: doorApi.slots, channels: () => Promise.resolve(ch), log: (m) => logs.push(m) }
    const stop = emitChanges({ events: { emit: (name, payload) => { events.push({ name, payload }) } }, log: (m) => logs.push(m) }, ctx)
    own.add({ dispose: stop })
    for (const d of registerEffortVerbs({ verbs: doorApi.verbs, log: (m) => logs.push(m) }, Promise.resolve(ctx))) own.add(d)
    const reqApi = { requests: { handle: (name: string, fn: Handler) => { handlers.set(name, fn); return { dispose: () => { handlers.delete(name) } } } } }
    for (const d of registerEffortRequests(reqApi as never, Promise.resolve(ctx))) own.add(d)
  })
  after(async () => {
    ch?.dispose()
    await door.delivery.flush().catch(() => {})
    own.dispose()
    door.delivery.dispose()
    rec?.close()
    await daemon?.close()
    await door.mcp.close()
    await removeHome(home)
  })

  const running = async (name: string): Promise<string> => {
    const id = (await doorApi.slots.create({ kind: 'claude', cwd: home, name })).slotId
    await waitUntil(() => doorApi.slots.get(id)?.status === 'running', 30_000, `${name} running`)
    return id
  }
  /** The MCP exit: the door's registry runs the verb with the caller the tool would carry. */
  const call = async (caller: string, name: string, args: Record<string, unknown> = {}): Promise<VerbResult> => {
    const entry = door.verbs.find('efforts', name)
    assert.ok(entry, `verb ${name} registered`)
    return door.verbs.run(entry, { slotId: caller, state: doorApi.slots.get(caller)!, via: 'mcp', proven: true }, args)
  }
  /** The CLI exit: the pipe's `verb` request (no slot key: the identity is not proven). */
  const cli = async (caller: string, name: string, args: Record<string, unknown> = {}): Promise<VerbResult> =>
    ((await rec.client.request({ t: 'verb', ns: 'efforts', name, slotId: caller, args })) as unknown as { verb: VerbResult }).verb
  /** The person's request, from the app. */
  const ask = (name: string, args: Record<string, unknown>, client = 'app'): Promise<any> => handlers.get(name)!(args, { client })
  const okd = (r: VerbResult): Record<string, any> => { assert.equal(r.isError, undefined, r.text); return data(r) }

  const NAMES = ['create', 'list', 'read', 'set', 'write', 'owner', 'close', 'reopen', 'tag', 'ask', 'answer', 'unanswer', 'edit-decision', 'note', 'activity', 'labels', 'label', 'unlabel', 'attach', 'rename-attachment', 'detach', 'path', 'code-add', 'code-set', 'code-remove', 'code', 'code-many', 'code-probe', 'check']
  /** The requests carry the same names, `rename_attachment` with an underscore (a request's name has no hyphen rule). */
  const REQUESTS = NAMES.map((n) => n.replace(/-/g, '_'))
  let A: string, B: string
  let id: string
  let room: string

  test('the table: 28 verbs on both exits, the requests of the same names, and the paragraph of the instructions', async () => {
    A = await running('efforts-a')
    B = await running('efforts-b')
    assert.deepEqual(EFFORT_VERBS.map((v) => v.name), NAMES)
    for (const exit of ['mcp', 'cli'] as const) {
      assert.deepEqual(door.verbs.list(exit).filter((v) => v.verb.ns === 'efforts').map((v) => v.verb.name), NAMES, exit)
    }
    for (const { verb } of door.verbs.list('mcp').filter((v) => v.verb.ns === 'efforts')) assert.ok(verb.description.length > 20 && verb.help.length > 5, verb.name)
    assert.deepEqual(EFFORT_REQUESTS.map(([n]) => n).sort(), [...REQUESTS].sort())
    assert.deepEqual([...handlers.keys()].sort(), [...REQUESTS].sort())
    assert.ok(door.verbs.list('mcp').some((v) => v.verb.ns === 'efforts' && v.verb.name === 'rename-attachment'))
    const para = door.verbs.instructionParagraphs().find((p) => p.ext === EXT_ID)
    assert.equal(para?.texts.join('\n'), INSTRUCTIONS)
    for (const verb of ['list', 'create', 'set', 'note', 'ask', 'close']) assert.ok(INSTRUCTIONS.includes(`mcp__tether__efforts_${verb}`), verb)
    assert.ok(/WITHOUT BEING ASKED/.test(INSTRUCTIONS) && /deferred/.test(INSTRUCTIONS))
  })

  test('A creates an effort: the channel is born, A owns it and is a member; the person without owner gets no-owner', async () => {
    const d = okd(await call(A, 'create', { title: 'Obra da Casa Nova', now: 'levantar o terreno' }))
    id = d.effort.id
    assert.match(id, /^e_/)
    assert.equal(d.effort.owner, A)
    assert.equal(d.effort.ownerName, 'efforts-a')
    const c = ch.store.get(d.effort.channel)!
    assert.ok(c, 'the channel exists')
    room = c.name
    assert.equal(room, 'obra-da-casa-nova')
    assert.equal(c.title, 'Obra da Casa Nova')
    assert.equal(agentOwnerOf(c), A)
    assert.ok(isMember(c, A))
    assert.ok(events.some((e) => e.name === 'effort' && (e.payload as EffortEvent).id === id && (e.payload as EffortEvent).summary?.channel === c.id), 'the effort event')

    await assert.rejects(ask('create', { title: 'Sem dono' }), (e: { code?: string }) => e.code === 'no-owner')
    await assert.rejects(ask('read', { effort: id }, 'cli'), (e: { code?: string }) => e.code === 'not-moderator')
    const mine = await ask('create', { title: 'Da pessoa', owner: 'efforts-b' })
    assert.equal(mine.owner, B)
    assert.equal(mine.createdBy, 'user')
    assert.equal(agentOwnerOf(ch.store.get(mine.channel)!), B)
  })

  test('A changes the status, writes now, opens a decision and writes a note; B reads it all by the room, authors included', async () => {
    okd(await call(A, 'set', { effort: id, status: 'doing', now: 'medindo', next: 'orçar' }))
    const q = okd(await call(A, 'ask', { effort: room, question: 'Telha ou laje?', options: ['telha', 'laje'] }))
    assert.equal(q.decision.id, 'd1')
    okd(await call(A, 'note', { effort: id, text: 'o vizinho pediu cuidado com o muro' }))
    const v = okd(await cli(B, 'read', { effort: room }))
    assert.equal(v.proven, false, 'the CLI runs unproven and is marked')
    assert.equal(v.effort.status, 'doing')
    assert.equal(v.effort.now, 'medindo')
    assert.equal(v.channel.name, room)
    assert.deepEqual(v.decisions.map((x: { id: string }) => x.id), ['d1'])
    const by = v.activity.map((a: { by: string; field?: string; kind: string }) => [a.by, a.kind === 'note' ? 'note' : a.field])
    assert.ok(by.some(([w, f]: string[]) => w === A && f === 'status'))
    assert.ok(by.some(([w, f]: string[]) => w === A && f === 'decision'))
    assert.ok(by.some(([w, f]: string[]) => w === A && f === 'note'))
    const page = okd(await call(B, 'activity', { effort: id, limit: 2 }))
    assert.equal(page.entries.length, 2)
    const older = okd(await call(B, 'activity', { effort: id, before: page.entries[1].n }))
    assert.ok(older.entries.every((e: { n: number }) => e.n < page.entries[1].n))
  })

  test('the person answers the decision and closes (done); an agent closing goes to review; reopen goes to doing', async () => {
    const d = await ask('answer', { effort: id, decision: 'd1', choice: 1 })
    assert.equal(d.answer, 'laje')
    assert.equal(d.answeredBy, 'user')
    // The tether tells whoever asked (A), in the effort's channel, as its own line addressed to A.
    const chId = (await ctx.store.get(id))!.effort.channel!
    const told = (await ch.store.history(chId, undefined, 5)).filter((l) => l.from.id === 'tether' && l.kind === 'message')
    assert.equal(told.length, 1)
    assert.match(told[0]!.body, /respondeu a decisão «Telha ou laje\?»: laje$/)
    assert.deepEqual(told[0]!.to, [ch.nameOf(A)])
    assert.equal((await ask('close', { effort: id })).status, 'done')
    assert.equal(okd(await call(B, 'reopen', { effort: id })).effort.status, 'doing')
    assert.equal(okd(await call(A, 'close', { effort: id })).effort.status, 'review')
    assert.equal(codeOf(await call(A, 'answer', { effort: id, decision: 'd1', answer: 'outra' })), 'already-answered')
    assert.equal(codeOf(await call(A, 'set', { effort: id, status: 'nada' })), 'bad-status')
    assert.equal(codeOf(await call(A, 'read', { effort: 'e_nenhum' })), 'no-effort')
  })

  test('edit-decision: the verb and the person edit an open decision; a stale rev is refused on both exits; the asker is told by others only', async () => {
    const q = okd(await call(A, 'ask', { effort: id, question: 'Editar?', options: ['um', 'dois'] })).decision.id
    // The asker edits its own question: nobody is told.
    const mine = okd(await call(A, 'edit-decision', { effort: id, decision: q, question: 'Editar mesmo?', rev: 0 })).decision
    assert.deepEqual([mine.question, mine.options, mine.rev], ['Editar mesmo?', ['um', 'dois'], 1])
    const chId = (await ctx.store.get(id))!.effort.channel!
    const toldOf = async () => (await ch.store.history(chId, undefined, 30)).filter((l) => l.from.id === 'tether' && l.kind === 'message').map((l) => l.body)
    assert.ok(!(await toldOf()).some((b) => b.includes('editou a decisão')))
    // The person edits the options: A is told. A stale rev is refused with the words for the screen.
    assert.equal(codeOf(await call(B, 'edit-decision', { effort: id, decision: q, question: 'Velha?', rev: 0 })), 'decision-changed')
    const theirs = await ask('edit_decision', { effort: id, decision: q, options: ['três'], rev: 1 })
    assert.deepEqual([theirs.options, theirs.rev], [['três'], 2])
    assert.ok((await toldOf()).some((b) => b.endsWith('editou a decisão «Editar mesmo?»')), 'the asker was told')
    await assert.rejects(ask('answer', { effort: id, decision: q, choice: 0, rev: 1 }), /A pergunta mudou\. Confira e responda de novo\./)
    await assert.rejects(ask('edit_decision', { effort: id, decision: q, question: 'x', rev: 1 }), /A pergunta mudou enquanto você editava\./)
    // The CLI takes `--options ""` to remove the list; an agent may omit rev.
    const bare = okd(await cli(B, 'edit-decision', { effort: id, decision: q, options: '' })).decision
    assert.deepEqual([bare.options, bare.rev], [undefined, 3])
    assert.equal(okd(await call(A, 'answer', { effort: id, decision: q, answer: 'ok' })).decision.answer, 'ok')
    assert.equal(codeOf(await call(A, 'edit-decision', { effort: id, decision: q, question: 'tarde' })), 'already-answered')
  })

  test('unanswer: answer, take it back, answer again; the Activity keeps both answers', async () => {
    const q = okd(await call(A, 'ask', { effort: id, question: 'Reabrir?', options: ['sim', 'não'] })).decision.id
    assert.equal(codeOf(await call(A, 'unanswer', { effort: id, decision: q })), 'not-answered')
    okd(await call(A, 'answer', { effort: id, decision: q, choice: 0 }))
    const open = (await ask('unanswer', { effort: id, decision: q }))
    assert.equal(open.answer, undefined)
    assert.equal(open.answeredAt, undefined)
    assert.equal(open.answeredBy, undefined)
    assert.equal(open.choice, undefined)
    const chId = (await ctx.store.get(id))!.effort.channel!
    const told = (await ch.store.history(chId, undefined, 10)).filter((l) => l.from.id === 'tether' && l.kind === 'message').map((l) => l.body)
    assert.ok(told.some((b) => b.endsWith('respondeu a decisão «Reabrir?»: sim')), 'the answer was told to the asker')
    assert.ok(told.some((b) => b.endsWith('reabriu a decisão «Reabrir?»')), 'the reopening was told to the asker')
    assert.equal((await ctx.store.get(id))!.decisions.find((d) => d.id === q)!.answeredAt, undefined, 'open again on disk')
    okd(await call(B, 'answer', { effort: id, decision: q, choice: 1 }))
    const texts = okd(await call(B, 'activity', { effort: id, limit: 20 })).entries.map((e: { field?: string; from?: string; to?: string }) => `${e.field}|${e.from ?? ''}|${e.to ?? ''}`)
    assert.ok(texts.includes(`decision|${q}: Reabrir?|${q}: sim`) || texts.some((t: string) => t === `decision|${q}: Reabrir?|${q}: sim`) || texts.some((t: string) => t.startsWith('decision|') && t.endsWith(`${q}: sim`)), 'first answer kept')
    assert.ok(texts.includes(`decision-reopen|${q}: sim|${q}: Reabrir?`), 'the reopening keeps the old answer')
    assert.ok(texts.some((t: string) => t.startsWith('decision|') && t.endsWith(`${q}: não`)), 'second answer kept')
  })

  test('changing the owner changes the channel owner (the old one stays); renaming the effort renames the channel', async () => {
    okd(await call(A, 'owner', { effort: id, agent: 'efforts-b' }))
    let c = ch.store.get((await ctx.store.get(id))!.effort.channel!)!
    assert.equal(agentOwnerOf(c), B)
    assert.ok(isMember(c, A) && isMember(c, B))
    const e = okd(await call(A, 'set', { effort: id, title: 'Reforma do Telhado' })).effort
    assert.equal(e.ownerName, 'efforts-b')
    c = ch.store.get(e.channel)!
    assert.equal(c.name, 'reforma-do-telhado')
    assert.equal(c.title, 'Reforma do Telhado')
    assert.equal(okd(await call(B, 'read', { effort: 'reforma-do-telhado' })).effort.id, id, 'the effort by its new room')
    okd(await call(B, 'set', { effort: id, now: '' }))
    assert.equal((await ctx.store.get(id))!.effort.now, undefined, '"" clears')
  })

  test('who does not command the channel takes the effort, not the channel: the muted stays muted, the outsider stays out, Activity tells', async () => {
    const made = data(await call(A, 'create', { title: 'Frente tomada' })).effort as { id: string; channel: string }
    const OUT = await running('efforts-out')
    assert.ok((await ch.join(B, made.channel)).ok)
    assert.ok((await ch.mute('user', made.channel, B)).ok)
    const notes = async (): Promise<number> => (await ctx.store.activity(made.id, { limit: 100 })).filter((a) => /o canal não passou ao novo dono/.test((a as { text?: string }).text ?? '')).length
    let told = 0
    for (const who of [B, OUT]) {
      okd(await call(who, 'owner', { effort: made.id, agent: who }))
      assert.equal((await ctx.store.get(made.id))!.effort.owner, who)
      const c = ch.store.get(made.channel)!
      assert.equal(agentOwnerOf(c), A)
      assert.ok(c.members[B]?.muted)
      assert.equal(isMember(c, OUT), false)
      assert.equal(await notes(), ++told)
    }
    assert.deepEqual(await ch.unmute(B, made.channel, B), { ok: false, error: 'not-owner' })
    await ask('owner', { effort: made.id, agent: B })
    assert.equal(agentOwnerOf(ch.store.get(made.channel)!), B, 'the person hands both over')
    assert.equal(await notes(), told)
  })

  test('a label is created, applied by its text, taken out of the catalog and of the efforts', async () => {
    const l = okd(await call(A, 'label', { text: 'Urgente', fg: '#ffffff', bg: '#ffff00' }))
    assert.ok(l.warning, 'poor contrast is told')
    okd(await call(B, 'tag', { effort: id, add: ['urgente'] }))
    assert.deepEqual((await ctx.store.get(id))!.effort.labels, [l.label.id])
    assert.equal(okd(await call(B, 'list', { labels: ['Urgente'] })).efforts.map((s: { id: string }) => s.id).join(), id)
    assert.ok(events.some((e) => e.name === 'labels'))
    okd(await call(A, 'unlabel', { id: l.label.id }))
    assert.deepEqual(okd(await call(A, 'labels')).labels, [])
    assert.deepEqual((await ctx.store.get(id))!.effort.labels, [])
    assert.equal(codeOf(await call(B, 'tag', { effort: id, add: ['sumiu'] })), 'no-label')
  })

  test('an attachment is attached, renamed and taken out; a secret\'s name is refused', async () => {
    const src = join(home, 'planta.txt')
    await writeFile(src, 'planta baixa')
    assert.equal(okd(await call(A, 'attach', { effort: id, path: src })).name, 'planta.txt')
    assert.equal(okd(await call(A, 'rename-attachment', { effort: id, from: 'planta.txt', to: 'planta-v1.txt' })).name, 'planta-v1.txt')
    assert.deepEqual(okd(await call(B, 'read', { effort: id })).attachments.map((a: { name: string }) => a.name), ['planta-v1.txt'])
    okd(await call(B, 'detach', { effort: id, name: 'planta-v1.txt' }))
    assert.deepEqual(okd(await call(B, 'read', { effort: id })).attachments, [])
    assert.equal(codeOf(await call(A, 'attach', { effort: id, path: join(home, '.env') })), 'secret-file')
  })

  test('attach takes content (base64 with a name): written in, never over another, refused when secret, empty, broken or too large', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    assert.equal(okd(await call(A, 'attach', { effort: id, name: 'print.png', content: png.toString('base64') })).name, 'print.png')
    assert.equal(okd(await call(A, 'attach', { effort: id, name: 'print.png', content: png.toString('base64') })).name, 'print (2).png')
    assert.deepEqual(readFileSync(join(home, 'efforts', id, 'attachments', 'print.png')), png)
    assert.equal(codeOf(await call(A, 'attach', { effort: id, name: '.env', content: 'WA==' })), 'secret-file')
    assert.equal(codeOf(await call(A, 'attach', { effort: id, content: 'WA==' })), 'bad-request')
    assert.equal(codeOf(await call(A, 'attach', { effort: id, name: 'x.png', content: '=' })), 'empty-content')
    assert.equal(codeOf(await call(A, 'attach', { effort: id, name: 'x.png', content: '%%%' })), 'bad-content')
    assert.equal(codeOf(await call(A, 'attach', { effort: id, name: 'x.png', content: Buffer.alloc(20 * 1024 * 1024 + 1).toString('base64') })), 'too-large')
    assert.equal(codeOf(await call(A, 'attach', { effort: id })), 'bad-request')
    for (const n of ['print.png', 'print (2).png']) okd(await call(B, 'detach', { effort: id, name: n }))
  })

  test('path says where EFFORT.md and an attachment are, worked out now; an unknown attachment is refused', async () => {
    const src = join(home, 'mapa.txt')
    await writeFile(src, 'mapa')
    await call(A, 'attach', { effort: id, path: src })
    const doc = okd(await call(B, 'path', { effort: id })).path as string
    assert.ok(isAbsolute(doc) && doc.endsWith('EFFORT.md') && doc.includes(id), doc)
    const att = okd(await call(B, 'path', { effort: id, attachment: 'mapa.txt' })).path as string
    assert.ok(isAbsolute(att) && att.endsWith('mapa.txt'), att)
    assert.equal(codeOf(await call(B, 'path', { effort: id, attachment: 'nao-existe.txt' })), 'no-attachment')
    assert.equal(codeOf(await call(B, 'path', { effort: id, attachment: '../EFFORT.md' })), 'no-attachment')
  })

  test('the channel failing does not undo the effort: it is born without one and the tether notes why', async () => {
    const e = await createEffort({ ...ctx, channels: () => undefined }, { id: A, name: 'efforts-a' }, { title: 'Sem canal' })
    assert.equal(e.channel, undefined)
    const notes = await ctx.store.activity(e.id)
    assert.ok(notes.some((n) => n.kind === 'note' && n.by === 'user' && n.byName === 'tether'), JSON.stringify(notes))
  })
})

describe('effort line: the owner is named by the tether rule', () => {
  const summary = (o: Partial<Summary>): Summary => ({ id: 'e_1', title: 'T', status: 'doing', owner: 'slot-1', labels: [], openDecisions: 0, attachments: 0, updated: 'u', updatedBy: 'slot-1', ...o } as Summary)
  const names: Record<string, string> = { 'slot-1': 'Ana da Silva' }
  const ctx = { nameOf: (id: string) => names[id] ?? id }

  test('an owner without a recorded name shows the name of the slot', () => {
    assert.match(effortLine(ctx, summary({})), / · dono Ana da Silva$/)
  })

  test('a recorded owner name wins over the slot name', () => {
    assert.match(effortLine(ctx, summary({ ownerName: 'Bia' })), / · dono Bia$/)
  })

  test('an owner the tether does not know shows its id, and no owner shows "nenhum"', () => {
    assert.match(effortLine(ctx, summary({ owner: 'slot-9' })), / · dono slot-9$/)
    assert.match(effortLine({}, summary({ owner: '' })), / · dono nenhum$/)
  })
})
