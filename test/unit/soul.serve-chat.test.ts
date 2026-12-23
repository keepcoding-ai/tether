// The Soul chat's client (extensions/soul/serve/) against a fake `soul serve` and a fake `hands`: real processes, real sockets.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, test } from 'node:test'
import { BoundedLines } from '../../extensions/soul/serve/child.ts'
import { SoulChatError, SoulChats, type SoulAttached, type SoulChatOptions, type SoulChatsOptions, type SoulChatSink } from '../../extensions/soul/serve/chat.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'

const FAKES = resolve(import.meta.dirname, '..', 'fixtures', 'soul-serve')
const program = (name: string) => async () => ({ command: process.execPath, args: [join(FAKES, `${name}.ts`)] })
const open: SoulChats[] = []
afterEach(async () => { for (const c of open.splice(0)) await c.dispose() })

type Line = Record<string, any>
const lines = (file: string): Line[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(what: string, f: () => boolean, ms = 15_000): Promise<void> {
  for (const end = Date.now() + ms; !f();) {
    if (Date.now() > end) assert.fail(`never happened: ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const code = (c: string) => (e: unknown): boolean => { assert.ok(e instanceof SoulChatError, String(e)); assert.equal(e.code, c); return true }

function setup(o: Partial<SoulChatsOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tether-soulchat-'))
  const agentDir = join(root, 'agent')
  mkdirSync(join(agentDir, 'fake'), { recursive: true })
  const logs: string[] = []
  const chats = new SoulChats({ api: { home: root, io: fsIo, log: (m) => { logs.push(m) } }, soul: program('fake-serve'), hands: program('fake-hands'), ...o, timings: { graceMs: 1500, backoffMs: [10, 50, 100], ...o.timings } })
  open.push(chats)
  const project = (name: string): string => { const d = join(root, name); mkdirSync(d, { recursive: true }); return d }
  const calls = (method?: string): Line[] => lines(join(agentDir, 'fake', 'calls.jsonl')).filter((l) => !method || l.method === method || l.what === method)
  const fake = async (path: string): Promise<void> => { // speaks to the fake as the fake hands does
    const hosts = Object.entries(JSON.parse(readFileSync(join(agentDir, '.soul-local', 'hosts.json'), 'utf8')).hosts as Record<string, { key: string; port: number }>)
    const { key, port } = hosts.at(-1)![1]
    await fetch(`http://localhost:${port}/fake/${path}`, { headers: { Authorization: `Bearer ${key}` } })
  }
  const tab = async (projectDir: string, more: Partial<SoulChatOptions> = {}) => {
    const events: Line[] = []; const attached: SoulAttached[] = []; const states: string[] = []; const reasons: string[] = []
    const sink: SoulChatSink = { event: (e) => { events.push(e) }, attached: (a) => { attached.push(a) }, state: (s, r) => { states.push(s); if (r) reasons.push(r) } }
    const chat = await chats.open({ agentDir, projectDir, ...more }, sink)
    const types = (): string[] => events.map((e) => e.event.type)
    const hands = (): Line[] => lines(join(projectDir, 'hands.jsonl'))
    return { chat, events, attached, states, reasons, types, hands }
  }
  return { root, agentDir, logs, chats, project, calls, fake, tab }
}

test('tabs of an agent share one serve, each with its hands and channelId; the last one out stops it', async () => {
  const k = setup()
  const [a, b] = await Promise.all([k.tab(k.project('a')), k.tab(k.project('b'))])
  const serves = k.calls('serve')
  assert.equal(serves.length, 1)
  assert.equal(k.chats.running, 3)
  assert.notEqual(a.chat.sessionId, b.chat.sessionId)
  assert.equal(new Set(k.calls('hello').map((c) => c.params.channelId)).size, 2)
  const args = a.hands()[0]!.args as string[]
  assert.equal(args[args.indexOf('-w') + 1], '.:project')
  assert.match(args[args.indexOf('-H') + 1]!, /^http:\/\/localhost:\d+$/)

  await a.chat.close()
  assert.equal(alive(a.hands()[0]!.pid), false)
  assert.equal(alive(serves[0]!.pid), true)
  await b.chat.close()
  assert.equal(alive(serves[0]!.pid), false)
  assert.equal(k.chats.running, 0)

  const c = await k.tab(k.project('a')) // and it starts again when asked
  assert.equal(k.calls('serve').length, 2)
  await c.chat.close()
})

test('a serve in use refuses another profile, and a conversation opens in one tab only', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'), { profile: 'guga' })
  assert.deepEqual(k.calls('serve')[0]!.args.slice(-2), ['-P', 'guga'])
  await assert.rejects(k.tab(k.project('b'), { profile: 'other' }), code('serve-options'))
  await assert.rejects(k.tab(k.project('b'), { profile: 'guga', sessionId: a.chat.sessionId! }), code('in-use'))
  assert.equal(k.chats.running, 2)
  await a.chat.close()
})

test('prompt, permission, question and settings travel as the server expects, and the raw events come in order', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'), { model: 'cheap', effort: 'low', permissionMode: 'plan' })
  const sessionId = a.chat.sessionId!
  assert.deepEqual(a.states, ['starting', 'ready'])
  assert.deepEqual(k.calls('session/setModel')[0]!.params, { sessionId, model: 'cheap' })
  assert.deepEqual(k.calls('session/setPermissionMode')[0]!.params, { sessionId, mode: 'plan' })

  assert.equal((await a.chat.prompt('write')).accepted, 'started')
  await until('the permission', () => a.events.some((e) => e.event.snapshot?.pendingPermission))
  await assert.rejects(a.chat.respondPermission('nope', { behavior: 'allow' }), (e) => code('refused')(e) && (e as SoulChatError).rpcCode === 4090)
  await a.chat.respondPermission('c1', { behavior: 'deny', message: 'no' })
  await until('the end', () => a.types().includes('turn_end'))
  assert.deepEqual(k.calls('session/respondPermission').at(-1)!.params, { sessionId, callId: 'c1', decision: { behavior: 'deny', message: 'no' } })
  await a.chat.answerQuestion('q1', { 'Which?': 'blue' })
  assert.deepEqual(k.calls('session/answerQuestion')[0]!.params, { sessionId, callId: 'q1', answers: { 'Which?': 'blue' } })
  assert.deepEqual(a.events.map((e) => e.seq), [1, 2, 3])
  await a.chat.close()
  await assert.rejects(a.chat.prompt('x'), code('closed'))
})

test('interrupt goes over HTTP and says when nothing was running', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'))
  assert.equal(await a.chat.interrupt(), 'idle')
  await a.chat.prompt('long')
  assert.equal(await a.chat.interrupt(), 'requested')
  await until('the end', () => a.events.at(-1)?.event.outcome === 'interrupted')
  await a.chat.close()
})

test('every init of the hands is followed by an attach that brings what was said in between', async () => {
  const k = setup()
  const dir = k.project('a')
  const a = await k.tab(dir)
  await a.chat.prompt('one')
  await until('the turn', () => a.events.length === 3)
  await k.fake(`hands?resume=${a.chat.sessionId}`) // the hands took the feed...
  await k.fake(`publish?id=${a.chat.sessionId}&type=lost`) // ...and this one reached nobody
  assert.equal(a.events.length, 3)
  writeFileSync(join(dir, 'init-again'), '')
  await until('the missed event', () => a.types().includes('lost'))
  assert.deepEqual(a.events.map((e) => e.seq), [1, 2, 3, 4])
  assert.equal(a.attached.at(-1)!.missed, false)
  assert.equal(a.hands().length, 1)
  assert.deepEqual(a.states, ['starting', 'ready'])
  await a.chat.close()
})

test('a hands that dies is started again with -r, and the feed goes on without repeating', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'))
  await a.chat.prompt('one')
  await until('the turn', () => a.events.length === 3)
  process.kill(a.hands()[0]!.pid)
  await until('recovered', () => a.states.at(-1) === 'ready' && a.states.includes('recovering'))
  const args = a.hands()[1]!.args as string[]
  assert.equal(args[args.indexOf('-r') + 1], a.chat.sessionId)
  assert.equal(k.calls('session/attach').at(-1)!.params.resumeFrom, 3)
  await a.chat.prompt('two')
  await until('the second turn', () => a.events.length === 6)
  assert.deepEqual(a.events.map((e) => e.seq), [1, 2, 3, 4, 5, 6])
  assert.equal(k.calls('serve').length, 1)
  await a.chat.close()
})

test('a tab lost before its first prompt opens a new session: the empty one cannot be reopened', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'), { model: 'cheap' })
  const first = a.chat.sessionId
  process.kill(a.hands()[0]!.pid)
  await until('recovered', () => a.states.at(-1) === 'ready' && a.states.length === 4)
  assert.notEqual(a.chat.sessionId, first)
  assert.equal(a.attached.at(-1)!.sessionId, a.chat.sessionId)
  assert.equal(a.attached.at(-1)!.missed, false)
  assert.equal(k.calls('session/setModel').at(-1)!.params.sessionId, a.chat.sessionId)
  await a.chat.close()
})

test('a socket that drops rejects the request in flight, never sends it again, and the tab comes back', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'))
  const hung = assert.rejects(a.chat.prompt('hang'), code('channel'))
  await until('the prompt', () => k.calls('session/prompt').length === 1)
  await k.fake('drop-sockets')
  await hung
  await assert.rejects(a.chat.prompt('early'), code('not-ready'))
  await until('recovered', () => a.states.at(-1) === 'ready' && a.states.length === 4)
  assert.equal(a.hands().length, 2)
  assert.equal(alive(a.hands()[0]!.pid), false)
  assert.equal(k.calls('session/prompt').length, 1)
  await a.chat.close()
})

test('a replay the server no longer holds is told as missed', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'))
  await a.chat.prompt('one')
  await until('the turn', () => a.events.length === 3)
  writeFileSync(join(k.agentDir, 'fake', 'resync'), '')
  process.kill(a.hands()[0]!.pid)
  await until('recovered', () => a.states.at(-1) === 'ready' && a.states.length === 4)
  assert.equal(a.attached.at(-1)!.missed, true)
  await a.chat.close()
})

test('a serve that dies is started once for all its tabs, with the settings put back', async () => {
  const k = setup()
  const a = await k.tab(k.project('a'))
  const b = await k.tab(k.project('b'))
  await a.chat.setModel('general')
  await a.chat.prompt('one')
  await until('the turn', () => a.events.length === 3)
  process.kill(k.calls('serve')[0]!.pid)
  for (const t of [a, b]) await until('recovered', () => t.states.at(-1) === 'ready' && t.states.length >= 4)
  assert.equal(k.calls('serve').length, 2)
  assert.equal(k.calls('session/setModel').filter((c) => c.params.model === 'general').length, 2)
  assert.equal(a.attached.at(-1)!.missed, true)
  await a.chat.prompt('two')
  await until('the numbers start over', () => a.events.length === 6)
  assert.deepEqual(a.events.slice(3).map((e) => e.seq), [1, 2, 3])
  await Promise.all([a.chat.close(), b.chat.close()])
  assert.equal(k.chats.running, 0)
})

test('after the last try the tab fails, says why and leaves nothing running', async () => {
  const k = setup()
  const dir = k.project('a')
  const a = await k.tab(dir)
  writeFileSync(join(dir, 'no-hands'), '')
  process.kill(a.hands()[0]!.pid)
  await until('failed', () => a.states.at(-1) === 'failed')
  assert.match(a.reasons.at(-1)!, /hands: refused/)
  assert.equal(a.hands().length, 4)
  assert.equal(k.chats.running, 0)
})

test('a serve or a hands that does not start rejects the opening, with no key in the error', async () => {
  const k = setup()
  const dir = k.project('a')
  writeFileSync(join(k.agentDir, 'fake', 'no-start'), '')
  await assert.rejects(k.tab(dir), (e) => { assert.match((e as Error).message, /no provider account/); assert.doesNotMatch((e as Error).message, /soul_/); return code('serve-start')(e) })
  const j = setup()
  const no = j.project('a')
  writeFileSync(join(no, 'no-hands'), '')
  await assert.rejects(j.tab(no), code('hands-start'))
  const missing = setup({ hands: async () => { throw new Error('no hands here') } })
  await assert.rejects(missing.tab(missing.project('a')), (e) => { assert.equal((e as Error).message, 'no hands here'); return code('hands-start')(e) })
  assert.equal(k.chats.running + j.chats.running + missing.chats.running, 0)
})

test('dispose during an opening ends it all, and no key reaches logs or arguments', async () => {
  const k = setup()
  const dir = k.project('a')
  const a = await k.tab(dir)
  const opening = assert.rejects(k.tab(k.project('b')), SoulChatError)
  await k.chats.dispose()
  await opening
  assert.equal(k.chats.running, 0)
  assert.equal(a.states.at(-1), 'closed')
  await assert.rejects(k.tab(dir), code('closed'))
  const said = JSON.stringify([k.logs, k.calls('serve'), a.hands()])
  assert.doesNotMatch(said, /soul_[0-9a-f]{16}/)
})

for (const how of ['exit', 'killed'] as const) {
  // POSIX has no job object: a tetherd killed with SIGKILL leaves the serve behind there.
  test(`no child outlives a tetherd that is gone (${how})`, { skip: how === 'killed' && process.platform !== 'win32' }, async () => {
    const k = setup()
    const dir = k.project('a')
    const parent = spawn(process.execPath, [join(FAKES, 'crash-parent.ts'), k.agentDir, dir, how === 'exit' ? 'exit' : 'wait'], { stdio: ['ignore', 'pipe', 'inherit'] })
    const gone = new Promise((r) => parent.on('exit', r))
    await new Promise((r) => parent.stdout.once('data', r))
    const pids = [k.calls('serve')[0]!.pid, lines(join(dir, 'hands.jsonl'))[0]!.pid] as number[]
    if (how === 'killed') parent.kill()
    await gone
    await until('the children are gone', () => !pids.some(alive))
  })
}

test('a line without end is not kept, and the next one is read', () => {
  const l = new BoundedLines(10)
  assert.deepEqual(l.push('one\r\ntw'), ['one'])
  assert.deepEqual(l.push('o\n'), ['two'])
  assert.deepEqual(l.push('x'.repeat(11)), [])
  assert.deepEqual(l.push('x'.repeat(11)), [])
  assert.deepEqual(l.push('tail\nok\n'), ['ok'])
})
