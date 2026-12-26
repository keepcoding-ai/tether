// The opening of a pane (tether for agents): `agents open` with a brief, from the launch to the prompt. The extension's own `wire`
// over a real DoorHost (its delivery, its queue, its beings) and a fake slot port, the real Claude and terminal conductors reading
// a screen the test draws, and a fake clock for the opening: 120 s pass in an instant, the delivery's own settles are real.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { DisposableStore } from '../../app/shared/vscode-lifecycle.ts'
import { claudeConductor } from '../../extensions/conductor-claude/conductor.ts'
import { terminalConductor } from '../../extensions/conductor-terminal/conductor.ts'
import { conductorRegistry } from '../../extensions/for-agents/conductor-api.ts'
import { wire, type ForAgentsDaemon } from '../../extensions/for-agents/daemon.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { beingCaller } from '../../src/daemon/beings/caller.ts'
import type { BeingEvent } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotCreateInput, SlotPort } from '../../src/daemon/door/port.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/door/types.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const COLS = 100
const RULE = '─'.repeat(COLS)
const MCP = (at = 2): string[] => [
  RULE,
  '  New MCP server found in this project: shadcn', '',
  '  MCP servers may execute code or access system resources. All tool calls require approval.',
  '  Learn more in the MCP documentation.', '',
  ...['Use this MCP server', 'Use this and all future MCP servers in this project', 'Continue without using this MCP server'].map((o, i) => `${i === at ? '  ❯ ' : '    '}${o}`), '',
  '  enter to confirm · esc to reject',
]
const PROMPT = [' Claude Code v2.1.360', '', RULE, '❯ ', RULE, '  ? for shortcuts']

/** Time that passes only when the test says: `advance` wakes the sleepers in order and lets each go back to sleep or end. */
class Clock {
  t = 1_000_000
  sleeps = 0
  private waiting: { at: number; go: () => void }[] = []
  now = (): number => this.t
  sleep = (ms: number): Promise<void> => new Promise((go) => { this.sleeps++; this.waiting.push({ at: this.t + ms, go }) })
  get size(): number { return this.waiting.length }
  async asleep(): Promise<boolean> {
    for (const until = Date.now() + 400; Date.now() < until;) { if (this.waiting.length > 0) return true; await new Promise((r) => setImmediate(r)) }
    return false
  }
  async advance(ms: number): Promise<void> {
    const end = this.t + ms
    while (await this.asleep()) {
      this.waiting.sort((a, b) => a.at - b.at)
      if (this.waiting[0]!.at > end) break
      const next = this.waiting.shift()!
      this.t = next.at
      next.go()
      await new Promise((r) => setImmediate(r))
    }
    this.t = end
  }
}

async function until(what: string, ok: () => boolean, ms = 6000): Promise<void> {
  for (let i = 0; i < ms / 10; i++) { if (ok()) return; await sleep(10) }
  assert.fail(`não aconteceu: ${what}`)
}
const paneOf = (r: VerbResult): string => { assert.equal(r.isError, undefined, r.text); return (r.data as { pane: string }).pane }
const codeOf = (r: VerbResult): unknown => (r.data as { error?: string } | undefined)?.error

describe('for-agents: the opening of a pane', () => {
  let home: string
  let door: DoorHost
  let forAgents: ForAgentsDaemon
  let own: DisposableStore
  let api: TetherDaemon
  let clock: Clock
  let map: DeskMap
  let mapSeq: number
  let ana: VerbCaller
  let screen: string[]
  let typed: { id: string; data: string }[]
  let pushed: BeingEvent[]
  const metas = new Map<string, SlotMeta>()
  const live = new Map<string, Partial<SlotState>>()

  const stateOf = (slotId: string): SlotState | undefined => {
    const meta = metas.get(slotId)
    if (!meta) return undefined
    const state = { slotId, kind: meta.agent, name: meta.name, cwd: meta.cwd, status: 'running', ...(meta.held ? { held: meta.held } : {}), ...live.get(slotId) } as SlotState
    door.decorate(meta, state)
    return state
  }
  const addSlot = async (slotId: string, kind: string, desk: string, extra: Partial<SlotMeta> = {}): Promise<void> => {
    metas.set(slotId, { slotId, agent: kind, cwd: home, name: slotId, ...extra } as SlotMeta)
    map = { ...map, desks: map.desks.map((d) => (d.id === desk ? { ...d, panes: [...d.panes, { id: slotId, type: 'terminal' }] } : d)) }
    await door.desks.handleMap({ t: 'desk-map', id: ++mapSeq, map }, { client: 'app' })
    await door.objects.handleDeskMap(map)
  }
  const run = (caller: VerbCaller, verb: string, args: Record<string, unknown>): Promise<VerbResult> => door.verbs.run(door.verbs.find('agents', verb)!, caller, args) as Promise<VerbResult>
  const open = async (over: Record<string, unknown> = {}, caller = ana): Promise<string> => {
    const pane = paneOf(await run(caller, 'open', { kind: 'claude', cwd: home, desk: 'p1', name: 'obreira', brief: 'faça a tarefa', ...over }))
    await forAgents.idle()
    return pane
  }
  const typedIn = (pane: string): string => typed.filter((w) => w.id === pane).map((w) => w.data).join('')
  const end = (pane: string): void => { live.set(pane, { status: 'exited' }); door.stateChanged(stateOf(pane)!) }

  beforeEach(async () => {
    home = tempHome()
    metas.clear(); live.clear()
    screen = []; typed = []; pushed = []; mapSeq = 0
    clock = new Clock()
    map = { desks: [{ id: 'p1', name: 'Pessoa', kind: 'queue', panes: [] }], drawer: [], onScreen: 'p1' } as DeskMap
    own = new DisposableStore()
    // A settle of the test before may still end: what it writes is not this one's.
    const out = typed
    door = new DoorHost({ log: () => {}, ask: true, beings: true })
    let n = 0
    door.attach({
      home, stateOf,
      list: () => [...metas.keys()].map((id) => stateOf(id)!),
      meta: (id: string) => metas.get(id),
      actingBeing: () => undefined,
      saveMeta: async () => {},
      isAlive: (id: string) => metas.has(id) && live.get(id)?.status === undefined,
      paintedAt: () => 0,
      readScreen: () => ({ data: screen.join('\r\n'), cols: COLS, rows: 30, start: 0, end: 0, reset: true }),
      write: (id: string, data: string) => { out.push({ id, data }) },
      forget: async () => {}, seen: () => {}, signal: () => {},
      broadcastState: (id: string) => { const s = stateOf(id); if (s) door.stateChanged(s) },
      broadcast: () => {},
      create: async (input: SlotCreateInput) => {
        const id = `g${++n}`
        const { paneRequest, ...meta } = input.meta ?? {}
        await addSlot(id, input.kind, paneRequest!.deskId, { ...meta, cwd: input.cwd, name: input.name ?? id } as Partial<SlotMeta>)
        return stateOf(id)!
      },
    } as unknown as SlotPort)
    const { server, registry } = door.beings!
    await registry.ready
    const push = server.push.bind(server)
    server.push = (to, event) => { pushed.push(event); return push(to, event) }
    api = {
      ...door.apiFor('for-agents', own),
      id: 'for-agents', home, log: () => {},
      agents: { get: (kind: string) => (kind === 'claude' ? {} : undefined), nameOf: (id: string) => id },
      profiles: { get: () => undefined, list: () => [], defaultFor: () => undefined },
      settings: { get: () => undefined },
      extensions: { isActive: () => false },
      io: { tryReadText: async () => undefined },
      context: { get: () => undefined, onDidChange: () => own.add({ dispose() {} }) },
      onSlot: () => ({ dispose() {} }),
      onStarted: (l: () => void) => { l(); return { dispose() {} } },
    } as unknown as TetherDaemon
    const wired = wire(api, { openingClock: clock })
    forAgents = wired.forAgents
    for (const d of wired.disposables) own.add(d)
    await door.desks.handleMap({ t: 'desk-map', id: ++mapSeq, map }, { client: 'app' })
    await door.objects.handleDeskMap(map)
    own.add(conductorRegistry.register(terminalConductor))
    own.add(conductorRegistry.register(claudeConductor))
    const { being } = await door.beings!.registry.add('Ana')
    ana = beingCaller({ id: being.id, name: being.name })
    await forAgents.store.giveDesk('p1', ana.slotId)
    await until('the desk received', () => pushed.length === 1)
    pushed = []
  })
  afterEach(async () => {
    own.dispose()
    await clock.advance(10_000)
    await door.closing()
    await door.desks.flush()
    await door.objects.flush()
    await removeHome(home)
  })

  test('a dialog Claude is not known to show: nothing is typed, the opener is told once, the commander answers it at 120 s and the brief goes once', async () => {
    screen = MCP()
    const pane = await open()
    await clock.advance(9_000)
    assert.equal(pushed.length, 0, 'not a question yet')
    await clock.advance(3_000)
    await until('the opener is told', () => pushed.length === 1)
    const told = pushed[0]!
    assert.equal(told.kind, 'request')
    assert.deepEqual(told.target, { kind: 'pane', id: pane })
    assert.equal(told.body, [
      `parou numa pergunta ao abrir · guia ${pane} · mesa Pessoa`,
      '  New MCP server found in this project: shadcn',
      '  MCP servers may execute code or access system resources. All tool calls require approval.',
      '  Learn more in the MCP documentation.',
      '    Use this MCP server',
      '    Use this and all future MCP servers in this project',
      '  ❯ Continue without using this MCP server',
      '  enter to confirm · esc to reject',
      'A tarefa está guardada e vai sozinha quando a pergunta for respondida e o agente ficar pronto. O tether não responde por você.',
      `Ver a tela: agents_read_screen (no terminal: agents read-screen ${pane})`,
      `Responder com teclas: agents_keys (no terminal: agents keys ${pane} down enter)`,
    ].join('\n'))

    await clock.advance(100_000)
    assert.equal(door.delivery.claimed(pane), true, 'still held past the first 90 s')
    assert.equal(typedIn(pane), '', 'not a byte of the tether')
    // The cursor moves: the same question.
    assert.equal(codeOf(await run(ana, 'keys', { guia: pane, keys: ['up'] })), undefined)
    screen = MCP(1)
    await clock.advance(15_000)
    assert.equal(pushed.length, 1, 'told once')

    assert.match((await run(ana, 'read-screen', { guia: pane })).text, /New MCP server found/)
    assert.equal(codeOf(await run(ana, 'keys', { guia: pane, keys: ['down', 'enter'] })), undefined)
    assert.equal(typedIn(pane), '\x1b[A\x1b[B\r', 'only the keys of the commander')
    screen = PROMPT
    await clock.advance(4_000)
    await until('the brief', () => /faça a tarefa/.test(typedIn(pane)), 9000)
    await sleep(100)
    assert.equal(typedIn(pane).split('faça a tarefa').length - 1, 1)
    assert.equal(clock.size, 0, 'no timer is left')
    assert.equal(pushed.length, 1)
  })

  test('while the opening is held a send waits behind the brief, a raw one and a command are refused, a typed character leaves no draft that would hold the brief', async () => {
    screen = MCP()
    const pane = await open()
    await clock.advance(1_000)
    const sent = await run(ana, 'send', { guia: pane, text: 'e depois isto' })
    assert.equal((sent.data as { state: string }).state, 'queued')
    assert.equal(codeOf(await run(ana, 'send', { guia: pane, text: 'cru', raw: true })), 'busy')
    assert.equal(codeOf(await run(ana, 'command', { guia: pane, name: 'clear', return: false })), 'busy')
    assert.equal(typedIn(pane), '')
    assert.equal(codeOf(await run(ana, 'type', { guia: pane, text: '3' })), undefined)
    assert.equal(typedIn(pane), '3')
    screen = PROMPT
    await clock.advance(1_000)
    // The prompt was seen: with the settle still running, one more send keeps its place.
    await run(ana, 'send', { guia: pane, text: 'por fim' })
    await until('the brief', () => /faça a tarefa/.test(typedIn(pane)), 9000)
    live.set(pane, { turn: 'busy' }); door.stateChanged(stateOf(pane)!)
    live.delete(pane)
    await sleep(2_100)
    door.stateChanged(stateOf(pane)!)
    await until('the second', () => /e depois isto/.test(typedIn(pane)))
    assert.ok(!/por fim/.test(typedIn(pane)), 'in order, one at a time')
  })

  test('two questions, one after the other: each told once', async () => {
    screen = MCP()
    const pane = await open()
    await clock.advance(12_000)
    screen = [RULE, '  Outra pergunta do agente?', '  ❯ Sim', '    Não', '', '  enter to confirm · esc to reject']
    await clock.advance(12_000)
    screen = MCP()
    await clock.advance(20_000)
    await until('both told', () => pushed.length >= 2)
    assert.deepEqual(pushed.map((e) => /shadcn/.test(e.body ?? '') ? 'mcp' : 'outra'), ['mcp', 'outra'])
    assert.equal(typedIn(pane), '')
  })

  test('the pane ends with the brief waiting: the opener is told it was not delivered, and it never goes to a later run', async () => {
    screen = MCP()
    const pane = await open()
    await clock.advance(5_000)
    end(pane)
    await clock.advance(1_000)
    await until('the opener is told', () => pushed.length === 1)
    assert.equal(pushed[0]!.body, `tarefa não entregue · guia ${pane} · mesa Pessoa\nA guia obreira terminou antes de o agente ficar pronto, e a tarefa que você passou ao abrir não chegou a ele. Para tentar de novo, abra outra guia com a tarefa.`)
    assert.deepEqual(api.delivery.pending(pane), [])
    assert.equal(clock.size, 0, 'no timer is left')
    live.delete(pane); screen = PROMPT
    door.stateChanged(stateOf(pane)!)
    await sleep(100)
    assert.equal(typedIn(pane), '')
  })

  test('the extension goes away in the middle of an opening: the wait ends and the dialog gets nothing', async () => {
    screen = MCP()
    const pane = await open()
    await clock.advance(1_000)
    own.dispose()
    await clock.advance(1_000)
    await sleep(200)
    assert.equal(clock.size, 0, 'no timer is left')
    assert.equal(typedIn(pane), '')
  })

  test('a pane put to sleep in the middle of its opening keeps the brief', async () => {
    screen = MCP()
    const pane = await open()
    await clock.advance(1_000)
    live.set(pane, { status: 'exited', want: 'asleep' }); door.stateChanged(stateOf(pane)!)
    await clock.advance(20_000)
    assert.equal(pushed.length, 0)
    assert.equal(api.delivery.pending(pane).length, 1)
    live.delete(pane); screen = PROMPT
    await clock.advance(4_000)
    await until('the brief', () => /faça a tarefa/.test(typedIn(pane)))
  })

  test('a slow opening, blank and then still drawing, is no question; past 90 s it is looked at less often, and the brief goes', async () => {
    const pane = await open()
    await clock.advance(60_000)
    const before = clock.sleeps
    await clock.advance(29_000)
    const early = clock.sleeps - before
    for (let i = 0; i < 6; i++) { screen = [`  Carregando ${i}`]; await clock.advance(6_000) }
    const late = clock.sleeps
    screen = []
    await clock.advance(29_000)
    assert.ok(clock.sleeps - late < early / 5, `${clock.sleeps - late} olhadas contra ${early}`)
    assert.deepEqual(pushed, [])
    assert.equal(typedIn(pane), '')
    screen = PROMPT
    await clock.advance(4_000)
    await until('the brief', () => /faça a tarefa/.test(typedIn(pane)))
    assert.deepEqual(pushed, [])
  })

  test('the ordinary opening: the prompt is there, the brief goes, nobody is told; the answer of `open` keeps its shape', async () => {
    screen = PROMPT
    const r = await run(ana, 'open', { kind: 'claude', cwd: home, desk: 'p1', name: 'obreira', brief: 'faça a tarefa' })
    const pane = paneOf(r)
    assert.deepEqual(r.data, { pane, state: 'running', proven: true })
    assert.equal(r.text, `Guia obreira aberta (${pane}).`)
    await until('the brief', () => /faça a tarefa/.test(typedIn(pane)))
    assert.deepEqual(pushed, [])
    assert.equal(clock.size, 0)
  })

  test('opened with no brief: the question is told with no word of a task, and its end tells nothing', async () => {
    screen = MCP()
    const pane = await open({ brief: undefined })
    await clock.advance(12_000)
    await until('the being is told', () => pushed.length === 1)
    assert.match(pushed[0]!.body ?? '', /^O que você enviar a ela espera e vai sozinho quando/m)
    assert.equal(door.delivery.claimed(pane), true)
    end(pane)
    await clock.advance(4_000)
    await sleep(50)
    assert.equal(pushed.length, 1, 'no task was lost')
  })

  test('opened by a pane: told in its channel, and the notice that still waits there goes away when the prompt shows', async () => {
    await addSlot('chefe', 'claude', 'p1')
    const chefe: VerbCaller = { slotId: 'chefe', state: stateOf('chefe')!, via: 'mcp', proven: true }
    live.set('chefe', { turn: 'busy' })
    await forAgents.store.giveDesk('p1', 'chefe')
    await until('the desk received waits for it', () => api.delivery.pending('chefe').length === 1)
    screen = MCP()
    await open({}, chefe)
    await clock.advance(12_000)
    await until('the question waits for it', () => api.delivery.pending('chefe').length === 2)
    screen = PROMPT
    await clock.advance(1_000)
    await until('the question is gone', () => api.delivery.pending('chefe').length === 1)
  })
})
