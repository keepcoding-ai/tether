// The Soul chat tabs in tetherd (extensions/soul/serve/chat-service.ts), through the requests and events the app uses, over the
// fake `soul serve` and the fake `hands`.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, test } from 'node:test'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { SoulChatView, SoulLine, SoulPage } from '../../extensions/soul/chat-protocol.ts'
import { registerSoulChat, serveSpecOf, type SoulChatService, type SoulChatServiceOptions } from '../../extensions/soul/serve/chat-service.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'

const FAKES = resolve(import.meta.dirname, '..', 'fixtures', 'soul-serve')
const program = (name: string) => async () => ({ command: process.execPath, args: [join(FAKES, `${name}.ts`)] })
const services: SoulChatService[] = []
afterEach(async () => { for (const s of services.splice(0)) await s.dispose() })

async function until(what: string, f: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    if (Date.now() > end) assert.fail(`never happened: ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

function setup(o: Partial<SoulChatServiceOptions> & { args?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tether-soulservice-'))
  const agent = join(root, 'agent')
  const project = join(agent, 'src')
  mkdirSync(join(agent, '.soul'), { recursive: true })
  mkdirSync(join(agent, 'fake'), { recursive: true })
  mkdirSync(project)
  writeFileSync(join(agent, '.soul', 'genome.json'), '{}')
  const handlers = new Map<string, (a: unknown, ctx: { client: string; conn: number }) => unknown>()
  const gone: ((conn: number) => void)[] = []
  const events: { name: string; p: any }[] = []
  const none: IDisposable = { dispose() {} }
  const api = {
    home: root, io: fsIo, log: () => {},
    profiles: { get: () => undefined, list: () => [], defaultFor: () => ({ id: 'soul', name: 'soul', agent: 'soul', args: o.args ?? [] }) },
    requests: { handle: (name: string, h: any) => { handlers.set(name, h); return none }, onConnClosed: (l: (c: number) => void) => { gone.push(l); return none } },
    events: { emit: (name: string, p: unknown, to: unknown) => { assert.deepEqual(to, { to: 'person' }); events.push({ name, p }) } },
  }
  const { service } = registerSoulChat(api as never, { soul: program('fake-serve'), hands: program('fake-hands'), flushMs: 20, timings: { graceMs: 1500, backoffMs: [10, 50, 100] }, ...o })
  services.push(service)
  const ask = async <T = any>(name: string, args: Record<string, unknown> = {}, conn = 1, client = 'app'): Promise<T> => await handlers.get(name)!({ chat: 'p1', ...args }, { client, conn }) as T
  const of = (name: string): any[] => events.filter((e) => e.name === name).map((e) => e.p)
  const view = (chat = 'p1'): SoulChatView => of('chat.view').filter((e) => e.chat === chat).at(-1)?.view
  const calls = (method: string): any[] => { const f = join(agent, 'fake', 'calls.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.method === method || l.what === method) : [] }
  const server = async (path: string, body?: unknown): Promise<void> => {
    const { key, port } = Object.values(JSON.parse(readFileSync(join(agent, '.soul-local', 'hosts.json'), 'utf8')).hosts as Record<string, any>).at(-1)
    await fetch(`http://localhost:${port}/fake/${path}`, { headers: { Authorization: `Bearer ${key}` }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
  }
  const ready = async (args: Record<string, unknown> = {}): Promise<string> => {
    await ask('chat.open', { folder: project, ...args })
    const chat = (args.chat as string | undefined) ?? 'p1'
    await until('ready', () => view(chat)?.state === 'ready' && of('chat.reset').some((r) => r.chat === chat))
    return calls('session/attach').at(-1).params.sessionId
  }
  const store = (id: string, texts: string[]): void => {
    writeFileSync(join(agent, 'fake', `disk-${id}`), '')
    writeFileSync(join(agent, 'fake', `history-${id}.jsonl`), texts.map((text, i) => JSON.stringify({ id: `h${i}`, role: i % 2 ? 'assistant' : 'user', timestamp: '2026-12-22T10:00:00.000Z', content: [{ type: 'text', text }] })).join('\n'))
  }
  const publish = (id: string, ...list: unknown[]): Promise<void> => server(`publish?id=${id}`, list)
  return { root, agent, project, service, ask, of, view, calls, server, ready, store, publish, events, drop: (conn: number) => { for (const l of gone) l(conn) } }
}
const message = (m: Record<string, unknown>) => ({ type: 'message', turnId: 't', message: { parent_tool_use_id: null, ...m } })
const stream = (event: unknown) => message({ type: 'stream_event', uuid: 'd', event })
const delta = (text: string) => stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
const status = (snapshot: unknown) => ({ type: 'status_changed', snapshot })
const texts = (p: { events: SoulLine[] }): string[] => p.events.map((l) => l.text)

test('a tab opens at once and says how it went; the agent is found above the folder, and only the app may ask', async () => {
  const k = setup({ args: ['-g', '-P', 'guga', '--model', 'coding'] })
  const first = await k.ask<SoulChatView>('chat.open', { folder: k.project, effort: 'low' })
  assert.equal(first.state, 'starting')
  assert.equal(first.hands.state, 'away')
  await until('ready', () => k.view()?.state === 'ready')
  const v = k.view()
  assert.equal(v.agentDir?.toLowerCase(), k.agent.toLowerCase())
  assert.equal(v.sessionId, undefined) // nothing said: nothing to reopen
  assert.deepEqual(v.controls.map((c) => c.value), ['coding', 'low', 'default'])
  assert.equal(v.hands.state, 'open')
  assert.deepEqual(k.calls('serve')[0].args.slice(-3), ['-P', 'guga', '-g'])
  assert.equal(k.calls('stored').length, 0) // an empty conversation has no history to read
  await assert.rejects(k.ask('chat.send', { text: 'x' }, 1, 'cli'), { code: 'app-only' })
  await assert.rejects(k.ask('chat.send', { chat: 'other', text: 'x' }), { code: 'bad-request' })
  assert.deepEqual(await k.ask('chat.close'), { closed: true })
  await until('all stopped', () => k.service.size.processes === 0)
})

test('what cannot open says why, and the tab tries again when asked', async () => {
  const k = setup()
  const failed = async (chat: string, folder: string): Promise<SoulChatView> => { await k.ask('chat.open', { chat, folder }); await until('failed', () => k.view(chat)?.state === 'failed'); return k.view(chat) }
  assert.equal((await failed('a', join(k.root, 'nowhere'))).code, 'no-folder')
  assert.equal((await failed('b', k.root)).code, 'no-agent')
  writeFileSync(join(k.project, 'no-hands'), '')
  assert.equal((await failed('c', k.project)).code, 'hands-start')
  renameSync(join(k.project, 'no-hands'), join(k.project, 'yes-hands'))
  assert.equal((await k.ask<SoulChatView>('chat.resume', { chat: 'c' })).state, 'starting')
  await until('ready', () => k.view('c').state === 'ready')
  const r = setup({ args: ['-H', 'http://far'] })
  await r.ask('chat.open', { folder: r.project })
  await until('failed', () => r.view()?.code === 'remote-profile')
})

test('the words of a prompt, the deltas grouped in few events, and what the turn says of the tab', async () => {
  const k = setup()
  const id = await k.ready()
  const page = await k.ask<SoulPage>('chat.read')
  assert.deepEqual(page.events, [])
  assert.deepEqual(await k.ask('chat.send', { text: 'long' }), { ok: true, accepted: 'started' })
  const pieces = Array.from({ length: 200 }, (_, i) => `${i} `)
  await k.publish(id,
    status({ runState: 'running', currentTurn: { startedAt: '2026-12-22T10:00:00.000Z', activeTool: 'Read' } }),
    message({ type: 'system', subtype: 'init', session_id: id, model: 'coding', permissionMode: 'plan', tools: ['Read', 'Write', 'Edit'], slash_commands: ['compact'] }),
    message({ type: 'system', subtype: 'context_state', percent_left: 62, used_tokens: 38, window_tokens: 100 }),
    message({ type: 'assistant', uuid: 'td', message: { content: [{ type: 'tool_use', id: 'c0', name: 'TodoWrite', input: { todos: [{ content: 'one', status: 'in_progress' }] } }] } }),
    stream({ type: 'message_start' }), stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }), ...pieces.map(delta))
  const whole = pieces.join('').trim()
  await until('the text', () => k.of('chat.lines').some((e) => e.events.some((l: SoulLine) => l.text === whole)))
  const sent = k.of('chat.lines')
  assert.ok(sent.length < 20, `${sent.length} events`)
  assert.ok(sent.every((e) => e.epoch === page.epoch))
  assert.equal(sent[0].events[0].text, 'long')
  const v = k.view()
  assert.equal(v.card.state, 'busy')
  assert.equal(v.sessionId, id)
  assert.equal(v.hands.state, 'lent')
  assert.deepEqual(v.controls.map((c) => c.value), ['coding', undefined, 'plan'])
  assert.deepEqual([v.turn?.tool, v.context, v.tasks, v.commands], ['Read', { percentLeft: 62, usedTokens: 38, windowTokens: 100 }, [{ text: 'one', state: 'in_progress' }], ['compact']])
  assert.deepEqual(await k.ask('chat.interrupt'), { state: 'sent' })
  assert.deepEqual(await k.ask('chat.interrupt'), { state: 'not-busy' })
  await k.publish(id, message({ type: 'system', subtype: 'init', session_id: id, tools: ['Shell'] }))
  await until('no hands', () => k.view().hands.state === 'missing')
})

test('a conversation is reopened with its history, walked back by the cursor and listed', async () => {
  const k = setup()
  k.store('old', ['q1', 'a1', 'q2', 'a2', 'q3'])
  await k.ready({ sessionId: 'old' })
  assert.equal(k.view().sessionId, 'old')
  const p1 = await k.ask<SoulPage>('chat.read')
  assert.deepEqual(texts(p1), ['a2', 'q3'])
  assert.equal(k.calls('session/messages').length, 1) // the page the daemon had read by itself
  const [p2, twin] = await Promise.all([k.ask<SoulPage>('chat.read', { cursor: p1.cursor }), k.ask<SoulPage>('chat.read', { cursor: p1.cursor })])
  assert.deepEqual(texts(p2), ['a1', 'q2'])
  assert.deepEqual(twin, p2)
  assert.equal(k.calls('session/messages').length, 2)
  assert.ok(p2.events.at(-1)!.pos < p1.events[0]!.pos)
  assert.deepEqual(texts(await k.ask<SoulPage>('chat.read', { cursor: p2.cursor })), ['q1'])
  const list = await k.ask('chat.conversations')
  assert.deepEqual(list.items[0], { id: 'old', title: 'first of old', at: '2026-12-22T10:00:00.000Z', running: false, model: 'coding', effort: 'high', mode: 'plan' })
  // Another window asks: read again, under another epoch.
  const again = await k.ask<SoulPage>('chat.read')
  assert.deepEqual(texts(again), ['a2', 'q3'])
  assert.notEqual(again.epoch, p1.epoch)
})

test('a permission: only the card that waits is answered, a refusal is hers, and a choice may bring its mode', async () => {
  const k = setup()
  const id = await k.ready()
  writeFileSync(join(k.agent, 'fake', 'keep-turn'), '')
  await k.ask('chat.read')
  await k.ask('chat.send', { text: 'write' })
  await until('the card', () => k.view().card.state === 'permission')
  assert.equal((await k.ask('chat.answer', { id: 'c0', choice: 'yes' })).reason, 'no-request')
  assert.equal((await k.ask('chat.answer', { id: 'c1', choice: 'session' })).reason, 'bad-value') // the card does not offer it
  await k.publish(id, message({ type: 'assistant', uuid: 'w', message: { content: [{ type: 'tool_use', id: 'c1', name: 'Write', input: { path: 'a.txt', content: 'x' } }] } }))
  assert.equal((await k.ask('chat.answer', { id: 'c1', choice: 'talk' })).reason, 'bad-value') // only a question is talked about
  assert.deepEqual(await k.ask('chat.answer', { id: 'c1', answers: [{ choices: [], text: 'in b.txt' }] }), { ok: true })
  assert.deepEqual(k.calls('session/respondPermission').at(-1).params.decision, { behavior: 'deny', message: 'in b.txt' })
  assert.deepEqual(await k.ask('chat.answer', { id: 'c1', choice: 'no' }), { ok: true })
  await k.publish(id, message({ type: 'user', uuid: 'r', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: true, content: 'denied' }] } }), status({ runState: 'idle' }))
  await until('refused', () => k.of('chat.lines').some((e) => e.events.some((l: SoulLine) => l.tool?.state === 'refused')))

  const plan = { runState: 'running', pendingPermission: { callId: 'c1', toolName: 'ExitPlanMode', input: { plan: '1. do' } } }
  await k.publish(id, status(plan))
  await until('the plan', () => 'card' in k.view().card)
  const modes = k.calls('session/setPermissionMode').length
  assert.deepEqual(await k.ask('chat.answer', { id: 'c1', choice: 'session' }, 2, 'remote'), { ok: false, reason: 'at-pc', message: 'Isso só se libera no computador.' })
  assert.deepEqual(await k.ask('chat.send', { text: ' /permissions' }, 2, 'remote'), { ok: false, reason: 'command-at-pc', message: 'Comando só se manda pelo computador.' })
  assert.equal(k.calls('session/setPermissionMode').length, modes, 'from afar the mode stays')
  assert.deepEqual(await k.ask('chat.answer', { id: 'c1', choice: 'session' }), { ok: true })
  assert.equal(k.calls('session/setPermissionMode').at(-1).params.mode, 'acceptEdits')
  await until('the mode', () => k.view().controls[2]!.value === 'acceptEdits')
  assert.deepEqual(await k.ask('chat.answer', { id: 'c1', answers: [{ choices: [], text: 'smaller' }] }), { ok: true })
  assert.deepEqual(k.calls('session/respondPermission').at(-1).params.decision, { behavior: 'deny', message: 'smaller' })
})

test('questions: one by its option, several by their answers', async () => {
  const k = setup()
  const id = await k.ready()
  const q = (question: string, multiSelect: boolean) => ({ question, header: 'h', multiSelect, options: [{ label: 'A' }, { label: 'B' }] })
  const pending = (callId: string, ...questions: unknown[]) => status({ runState: 'running', pendingQuestion: { callId, questions } })
  await k.publish(id, pending('q1', q('Which?', false)))
  await until('the question', () => k.view().card.state === 'question')
  assert.deepEqual(await k.ask('chat.answer', { id: 'q1', choice: '2' }), { ok: true })
  assert.deepEqual(k.calls('session/answerQuestion')[0].params.answers, { 'Which?': 'B' })
  await k.publish(id, pending('q2', q('One?', false), q('Many?', true)))
  await until('the questions', () => (k.view().card as { id?: string }).id === 'q2')
  assert.deepEqual(await k.ask('chat.answer', { id: 'q2', answers: [{ choices: [0] }, { choices: [0, 1], text: 'C' }] }), { ok: true })
  assert.deepEqual(k.calls('session/answerQuestion')[1].params.answers, { 'One?': 'A', 'Many?': 'A, B, C' })
  await assert.rejects(k.ask('chat.answer', { id: 'q2', answers: 'A' }), { code: 'bad-request' })
  await k.publish(id, pending('q3', q('One?', false), q('Many?', true)))
  await until('asked again', () => (k.view().card as { id?: string }).id === 'q3')
  assert.deepEqual(await k.ask('chat.answer', { id: 'q3', choice: 'talk' }), { ok: true })
  const talk = k.calls('session/respondPermission').at(-1).params
  assert.deepEqual([talk.callId, talk.decision.behavior, /One\?[^]*Many\?/.test(talk.decision.message)], ['q3', 'deny', true])
})

test('settings are checked and kept, and refused while the tab is not up', async () => {
  const k = setup()
  await k.ask('chat.open', { folder: k.project })
  assert.equal((await k.ask('chat.control', { id: 'model', value: 'cheap' })).reason, 'not-ready')
  assert.equal((await k.ask('chat.send', { text: 'hi' })).reason, 'not-ready')
  await until('ready', () => k.view()?.state === 'ready')
  assert.equal((await k.ask('chat.control', { id: 'model', value: 'gpt' })).reason, 'bad-value')
  for (const [id, value] of [['model', 'cheap'], ['effort', 'high'], ['mode', 'dontAsk']]) assert.deepEqual(await k.ask('chat.control', { id, value }), { ok: true })
  await until('all three', () => k.view().controls.map((c) => c.value).join() === 'cheap,high,dontAsk')
})

test('a prompt of unknown outcome is refused, not sent again, and the stored conversation is read once the tab is back', async () => {
  const k = setup()
  const id = await k.ready()
  await k.ask('chat.read')
  const hung = k.ask('chat.send', { text: 'hang' })
  await until('the prompt', () => k.calls('session/prompt').length === 1)
  k.store(id, ['hang'])
  const resets = k.of('chat.reset').length
  await k.server('drop-sockets')
  assert.equal((await hung).reason, 'channel')
  await until('back', () => k.view().state === 'ready' && k.of('chat.reset').length > resets)
  assert.ok(k.of('chat.view').some((e) => e.view.state === 'recovering' && e.view.reason))
  assert.deepEqual(texts(await k.ask<SoulPage>('chat.read')), ['hang'])
  assert.equal(k.calls('session/prompt').length, 1)
})

test('after /clear the tab goes on empty, under the id to reopen it by', async () => {
  const k = setup()
  const id = await k.ready()
  await k.ask('chat.send', { text: 'one' })
  const resets = k.of('chat.reset').length
  await k.publish(id, message({ type: 'result', session_id: 'next' }))
  await until('the reset', () => k.of('chat.reset').length > resets)
  assert.deepEqual((await k.ask<SoulPage>('chat.read')).events, [])
  await until('no id yet', () => k.view().sessionId === undefined)
  await k.ask('chat.send', { text: 'two' })
  await until('the new id', () => k.view().sessionId === 'next')
})

test('another conversation in the same tab keeps the serve, and the old hands leaves', async () => {
  const k = setup()
  await k.ready()
  k.store('old', ['q1'])
  const before = (await k.ask<SoulPage>('chat.read')).epoch
  const resets = k.of('chat.reset').length
  await k.ask('chat.resume', { sessionId: 'old' })
  await until('the other', () => k.view().state === 'ready' && k.view().sessionId === 'old' && k.of('chat.reset').length > resets + 1)
  const page = await k.ask<SoulPage>('chat.read')
  assert.deepEqual(texts(page), ['q1'])
  assert.notEqual(page.epoch, before)
  await until('one hands', () => k.service.size.processes === 2)
  assert.equal(k.calls('serve').length, 1)
})

test('the same conversation again: the old one leaves wholly first, so the serve that was only its own starts anew', async () => {
  const k = setup()
  k.store('old', ['q1', 'a1'])
  await k.ready({ sessionId: 'old' })
  assert.equal((await k.ask<SoulChatView>('chat.resume')).state, 'starting')
  await until('ready again', () => k.calls('serve').length === 2 && k.view().state === 'ready')
  assert.equal(k.view().sessionId, 'old')
  assert.equal(k.service.size.processes, 2)
  // Asked again while it still opens: one conversation, one serve, one hands in the end.
  await k.ask('chat.resume')
  await k.ask('chat.resume')
  await until('settled', () => k.view().state === 'ready' && k.service.size.processes === 2)
  assert.equal(k.view().sessionId, 'old')
})

test('two tabs share the serve; closing one while it opens leaves nothing of it, and the last one stops it all', async () => {
  const k = setup()
  await k.ready()
  await k.ask('chat.open', { chat: 'p2', folder: k.project })
  await k.ask('chat.close', { chat: 'p2' })
  await until('one tab', () => k.service.size.processes === 2)
  assert.equal(k.service.size.tabs, 1)
  await k.ask('chat.close')
  await until('nothing', () => k.service.size.processes === 0)
  assert.equal(k.view('p2')?.state, undefined)
})

test('the app going away: a tab waits for it, silent, joins it again, and closes when it does not come back', async () => {
  const k = setup({ abandonMs: 150 })
  const id = await k.ready()
  await k.ask('chat.read')
  await k.ask('chat.send', { text: 'long' })
  await k.publish(id, status({ runState: 'running' }))
  await until('busy', () => k.view().card.state === 'busy')
  k.drop(1)
  const n = k.events.length
  await k.publish(id, stream({ type: 'message_start' }), stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'unseen' } }), delta('!'))
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(k.events.length, n) // nobody hears
  assert.equal(k.service.size.tabs, 1) // at work: it stays
  const v = await k.ask<SoulChatView>('chat.open', { folder: k.project }, 2)
  assert.deepEqual([v.state, v.sessionId, v.card.state], ['ready', id, 'busy'])
  await k.publish(id, status({ runState: 'idle' }))
  await until('idle', () => k.view().card.state === 'idle')
  k.drop(2)
  await until('closed', () => k.service.size.tabs === 0 && k.service.size.processes === 0)
})

test('of a launch profile only what serve takes goes on', () => {
  assert.deepEqual(serveSpecOf(['-g', '--strategy', 'x', '-S', 'd', '--profile=ana', '-a', 'dir', '--permission-mode', 'plan']), { args: ['-g', '-S', 'd'], profile: 'ana', agentDir: 'dir', settings: { mode: 'plan' }, remote: false })
})
