// The Direto's service (extensions/for-agents/daemon/direct.ts): fakes for the door, a fake conductor in the registry, a real
// transcript file in a temp folder and a watcher the test fires by hand. No tetherd, no pipe.
//   - the transcript is located by the engine's adapter and read by the parser of its FORMAT (claude-like, codex, else degraded)
//   - one watcher per OPEN Direto, ref-counted by readers per connection, gone with the last reader, the connection or the slot
//   - on growth only the new bytes are read and sent as `direct.events`
//   - `send` never types over the person (`with-user`), `answer` with no card is `no-request`
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import { toDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { conductorRegistry, type Conductor, type Detected } from '../../extensions/for-agents/conductor-api.ts'
import { answersFromAfar } from '../../extensions/for-agents/daemon/afar-answer.ts'
import { DIRECT_EVENT, DirectService, directFilesDir, registerDirect, type DirectApi, type FileWatch } from '../../extensions/for-agents/daemon/direct.ts'
import { encodeProjectDir } from '../../src/agents/claude-like.ts'
import { claudeAdapter } from '../../src/agents/claude.ts'
import { codexAdapter } from '../../src/agents/codex.ts'
import { POS_PER_LINE, readDirectTail } from '../../src/agents/direct-log.ts'
import type { TranscriptRef } from '../../src/agents/types.ts'
import type { Binding } from '../../src/core/event.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'

const SLOT = 'd1r3c7a1'
const SESSION = '11111111-2222-4333-8444-555555555555'
const KIND = 'directfake'

const userLine = (n: number, text: string): string =>
  JSON.stringify({ type: 'user', uuid: `u-${n}`, timestamp: `2026-12-13T10:00:${String(n).padStart(2, '0')}.000Z`, message: { role: 'user', content: text } }) + '\n'
const agentLine = (n: number, text: string): string =>
  JSON.stringify({ type: 'assistant', uuid: `a-${n}`, timestamp: `2026-12-13T10:01:${String(n).padStart(2, '0')}.000Z`, message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n'

describe('the Direto service', () => {
  const root = mkdtempSync(join(tmpdir(), 'tether-direct-'))
  const file = join(root, 'transcript.jsonl')
  const emitted: { name: string; payload: any }[] = []
  const written: { data: unknown; mark?: unknown }[] = []
  const logs: string[] = []
  let slot: SlotState
  let free = true
  let quiet = true
  let seen: Detected = { state: 'idle' }
  let ref: TranscriptRef | undefined
  let locates = 0
  const watchers = new Map<string, { fire(): void; disposed: boolean }>()
  let service: DirectService
  let unregister: { dispose(): void } | undefined
  const claims: boolean[] = []

  const watch: FileWatch = (f, onChange) => {
    const w = { fire: onChange, disposed: false }
    watchers.set(f, w)
    return toDisposable(() => { w.disposed = true })
  }
  const live = (): number => [...watchers.values()].filter((w) => !w.disposed).length

  const fake: Conductor = {
    id: 'directfake',
    match: (t) => (t.slot?.kind === KIND ? 10 : undefined),
    capabilities: [],
    detect: async () => seen,
    send: async (ctx, text) => { await ctx.write([{ data: text }, { data: '\r', waitMs: 1 }]); return { value: undefined, proven: true } },
    answer: async (ctx, choice) => { await ctx.write([{ data: choice }]); return { value: undefined, proven: true } },
  }

  const api = {
    slots: {
      get: (id: string) => (id === SLOT ? slot : undefined),
      userFree: () => free,
      awake: async () => slot,
      write: async (_id: string, data: string, mark?: unknown) => { written.push({ data, ...(mark ? { mark } : {}) }) },
      keys: async (_id: string, keys: unknown, mark?: unknown) => { written.push({ data: keys, ...(mark ? { mark } : {}) }) },
      readScreen: () => ({ data: '', end: 0, cols: 80, rows: 24 }),
      onOutput: () => toDisposable(() => {}),
    },
    desks: { map: () => undefined },
    delivery: { claim: () => ({ release: (typed: boolean) => { claims.push(typed) } }), quiet: () => quiet },
    agents: { get: () => undefined },
    profiles: { get: () => undefined },
    io: { stat: async (p: string) => { const s = statSync(p); return { size: s.size, mtimeMs: s.mtimeMs, isFile: true, isDirectory: false } } },
    home: root,
    log: (m: string) => { logs.push(m) },
  } as unknown as DirectApi

  const fresh = (): void => {
    service?.dispose()
    emitted.length = 0; written.length = 0; claims.length = 0; watchers.clear()
    service = new DirectService(api, {
      emit: (name, payload) => { emitted.push({ name, payload }) },
      watch,
      readers: { read: async () => ({ screen: [], history: [], cols: 80, rows: 24, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 },
      locate: async () => { locates++; return ref },
    })
  }

  before(() => { unregister = conductorRegistry.register(fake) })
  after(() => { service?.dispose(); unregister?.dispose(); rmSync(root, { recursive: true, force: true }) })
  beforeEach(() => {
    writeFileSync(file, userLine(1, 'primeira pergunta') + agentLine(1, 'primeira resposta'))
    slot = { slotId: SLOT, kind: KIND, status: 'running', turn: 'idle', cwd: root, binding: { slotId: SLOT, agent: KIND, sessionId: SESSION, cwd: root, since: '', confirmed: true } } as unknown as SlotState
    free = true; quiet = true; seen = { state: 'idle' }
    ref = { file, format: 'claude' }
    locates = 0
    fresh()
  })

  test('the adapters say where the transcript is and in which format; the parser follows the format', async () => {
    const claudeDir = join(root, 'claude-cfg')
    const cwd = join(root, 'proj')
    const tFile = join(claudeDir, 'projects', encodeProjectDir(cwd), `${SESSION}.jsonl`)
    mkdirSync(join(claudeDir, 'projects', encodeProjectDir(cwd)), { recursive: true })
    writeFileSync(tFile, userLine(1, 'oi'))
    const binding: Binding = { slotId: SLOT, agent: 'claude', sessionId: SESSION, cwd, since: '', confirmed: true, ended: false }
    assert.deepEqual(await claudeAdapter.transcript!(binding, { env: { CLAUDE_CONFIG_DIR: claudeDir } }), { file: tFile, format: 'claude' })
    const codexHome = join(root, 'codex-home')
    const day = join(codexHome, 'sessions', '2026', '12', '13')
    mkdirSync(day, { recursive: true })
    const rollout = join(day, `rollout-2026-12-13T10-00-00-${SESSION}.jsonl`)
    writeFileSync(rollout, '')
    assert.deepEqual(await codexAdapter.transcript!({ ...binding, agent: 'codex' }, { env: { CODEX_HOME: codexHome } }), { file: rollout, format: 'codex' })
    assert.equal(await claudeAdapter.transcript!({ ...binding, sessionId: '99999999-2222-4333-8444-555555555555' }, { env: { CLAUDE_CONFIG_DIR: claudeDir } }), undefined)

    // The service, through the adapter of the slot's engine (no `locate` seam): claude-like reads, an unknown format is degraded.
    const viaAdapter = (format: string): DirectService => new DirectService({ ...api, agents: { get: () => ({ adapter: { transcript: async () => ({ file, format }) } }) } } as unknown as DirectApi, { emit: () => {}, watch })
    const page = await viaAdapter('claude').read(SLOT)
    assert.deepEqual(page.events.map((e) => [e.kind, e.text]), [['me', 'primeira pergunta'], ['agent', 'primeira resposta']])
    assert.equal(page.degraded, false)
    const other = await viaAdapter('soulfmt').read(SLOT)
    assert.deepEqual(other, { events: [], cursor: null, degraded: true })
    const none = new DirectService({ ...api, agents: { get: () => ({ adapter: {} }) } } as unknown as DirectApi, { emit: () => {}, watch })
    assert.deepEqual(await none.read(SLOT), { events: [], cursor: null, degraded: true }, 'an engine with no transcript: degraded')
    const shell = new DirectService({ ...api, slots: { ...api.slots, get: () => ({ ...slot, kind: 'shell' }) } } as unknown as DirectApi, { emit: () => {}, watch })
    assert.equal((await shell.read(SLOT)).degraded, true, 'a shell: degraded')
    const opened = await viaAdapter('soulfmt').openFor(SLOT, 1)
    assert.equal(opened.degraded, true)
    assert.equal(live(), 0, 'a degraded Direto watches nothing')
  })

  test('one watcher per open Direto, ref-counted by readers; the last reader, the connection or the slot closes it', async () => {
    assert.equal(live(), 0, 'nobody reads: no watcher')
    assert.deepEqual(await service.openFor(SLOT, 1), { readers: 1, degraded: false, found: true })
    assert.deepEqual(await service.openFor(SLOT, 1), { readers: 2, degraded: false, found: true })
    assert.deepEqual(await service.openFor(SLOT, 2), { readers: 3, degraded: false, found: true })
    assert.equal(live(), 1, 'one watcher for three readers')
    assert.equal(locates, 1, 'located once')
    assert.deepEqual(service.closeFor(SLOT, 1), { readers: 2 })
    assert.deepEqual(service.closeFor(SLOT, 1), { readers: 1 })
    assert.equal(live(), 1)
    service.connClosed(2)
    assert.equal(live(), 0, 'the connection of the last reader closed')
    assert.deepEqual(service.size, { open: 0, watchers: 0 })

    await service.openFor(SLOT, 3)
    assert.equal(live(), 1)
    slot = { ...slot, status: 'exited' } as SlotState
    service.stateChanged(slot)
    assert.equal(live(), 0, 'a stopped slot keeps no watcher')
    slot = { ...slot, status: 'running' } as SlotState
    service.stateChanged(slot)
    assert.equal(live(), 1, 'back when it runs again')
    service.slotRemoved(SLOT)
    assert.equal(live(), 0, 'the slot was forgotten')
    assert.deepEqual(service.size, { open: 0, watchers: 0 })
  })

  test('on growth only the new bytes are read and sent; a line still being written waits', async () => {
    await service.openFor(SLOT, 1)
    await service.idle()
    assert.equal(emitted.filter((e) => e.name === DIRECT_EVENT.events).length, 0, 'what was there at open is the page, not the feed')
    appendFileSync(file, userLine(2, 'segunda pergunta'))
    appendFileSync(file, agentLine(2, 'segunda').slice(0, 30))
    watchers.get(file)!.fire()
    await service.idle()
    let evs = emitted.filter((e) => e.name === DIRECT_EVENT.events)
    assert.equal(evs.length, 1)
    assert.deepEqual(evs[0]!.payload.slot, SLOT)
    assert.deepEqual(evs[0]!.payload.events.map((e: { kind: string; text: string }) => [e.kind, e.text]), [['me', 'segunda pergunta']])
    appendFileSync(file, agentLine(2, 'segunda').slice(30))
    watchers.get(file)!.fire()
    watchers.get(file)!.fire()
    await service.idle()
    evs = emitted.filter((e) => e.name === DIRECT_EVENT.events)
    assert.equal(evs.length, 2, 'two fires in a row read once more, not twice')
    assert.deepEqual(evs[1]!.payload.events.map((e: { kind: string; text: string }) => [e.kind, e.text]), [['agent', 'segunda']])
    // The feed and the page give each event the same place (`pos`), under the page's epoch.
    const page1 = await service.read(SLOT)
    assert.match(page1.epoch ?? '', /^[0-9a-f]{16}$/)
    const fed = evs.flatMap((e) => e.payload.events as { id: string; pos: number }[]).map((e) => [e.id, e.pos])
    assert.deepEqual(page1.events.slice(-2).map((e) => [e.id, e.pos]), fed)
    assert.deepEqual((await service.read(SLOT, String(Math.floor(page1.events.at(-1)!.pos / POS_PER_LINE)))).events.map((e) => e.pos), page1.events.slice(0, -1).map((e) => e.pos), 'the line of a pos is the cursor of what is older')

    // A new session (/clear): the transcript is located again and the face is told to read the page again.
    const file2 = join(root, 'transcript2.jsonl')
    writeFileSync(file2, userLine(9, 'outra sessão'))
    ref = { file: file2, format: 'claude' }
    slot = { ...slot, binding: { ...slot.binding!, sessionId: '22222222-2222-4333-8444-555555555555' } } as SlotState
    service.stateChanged(slot)
    await service.idle()
    assert.deepEqual(emitted.filter((e) => e.name === DIRECT_EVENT.reset).map((e) => e.payload), [{ slot: SLOT, degraded: false }])
    const page2 = await service.read(SLOT)
    assert.match(page2.epoch ?? '', /^[0-9a-f]{16}$/)
    assert.notEqual(page2.epoch, page1.epoch, 'another file, another epoch: the pos of the old one mean nothing here')
    assert.equal(page2.events[0]!.pos, 0, 'the offsets restart')
    assert.equal(watchers.get(file)!.disposed, true, 'the old file is no longer watched')
    assert.equal(live(), 1)
  })

  test('the card is sent when it changes, on the slot state and on growth, with no timer', async () => {
    await service.openFor(SLOT, 1)
    await service.idle()
    assert.deepEqual(emitted.filter((e) => e.name === DIRECT_EVENT.card).map((e) => e.payload.card.state), ['idle'])
    seen = { state: 'permission', card: { title: 'Bash', text: 'rm x', options: [{ id: 'yes', label: 'Sim' }] } }
    slot = { ...slot, turn: 'busy' } as SlotState
    service.stateChanged(slot)
    await service.idle()
    service.stateChanged(slot)
    await service.idle()
    assert.deepEqual(emitted.filter((e) => e.name === DIRECT_EVENT.card).map((e) => e.payload.card.state), ['idle', 'permission'], 'once per change')
    const { id, ...card } = await service.card(SLOT)
    assert.deepEqual(card, seen)
    assert.match(id!, /^[0-9a-f]{8}-1$/, 'a question has a name')
  })

  test('send types through the conductor, and never over the person: with-user, nothing typed', async () => {
    assert.deepEqual(await service.send(SLOT, 'olá'), { ok: true, proven: true })
    assert.deepEqual(written.map((w) => w.data), ['olá', '\r'])
    assert.deepEqual(claims, [true], 'the delivery window was claimed and released')
    written.length = 0
    free = false
    assert.deepEqual(await service.send(SLOT, 'olá'), { ok: false, reason: 'with-user' })
    assert.deepEqual(written, [])
    free = true
    quiet = false
    assert.deepEqual(await service.send(SLOT, 'olá'), { ok: false, reason: 'busy' }, 'the tether is typing into the box')
    assert.deepEqual(written, [])
    await assert.rejects(service.send(SLOT, '  '), /text/)
    await assert.rejects(service.send('ffffffff', 'x'), (e: { code?: string }) => e.code === 'unknown-slot')
  })

  test('send with files: copied into the Direto\'s folder, their paths typed after the text in the anexos: line', async () => {
    const src = join(root, 'print.png')
    writeFileSync(src, 'png')
    const r = await service.send(SLOT, 'olha [imagem 1]', [{ path: src, name: 'Captura de tela.png' }])
    assert.deepEqual(r, { ok: true, proven: true })
    const copy = join(directFilesDir(root, SLOT), 'Captura de tela.png')
    assert.equal(readFileSync(copy, 'utf8'), 'png', 'the copy lives in <home>/direct/<slot>/files')
    assert.deepEqual(written.map((w) => w.data), [`olha [imagem 1]\nanexos:\n[imagem 1] ${copy}`, '\r'])
    written.length = 0
    assert.deepEqual(await service.send(SLOT, '', [{ path: src, name: 'b.png' }]), { ok: true, proven: true }, 'files alone are a speech')
    assert.match(String(written[0]?.data), /^anexos:\n\[imagem 1\] .*b\.png$/)
    written.length = 0
    writeFileSync(join(root, '.env'), 'X=1')
    assert.deepEqual(await service.send(SLOT, 'segredo', [{ path: join(root, '.env') }]), { ok: false, reason: 'secret-file', file: '.env' })
    assert.deepEqual(written, [], 'a refused file types nothing')
    quiet = false
    assert.deepEqual(await service.send(SLOT, 'x', [{ path: src, name: 'c.png' }]), { ok: false, reason: 'busy' })
    assert.equal(existsSync(join(directFilesDir(root, SLOT), 'c.png')), false, 'busy: nothing copied')
    assert.equal(directFilesDir('H', 'a:b'), join('H', 'direct', 'a_b', 'files'), 'a slot id is a safe folder')
  })

  test('answer reads the screen now: no card is no-request; a card is answered as an answer', async () => {
    assert.deepEqual(await service.answer(SLOT, 'yes'), { ok: false, reason: 'no-id' })
    assert.deepEqual(await service.answer(SLOT, 'yes', '00000000-1'), { ok: false, reason: 'no-request' })
    assert.deepEqual(written, [])
    seen = { state: 'permission', card: { title: 'Bash', text: 'rm x', options: [{ id: 'yes', label: 'Sim' }] } }
    const { id } = await service.card(SLOT)
    assert.deepEqual(await service.answer(SLOT, 'yes', id), { ok: true, card: 'Sim', proven: true })
    assert.deepEqual(written, [{ data: 'yes', mark: { answer: true } }])
    free = false
    assert.deepEqual(await service.answer(SLOT, 'yes', id), { ok: false, reason: 'with-user' })
    await assert.rejects(service.answer(SLOT, 'talvez'), /choice/)
  })

  test('from afar an answer gives this once and nothing beyond it, and a command is not sent; at the app both go', async () => {
    const handlers = new Map<string, (a: unknown, ctx: { client: string; conn: number }) => any>()
    const none = toDisposable(() => {})
    const wired = registerDirect({
      ...api, slots: { ...(api as any).slots, onState: () => none }, onSlot: () => none, events: { emit: () => {} },
      requests: { handle: (name: string, h: any) => { handlers.set(name, h); return none }, onConnClosed: () => none },
    } as never, { watch, readers: { read: async () => ({ screen: [], history: [], cols: 80, rows: 24, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 } })
    const ask = (client: string, name: string, args: Record<string, unknown>): Promise<any> => Promise.resolve(handlers.get(name)!({ slot: SLOT, ...args }, { client, conn: 1 }))
    try {
      const options = [{ id: 'yes', label: 'Yes' }, { id: 'session', label: 'Yes, and switch to accept edits' }, { id: '3', label: 'Yes, and use auto mode' }, { id: 'no', label: 'No' }]
      const draw = async (n: number): Promise<string> => {
        seen = { state: 'permission', card: { title: 'Bash', text: `rm ${n}`, options } }
        return (await ask('remote', 'direct.card', {})).id
      }
      for (const choice of ['session', 'always', '3', '9']) assert.deepEqual(await ask('remote', 'direct.answer', { choice, id: await draw(1) }), { ok: false, reason: 'at-pc' }, choice)
      assert.deepEqual(written, [], 'nothing was typed')
      assert.equal((await ask('remote', 'direct.answer', { choice: 'yes', id: await draw(1) })).ok, true)
      assert.equal((await ask('remote', 'direct.answer', { choice: 'no', id: await draw(2) })).ok, true)
      assert.equal((await ask('app', 'direct.answer', { choice: 'session', id: await draw(3) })).ok, true)
      assert.deepEqual(written.map((w) => w.data), ['yes', 'no', 'session'])

      seen = { state: 'idle' }
      written.length = 0
      for (const text of ['/permissions', '  !dir', '\n\n/model opus', '\u200b/clear', '\uff0fclear', ' \uff01dir']) assert.deepEqual(await ask('remote', 'direct.send', { text }), { ok: false, reason: 'command-at-pc' }, JSON.stringify(text))
      assert.deepEqual(written, [])
      assert.equal((await ask('remote', 'direct.send', { text: 'a\u007f/clear' })).ok, true)
      assert.equal(written[0]!.data, 'a/clear', 'a control character erases nothing')
      assert.equal((await ask('remote', 'direct.send', { text: 'veja\n/tmp e avise!' })).ok, true)
      assert.equal((await ask('app', 'direct.send', { text: '/clear' })).ok, true)
      slot = { ...slot, kind: 'shell' } as SlotState
      assert.deepEqual(await ask('remote', 'direct.send', { text: 'dir' }), { ok: false, reason: 'command-at-pc' }, 'at a shell every line is a command')
    } finally {
      wired.service.dispose()
    }
  })

  test('from afar no text falls on a question no conductor reads: the engine waits, or nobody can tell', async () => {
    const plain: Conductor = { id: 'plainfake', match: (t) => (t.slot?.kind === 'plainfake' ? 1 : undefined), capabilities: [], send: fake.send! }
    const registered = conductorRegistry.register(plain)
    let attention: { idle: boolean; bel: boolean } | undefined = { idle: false, bel: false }
    let onAwake = (): void => {}
    const s = new DirectService({
      ...api, agents: { get: () => (attention ? { attention } : undefined) }, slots: { ...(api as any).slots, awake: async () => { onAwake(); return slot } },
    } as unknown as DirectApi, { emit: () => {}, watch, readers: { read: async () => ({ screen: [], history: [], cols: 80, rows: 24, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 } })
    const now = (over: Partial<SlotState>): void => { slot = { ...slot, turn: undefined, attention: undefined, attentionFor: undefined, restarting: undefined, ...over } as SlotState; s.stateChanged(slot) }
    const refused = { ok: false, reason: 'waits-at-pc' }
    const afar = (): Promise<unknown> => s.send(SLOT, 'sim', [], true)
    const goes = { ok: true, proven: true }
    try {
      now({ kind: 'plainfake' })
      assert.deepEqual(await afar(), refused, 'it reported nothing in this run: a first screen may be asking')
      now({ turn: 'busy' })
      assert.deepEqual(await afar(), goes, 'working')
      now({ attention: 'done' })
      assert.deepEqual(await afar(), goes, 'free')
      now({ turn: 'busy' })
      now({ turn: 'busy', attention: 'waiting' })
      written.length = 0
      assert.deepEqual(await afar(), refused, 'waiting')
      now({ turn: 'busy' })
      assert.deepEqual(await afar(), refused, 'typing in the pane took the mark away, not the question')
      assert.deepEqual(written, [])
      assert.deepEqual(await s.send(SLOT, 'sim'), goes, 'at the app the text goes as before')
      now({})
      assert.deepEqual(await afar(), goes, 'the turn ended')
      now({ turn: 'busy', attentionFor: { slotId: 'owner', value: 'waiting' } })
      assert.deepEqual(await afar(), refused, 'the wait went to the owner of the pane')
      now({})
      onAwake = () => { now({ turn: 'busy', attention: 'waiting' }) }
      assert.deepEqual(await afar(), refused, 'it asked while the text was on its way')
      onAwake = () => {}
      now({ restarting: true })
      now({})
      assert.deepEqual(await afar(), refused, 'another run: nothing reported yet')
      now({ turn: 'busy' })
      for (const a of [{ idle: true, bel: true }, undefined]) {
        attention = a
        assert.deepEqual(await afar(), refused, 'a turn guessed from the screen tells no question from a free prompt')
      }
    } finally {
      s.dispose()
      registered.dispose()
    }
  })

  test('from afar nothing is typed over a card or a screen the conductor does not know, and no Enter follows when one opens after the text', async () => {
    const card: Detected = { state: 'permission', card: { title: 'Bash', text: 'rm', options: [{ id: 'yes', label: 'Yes' }] } }
    let after: Detected | undefined
    const s = new DirectService({
      ...api, slots: { ...(api as any).slots, write: async (_id: string, data: string) => { written.push({ data }); if (after) seen = after } },
    } as unknown as DirectApi, { emit: () => {}, watch, readers: { read: async () => ({ screen: [], history: [], cols: 80, rows: 24, end: 0 }), since: () => undefined, drop: () => {}, dispose: () => {}, size: 0 } })
    const typed = (): unknown[] => written.splice(0).map((w) => w.data)
    try {
      for (const now of [card, { state: 'unknown' } as Detected]) {
        after = undefined
        seen = now
        assert.deepEqual(await s.send(SLOT, 'sim', [], true), { ok: false, reason: 'waits-at-pc' }, now.state)
        assert.deepEqual(typed(), [])
        assert.equal((await s.send(SLOT, 'sim')).ok, true, 'at the app it is the conductor alone that decides')
        assert.deepEqual(typed(), ['sim', '\r'])
        seen = { state: 'idle' }
        after = now
        assert.deepEqual(await s.send(SLOT, 'sim', [], true), { ok: false, reason: 'left-at-pc' }, `${now.state} after the text`)
        assert.deepEqual(typed(), ['sim'], 'no Enter, and no key to clear the box')
      }
      // An unknown screen that is only the box grown with this very text takes the Enter; before the text it is asked of nobody.
      const asked: string[] = []
      fake.holds = async (_ctx, text) => { asked.push(text); return text === 'um\ndois' }
      seen = { state: 'unknown' }
      after = undefined
      assert.deepEqual(await s.send(SLOT, 'um\ndois', [], true), { ok: false, reason: 'waits-at-pc' })
      assert.deepEqual([asked, typed()], [[], []])
      for (const [text, now, ok] of [['um\ndois', { state: 'unknown' }, true], ['outro', { state: 'unknown' }, false], ['um\ndois', card, false]] as [string, Detected, boolean][]) {
        seen = { state: 'idle' }
        after = now
        assert.equal((await s.send(SLOT, text, [], true)).ok, ok, `${text} ${now.state}`)
        assert.deepEqual(typed(), ok ? [text, '\r'] : [text])
      }
      assert.deepEqual(asked, ['um\ndois', 'outro'], 'never of a card')
      after = undefined
      seen = { state: 'busy' }
      assert.equal((await s.send(SLOT, 'sim', [], true)).ok, true)
      assert.deepEqual(typed(), ['sim', '\r'])
    } finally {
      delete fake.holds
      s.dispose()
    }
  })

  test('what an option gives is read by its label, for every engine; what is not known is refused', () => {
    const allowed = (state: 'permission' | 'question' | 'dialog', label: string, more: { title?: string; text?: string; id?: string } = {}): boolean =>
      answersFromAfar({ state, card: { title: more.title ?? 't', text: more.text ?? '', options: [{ id: more.id ?? '1', label }] } }, more.id ?? '1')
    for (const l of ['Yes', 'Yes, proceed (y)', 'Allow', 'Allow   Run the tool and continue', 'Yes, just this once', 'No', 'No, and tell Codex what to do differently (esc)']) assert.equal(allowed('permission', l), true, l)
    for (const l of [
      'Yes, and don’t ask again for: npm', "Yes, and don't ask again this session (p)", 'Yes, allow all edits during this session (shift+tab)', 'Yes, auto-accept edits', 'Yes, and bypass permissions',
      'Yes, and use auto mode', 'Yes, and always allow access', 'Allow for this session   Remember it', 'Always allow', 'Yes, something new',
    ]) for (const id of ['1', 'yes']) assert.equal(allowed('permission', l, { id }), false, `${l} (${id})`)
    for (const l of ['Yes, manually approve edits', 'Tell Claude what to change', 'No, keep planning']) assert.equal(allowed('dialog', l), true, l)
    for (const l of ['Yes, auto-accept edits', 'Yes, and bypass permissions', 'Yes, I trust this folder', 'Yes, I accept', 'Use this MCP server', 'Yes, switch to Opus']) assert.equal(allowed('dialog', l), false, l)
    assert.equal(allowed('dialog', 'Yes, switch to Opus', { title: 'Switch model?' }), true)
    // A question that is not the agent's form may be a permission read as one: only what gives this once.
    for (const l of ['Yes', 'Allow once', 'No, thanks']) assert.equal(allowed('question', l), true, l)
    for (const l of ['Azul', 'Yes, the blue one', 'Submit answers', 'Always allow', 'Run it without asking']) {
      assert.equal(allowed('question', l), false, l)
      assert.equal(allowed('question', l, { text: 'Ask · Policy\nWhat?' }), true, `${l} (the form)`)
      assert.equal(answersFromAfar({ state: 'question', card: { title: 't', text: '', options: [{ id: '1', label: l }], ask: { id: 'a1', questions: [] } } }, '1'), true, `${l} (its hook gave the questions)`)
    }
    assert.equal(allowed('question', 'Always allow', { text: 'Ask · Policy\nWhat should the app do?' }), true, 'an answer of the form gives nothing')
    // The first option with the id is the one the conductors pick.
    assert.equal(answersFromAfar({ state: 'permission', card: { title: 't', text: '', options: [{ id: 'yes', label: 'Yes, and don’t ask again for: npm' }, { id: 'yes', label: 'Yes' }] } }, 'yes'), false)
  })

  test('the tail reader: whole lines only, a cut file resets, an oversized line is skipped across calls', async () => {
    const f = join(root, 'tail.jsonl')
    writeFileSync(f, userLine(1, 'um'))
    const start = statSync(f).size
    appendFileSync(f, userLine(2, 'dois') + userLine(3, 'tr'))
    const cut = statSync(f).size - 3
    writeFileSync(f, (await import('node:fs')).readFileSync(f).subarray(0, cut))
    const a = await readDirectTail(f, 'claude', start)
    assert.deepEqual(a.events.map((e) => e.text), ['dois'])
    assert.equal(a.offset, start + userLine(2, 'dois').length)
    const shrunk = await readDirectTail(f, 'claude', cut + 100)
    assert.equal(shrunk.reset, true)
    assert.equal(shrunk.offset, cut)
    const big = join(root, 'big.jsonl')
    writeFileSync(big, 'x'.repeat(500))
    const b1 = await readDirectTail(big, 'claude', 0, { maxLine: 100, chunk: 64, scanBudget: 200 })
    assert.equal(b1.skipping, true)
    appendFileSync(big, 'y'.repeat(50) + '\n' + userLine(4, 'quatro'))
    let t = b1
    for (let i = 0; i < 10 && (t.offset < statSync(big).size); i++) t = await readDirectTail(big, 'claude', t.offset, { skipping: t.skipping, maxLine: 100, chunk: 64, scanBudget: 200 })
    const all = await readDirectTail(big, 'claude', b1.offset, { skipping: true, maxLine: 100, chunk: 64 })
    assert.deepEqual(all.events.map((e) => e.text), ['quatro'])
    assert.equal(t.offset, statSync(big).size)
    assert.deepEqual(await readDirectTail(f, 'nope', 0), { events: [], offset: 0, skipping: false, degraded: true })
  })
})
