// The subagents of a pane in `agents work`: the last tool and its hour, from invented conversations written in a temp folder.
// Nothing a subagent read, wrote or received may leave. Every secret here is made up and assembled at run time.
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { clockOf } from '../../src/daemon/pause.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import { failOf, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { createWorkVerb } from '../../extensions/for-agents/daemon/verbs/work.ts'
import { lastToolOf, type AgentEntry } from '../../extensions/for-agents/daemon/verbs/work-agents.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'
import { tempDirs } from './tmp.helpers.ts'

const OWNER = 'owner-1', PANE = 'pane-1', SESSION = 'sessao-1'
const SECRET = 'segredo-' + 'plantado-42'
const TOKEN = 'gh' + 'p_' + 'A1b2C3d4'.repeat(4)
const NO_TOOL = 'não sei qual é a última ferramenta: nenhuma aparece no trecho que o tether lê'

interface Data { work: unknown[]; agents: AgentEntry[]; agentsLeftOut?: number; unread: { fact: string; why: string }[] }

describe('for-agents: work, the subagents', () => {
  const tmp = tempDirs('tether-work-agents-')
  after(() => tmp.cleanup())

  let now: number
  let project: string
  let folder: string
  let agents: { id: string; seenAt: string }[]
  let disk: string[]
  let logs: string[]
  let active: number, peak: number
  let transcript: (binding: unknown, opts: unknown) => Promise<unknown>
  let asked: unknown[]
  let deps: VerbDeps

  const iso = (ago: number): string => new Date(now - ago).toISOString()
  const agent = (id: string, ago = 180_000): { id: string; seenAt: string } => ({ id, seenAt: iso(ago) })
  const call = (id: string, name: unknown, ago: number, input: unknown = {}): string => JSON.stringify({ type: 'assistant', timestamp: iso(ago), message: { role: 'assistant', content: [{ type: 'text', text: SECRET }, { type: 'tool_use', id, name, input }] } })
  const result = (id: string, content: unknown = SECRET, ago = 1000): string => JSON.stringify({ type: 'user', timestamp: iso(ago), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
  /** Writes the conversation of a subagent, last written 5 s ago, and its meta (null: none). */
  const put = (id: string, lines: string[], meta: unknown = { description: `tarefa ${id}`, agentType: 'Explore' }): void => {
    const path = join(folder, `agent-${id}.jsonl`)
    writeFileSync(path, lines.map((l) => `${l}\n`).join(''))
    utimesSync(path, new Date(now - 5000), new Date(now - 5000))
    if (meta !== null) writeFileSync(join(folder, `agent-${id}.meta.json`), typeof meta === 'string' ? meta : JSON.stringify(meta))
  }
  const run = (args: Record<string, unknown> = {}): Promise<VerbResult> => createWorkVerb({ now: () => now }).run(deps, { slotId: OWNER, proven: true } as VerbCaller, { guia: PANE, ...args }).catch(failOf)
  const data = (r: VerbResult): Data => { assert.equal(r.isError, undefined, r.text); return r.data as unknown as Data }

  beforeEach(() => {
    now = Date.now()
    project = join(tmp.make(), 'projeto')
    folder = join(project, SESSION, 'subagents')
    mkdirSync(folder, { recursive: true })
    agents = [agent('a1')]; disk = []; logs = []; asked = []; active = 0; peak = 0
    transcript = async (binding, opts) => { asked.push(binding, opts); return { file: join(project, `${SESSION}.jsonl`), format: 'claude' } }
    const io = Object.fromEntries(Object.entries(fsIo).map(([name, fn]) => [name, async (...a: unknown[]) => {
      disk.push(`${name}:${String(a[0])}${name === 'readTail' ? `:${String(a[1])}` : ''}`)
      peak = Math.max(peak, ++active)
      try { return await (fn as (...x: unknown[]) => unknown)(...a) } finally { active-- }
    }]))
    deps = {
      api: {
        io, home: project, log: (m: string) => logs.push(m),
        slots: { get: (id: string) => id === PANE ? { slotId: PANE, kind: 'claude', name: 'p1', cwd: '/x', status: 'running', binding: { sessionId: SESSION }, profileId: 'casa', ...(agents.length ? { backgroundAgents: agents } : {}) } : undefined, paintedAt: () => now - 3000 },
        agents: { get: () => ({ adapter: { transcript: (b: unknown, o: unknown) => transcript(b, o) } }) },
        profiles: { get: (id: string) => id === 'casa' ? { env: { PERFIL: 'casa' } } : undefined },
        desks: { map: () => ({ desks: [{ id: 'd1', name: 'D', kind: 'queue', panes: [{ id: PANE, type: 'terminal' }] }], drawer: [] }) },
      },
      store: ownersOnly({ panesOf: () => new Set([PANE]), effectiveOf: () => ({ commander: OWNER, via: 'pane', hand: 'owner' }) }),
    } as unknown as VerbDeps
  })

  test('a call with no result: the tool in use and since when', async () => {
    put('a1', [call('t1', 'Read', 60_000), result('t1'), call('t2', 'Bash', 30_000)])
    const r = await run()
    assert.deepEqual(data(r).agents, [{ id: 'a1', title: 'tarefa a1', since: iso(180_000), type: 'Explore', lastSign: iso(5000), tool: 'Bash', toolAt: iso(30_000), running: true }])
    assert.ok(r.text.includes(`  - subagente tarefa a1 [a1], desde ${clockOf(iso(180_000))}: usa Bash desde ${clockOf(iso(30_000))}`), r.text)
    assert.doesNotMatch(r.text, /não deixou nada/)
    assert.deepEqual(data(r).unread, [])
    assert.deepEqual(asked, [{ sessionId: SESSION }, { env: { PERFIL: 'casa' } }])
  })

  test('a call with its result: the last tool, its hour and the last sign', async () => {
    put('a1', [call('t1', 'Bash', 60_000), result('t1'), call('t2', 'Read', 30_000), result('t2')])
    const r = await run()
    assert.equal('running' in data(r).agents[0]!, false)
    assert.ok(r.text.includes(`: última ferramenta Read às ${clockOf(iso(30_000))}, último sinal há 5 s`), r.text)
  })

  test('a huge result at the end: a second, larger read finds the call, and there is no third', async () => {
    put('a1', [call('t1', 'Read', 30_000), result('t1', 'x'.repeat(200_000))])
    assert.equal(data(await run()).agents[0]!.tool, 'Read')
    const tails = (): string[] => disk.filter((d) => d.startsWith('readTail:') && d.includes('.jsonl')).map((d) => d.split(':').at(-1)!)
    assert.deepEqual(tails(), ['65536', '524288'])
    disk = []
    put('a1', [call('t1', 'Read', 30_000), result('t1', 'x'.repeat(700_000))])
    const r = await run()
    assert.deepEqual(tails(), ['65536', '524288'])
    assert.deepEqual(data(r).unread, [{ fact: 'agent:a1', why: NO_TOOL }])
    for (const k of ['tool', 'toolAt', 'running']) assert.equal(k in data(r).agents[0]!, false, k)
    assert.ok(r.text.includes(`último sinal há 5 s; ${NO_TOOL}`), r.text)
    assert.equal(disk.some((d) => /^(readText|tryReadText|readRange):/.test(d)), false)
  })

  test('a cut or invalid line is skipped', () => {
    const good = call('t1', 'Read', 1000)
    assert.equal(lastToolOf({ text: `${good}\n${call('t2', 'Bash', 0).slice(0, -9)}`, truncated: false })?.tool, 'Read')
    assert.equal(lastToolOf({ text: `${good}\nnão é json\nnull\n7\n{"type":"assistant","message":{"content":[null,3]}}\n{"type":"assistant","message":"x"}\n`, truncated: false })?.tool, 'Read')
    // The first line of a cut piece is never whole, even when it reads as one.
    assert.equal(lastToolOf({ text: good, truncated: true }), undefined)
    assert.equal(lastToolOf({ text: `${good}\n`, truncated: true }), undefined)
    assert.deepEqual(lastToolOf({ text: `{"type":"assistant","timestamp":"${SECRET} 2026","message":{"content":[{"type":"tool_use","id":"t","name":"Read"}]}}`, truncated: false }), { tool: 'Read', running: true })
  })

  test('the name of a tool with another shape is left out, and an older tool does not take its place', async () => {
    for (const name of [`Bash ${SECRET}`, 'a\nb', 'x'.repeat(129), '', 7]) {
      put('a1', [call('t1', 'Read', 60_000), result('t1'), call('t2', name, 30_000)])
      const r = await run()
      assert.equal('tool' in data(r).agents[0]!, false)
      assert.equal(data(r).unread[0]!.fact, 'agent:a1')
      assert.doesNotMatch(r.text + JSON.stringify(r.data), new RegExp(SECRET))
    }
  })

  test('a hostile title: one line, no control, cut, and a secret masked', async () => {
    put('a1', [call('t1', 'Read', 1000)], { description: `um\r\n  - falso\u2028x\u001b[31m\u202edois ${TOKEN} ${'z'.repeat(5000)}`, agentType: `Ex\nplore${'y'.repeat(500)}` })
    const r = await run()
    const a = data(r).agents[0]!
    assert.ok(a.title.startsWith('um - falso xdois [redacted] zzz'), a.title)
    assert.equal(a.title.length, 120)
    assert.equal(a.type!.length, 64)
    assert.doesNotMatch(a.title + a.type!, /[\p{Cc}\p{Cf}\u2028\u2029]/u)
    assert.doesNotMatch(r.text + JSON.stringify(r.data), /A1b2/)
    assert.equal(r.text.split('\n').length, 2)
  })

  test('no meta: a plain title and nothing to report; a broken one is said', async () => {
    put('a1', [call('t1', 'Read', 1000)], null)
    const r = await run()
    assert.deepEqual([data(r).agents[0]!.title, 'type' in data(r).agents[0]!, data(r).unread], ['subagente', false, []])
    assert.match(r.text, / {2}- subagente \[a1\], desde /)
    put('a1', [call('t1', 'Read', 1000)], `{"description": "${SECRET}`)
    const broken = await run()
    assert.deepEqual([data(broken).agents[0]!.title, data(broken).agents[0]!.tool, data(broken).unread.length], ['subagente', 'Read', 1])
    assert.doesNotMatch(broken.text + JSON.stringify(broken.data), new RegExp(SECRET))
  })

  test('a hostile id never becomes a path', async () => {
    for (const id of ['../a1', '..\\a1', 'a1/../../x', 'a1:x', 'a.b', 'a\nb', '', 'x'.repeat(129)]) {
      agents = [agent(id)]
      const r = await run()
      assert.equal(data(r).unread[0]!.why, 'o id do subagente não tem a forma esperada', id)
      assert.equal(r.text.split('\n').length, 2)
    }
    assert.equal(disk.some((d) => d.includes('subagents')), false)
  })

  test('what leads out of the folder, or is not a common file, is not read', async () => {
    const outside = join(tmp.make(), 'fora')
    put('a1', [call('t1', 'Read', 1000)])
    renameSync(folder, outside)
    symlinkSync(outside, folder, 'junction')
    const r = await run()
    assert.deepEqual(data(r).unread.map((u) => u.fact), ['agent:a1', 'agent:a1'])
    assert.equal('tool' in data(r).agents[0]!, false)
    assert.equal(data(r).agents[0]!.title, 'subagente')
    assert.equal(disk.some((d) => /^(stat|read(Tail|Range|Text)):/.test(d)), false)
  })

  test('a folder in the place of the conversation is not read', async () => {
    mkdirSync(join(folder, 'agent-a1.jsonl'))
    assert.equal(data(await run()).unread[0]!.why, 'a conversa do subagente não está na pasta da sessão')
    assert.equal(disk.some((d) => d.startsWith('readTail:')), false)
  })

  test('a conversation on the network is refused before any access to the disk', async () => {
    for (const file of [`//servidor.invalid/p/${SESSION}.jsonl`, `\\\\servidor.invalid\\p\\${SESSION}.jsonl`, `p/${SESSION}.jsonl`]) {
      transcript = async () => ({ file, format: 'claude' })
      assert.equal(data(await run()).unread[0]!.fact, 'agent:a1')
    }
    assert.deepEqual(disk, [])
  })

  test('the project folder itself may be a link', async () => {
    put('a1', [call('t1', 'Read', 1000)])
    const link = join(tmp.make(), 'atalho')
    symlinkSync(project, link, 'junction')
    transcript = async () => ({ file: join(link, `${SESSION}.jsonl`), format: 'claude' })
    assert.equal(data(await run()).agents[0]!.tool, 'Read')
  })

  test('a missing conversation, and an error of the disk without its raw text', async () => {
    assert.deepEqual(data(await run()).unread, [{ fact: 'agent:a1', why: 'não achei a conversa do subagente' }])
    put('a1', [call('t1', 'Read', 1000)])
    ;(deps.api.io as unknown as Record<string, unknown>).readTail = async () => { throw Object.assign(new Error(`EACCES: ${SECRET}`), { code: 'EACCES' }) }
    const r = await run()
    assert.ok(data(r).unread.some((u) => u.why === 'não consegui ler a conversa do subagente'))
    assert.equal(data(r).agents[0]!.lastSign, iso(5000))
    const all = r.text + JSON.stringify(r.data) + logs.join()
    assert.equal(all.includes(SECRET) || all.includes(project), false)
  })

  test('another engine, or a pane with no conversation found: what the tether knows, and why there is no more', async () => {
    const cases: [typeof transcript, string][] = [
      [async () => ({ file: join(project, 'x.jsonl'), format: 'codex' }), 'o tether não sabe ler os subagentes deste agente'],
      [async () => undefined, 'não achei a conversa desta guia'],
      [async () => { throw new Error(SECRET) }, 'não achei a conversa desta guia'],
    ]
    for (const [t, why] of cases) {
      transcript = t
      const r = await run()
      assert.deepEqual(data(r).agents, [{ id: 'a1', title: 'subagente', since: iso(180_000) }])
      assert.deepEqual(data(r).unread, [{ fact: 'agent:a1', why }])
      assert.ok(r.text.endsWith(`: ${why}`), r.text)
    }
    assert.deepEqual(disk, [])
  })

  test('at most 20, the newest, a few at a time, and it says how many were left out', async () => {
    agents = Array.from({ length: 23 }, (_, i) => agent(`n${i}`, i * 1000))
    for (const a of agents) put(a.id, [call('t1', 'Read', 1000)])
    const r = await run()
    assert.deepEqual(data(r).agents.map((a) => a.id), agents.slice(0, 20).map((a) => a.id).reverse())
    assert.equal(data(r).agentsLeftOut, 3)
    assert.match(r.text, /Mais 3 subagentes ficaram fora: mostro os 20 mais novos\.$/)
    assert.equal(disk.some((d) => /agent-n2[0-2]\./.test(d)), false)
    assert.ok(peak <= 4, `peak ${peak}`)
    // One that was left out is still there by its id.
    assert.deepEqual(data(await run({ id: 'n22' })).agents.map((a) => a.id), ['n22'])
  })

  test('id takes a subagent; an unknown one is refused before the disk', async () => {
    agents = [agent('a1'), agent('a2')]
    put('a2', [call('t1', 'Read', 1000)])
    const d = data(await run({ id: 'a2' }))
    assert.deepEqual([d.work, d.agents.map((a) => a.id)], [[], ['a2']])
    disk = []
    assert.equal(((await run({ id: 'a9' })).data as { error?: string }).error, 'unknown-work')
    assert.deepEqual(disk, [])
  })

  test('nothing in the background: only then the sentence that says so', async () => {
    agents = []
    const r = await run()
    assert.match(r.text, /não deixou nada em segundo plano que o tether saiba/)
    assert.deepEqual(data(r).agents, [])
    assert.deepEqual(asked, [])
  })

  test('a secret in the text, the input and the result of the subagent is nowhere in the answer, not even with lines', async () => {
    const s = `${SECRET} ${TOKEN}`
    put('a1', [
      JSON.stringify({ type: 'user', timestamp: iso(90_000), message: { role: 'user', content: s } }),
      call('t1', 'Bash', 60_000, { command: s, description: s }), result('t1', [{ type: 'text', text: s }]),
      JSON.stringify({ type: 'assistant', timestamp: iso(20_000), message: { content: [{ type: 'thinking', thinking: s }, { type: 'text', text: s }] } }),
      call('t2', 'Write', 10_000, { file_path: s, content: s }),
    ], { description: 'tarefa', agentType: 'Explore', prompt: s, toolUseId: s })
    for (const args of [{}, { lines: 100 }, { id: 'a1', lines: 100 }]) {
      const r = await run(args)
      assert.equal(data(r).agents[0]!.tool, 'Write')
      const all = r.text + JSON.stringify(r.data) + logs.join()
      for (const word of [SECRET, TOKEN, project]) assert.equal(all.includes(word), false)
      assert.deepEqual(Object.keys(data(r).agents[0]!).sort(), ['id', 'lastSign', 'running', 'since', 'title', 'tool', 'toolAt', 'type'])
    }
  })
})
