// The output of a background process, the person's reserve of deleted ones, the mark of an end and the performance ruler, as
// functions (src/daemon/functions/{processes,proc-output,reserve}.ts), on a real tetherd with a home and a process host of its own.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'
import type { FunctionOutcome } from '../../app/shared/functions.ts'
import { procLogPath, procLogsDir } from '../../src/core/paths.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import { callFunctionTool } from '../../src/daemon/functions/mcp.ts'
import { LINE_CHARS, LINES_MAX, OUTPUT_CHARS, READ_MAX, readProcOutput } from '../../src/daemon/functions/proc-output.ts'
import type { FunctionCaller } from '../../src/daemon/functions/registry.ts'
import { reserveFunctions } from '../../src/daemon/functions/reserve.ts'
import type { SlotState } from '../../src/daemon/protocol.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { HostClient } from '../../src/procd/client.ts'
import { ProcHost } from '../../src/procd/host.ts'
import { hostStore } from '../../src/procd/run-store.ts'
import { removeHome, sleep, tempHome, uniquePipe } from './daemon.helpers.ts'

const PERSONS = ['perf.read', 'proc.empty', 'proc.problems', 'proc.reserved', 'proc.resources', 'proc.seen']
const ACTS = ['proc.empty', 'proc.seen']
const ENV_SECRET = 'plain words of the env'

describe('the output, the reserve and the ruler as functions', () => {
  const home = tempHome()
  const hostPipe = uniquePipe(home)
  const logs: string[] = []
  const log = (m: string): void => { logs.push(m) }
  const door = new DoorHost({ log, beings: true })
  const being = (name: string): FunctionCaller => beingFunctionCaller({ id: `being-${name.toLowerCase()}`, name })
  let host: ProcHost
  let daemon: Daemon

  const run = async (name: string, id: string, input: unknown = {}): Promise<FunctionOutcome> =>
    (await callFunctionTool(door.functions, being(name), 'run', { id, input }))!.structuredContent as FunctionOutcome
  const done = async (name: string, id: string, input?: unknown): Promise<any> => {
    const r = await run(name, id, input)
    assert.ok(r.ok, `${id}: ${JSON.stringify(r)}`)
    return r.output
  }
  const code = async (name: string, id: string, input?: unknown): Promise<string> => { const r = await run(name, id, input); return r.ok ? 'ok' : r.code }
  const wrote = (what: string): number => logs.filter((l) => l === `functions: o ser "Sol" (being-sol) ${what}`).length
  /** A process that prints and ends by itself with an error. */
  const ended = async (name: string): Promise<void> => {
    await done('Sol', 'proc.start', { name, recipe: { command: process.execPath, args: ['-e', 'console.log("begin"); console.log(process.env.API_TOKEN); console.log("password=hunter2222"); process.exitCode = 3'], cwd: home, env: { API_TOKEN: ENV_SECRET } } })
    for (let n = 0; (await done('Sol', 'proc.list')).processes.find((p: any) => p.name === name)?.status !== 'exited'; n++) { assert.ok(n < 150, `${name} ended`); await sleep(100) }
  }

  before(async () => {
    host = new ProcHost({ home, pipe: hostPipe, store: hostStore })
    await host.listen()
    daemon = await startDaemon({ home, pipe: uniquePipe(home), door, log, memoryIntervalMs: 0, connectProcHost: () => HostClient.open(hostPipe) })
    const { registry } = door.beings!
    await registry.ready
    await registry.add('Sol', { desks: 'all', house: 'yes' })
    await registry.add('Casa', { house: 'yes' })
    await registry.add('Mesas', { desks: 'all' })
    await registry.add('Ana')
  })
  after(async () => { await daemon?.close(); await host?.close(); await removeHome(home) })

  test('who has not the reach gets what an invented id gets, from the catalog and from the function itself', async () => {
    const unknown = async (name: string, id: string): Promise<void> => {
      assert.equal(door.functions.describe(being(name), id), undefined, `${name} ${id}`)
      assert.deepEqual(await run(name, id), JSON.parse(JSON.stringify(await run(name, 'proc.nope')).replace('proc.nope', id)))
    }
    for (const name of ['Casa', 'Mesas', 'Ana']) for (const id of PERSONS) await unknown(name, id)
    for (const name of ['Mesas', 'Ana']) await unknown(name, 'proc.output')
    assert.ok(door.functions.describe(being('Casa'), 'proc.output'))

    const never = new Proxy({ total: (id: string) => !door.isolated(id), log }, { get: (t, k) => (k in t ? t[k as 'log'] : k === 'processes' ? {} : () => assert.fail(`${String(k)} was asked`)) }) as never
    const pane: FunctionCaller = { verb: { slotId: 's1', state: { slotId: 's1' } as SlotState, via: 'mcp', proven: true }, by: { slotId: 's1' } }
    const all = reserveFunctions(never)
    assert.deepEqual(all.map((f) => f.info.id).sort(), PERSONS)
    for (const { info, run: act } of all) {
      assert.deepEqual([info.scope, info.houseEffect !== undefined], ['person', ACTS.includes(info.id)], info.id)
      for (const caller of [being('Casa'), being('Ana'), pane]) await assert.rejects(async () => act(caller, { name: 'web', confirm: true }), { code: 'unknown-function' }, info.id)
    }
  })

  test('the output of a run, with its secrets masked, and the mark of its end', async () => {
    await ended('web')
    const out = await done('Casa', 'proc.output', { name: 'web' })
    assert.match(out.output, /^\d\d:\d\d:\d\d begin\n\d\d:\d\d:\d\d \[redacted\]\n\d\d:\d\d:\d\d password=\[redacted\]$/)
    assert.deepEqual([out.run, out.runs, out.lines, out.more, out.earlier], [1, [1], 3, false, false])
    assert.deepEqual(await done('Casa', 'proc.output', { name: 'web', cursor: out.cursor }), { ...out, output: '', lines: 0 })
    assert.equal(await code('Casa', 'proc.output', { name: 'nope' }), 'unknown-proc')
    assert.equal(await code('Casa', 'proc.output', { name: 'web', run: 7 }), 'no-output')
    assert.equal(await code('Casa', 'proc.output', { name: 'web', lines: LINES_MAX + 1 }), 'invalid-input')

    const attention = async (): Promise<unknown> => (await done('Sol', 'proc.info', { name: 'web' })).process.attention
    assert.ok(await attention())
    assert.deepEqual(await done('Sol', 'proc.seen', { name: 'web' }), { name: 'web' })
    assert.ok(!await attention())
    assert.equal(await code('Sol', 'proc.seen', { name: 'nope' }), 'unknown-proc')
    assert.equal(wrote('marcou como visto o fim do processo web'), 1)
  })

  test('the reserve: read without the recipe, and erased only with confirm, only what is named', async () => {
    await ended('api')
    await done('Casa', 'proc.forget', { name: 'web' })
    await done('Casa', 'proc.forget', { name: 'api' })
    const { processes } = await done('Sol', 'proc.reserved')
    assert.deepEqual(processes.map((p: any) => [p.name, p.deletedBy, typeof p.deletedAt]), [['api', 'Casa', 'string'], ['web', 'Casa', 'string']])
    assert.ok(!JSON.stringify(processes).includes(ENV_SECRET))
    assert.equal(await code('Casa', 'proc.output', { name: 'web' }), 'unknown-proc')
    assert.deepEqual(await done('Sol', 'proc.resources'), { running: 0, stopped: 0, reserved: 2 })

    for (const input of [{}, { confirm: false }, { names: ['web'] }]) assert.equal(await code('Sol', 'proc.empty', input), 'needs-confirm')
    assert.equal(await code('Sol', 'proc.empty', { names: ['web', 'nope'], confirm: true }), 'unknown-proc')
    assert.equal((await done('Sol', 'proc.resources')).reserved, 2, 'a refusal erased nothing')
    assert.deepEqual(await done('Sol', 'proc.empty', { names: ['web'], confirm: true }), { erased: ['web'] })
    assert.deepEqual(await done('Sol', 'proc.empty', { confirm: true }), { erased: ['api'] })
    assert.deepEqual(await done('Sol', 'proc.empty'), { erased: [] })
    assert.deepEqual([wrote('apagou de vez da reserva de processos: web'), wrote('apagou de vez da reserva de processos: api')], [1, 1])
    assert.ok(!logs.join('\n').includes(ENV_SECRET) && !logs.join('\n').includes('hunter2222'))
  })

  test('the problems and the ruler are read', async () => {
    assert.ok(Array.isArray((await done('Sol', 'proc.problems')).problems))
    const problem = {
      id: 'port:1', kind: 'port', title: 't', text: 'x', state: 'waiting-you', stateText: 's', procs: ['web'], sides: [{ proc: 'web', slotId: 's1', who: 'Ana', needs: 'n' }], options: [], timeline: [],
    }
    const fn = reserveFunctions({ total: () => true, log, processes: { problems: () => [problem] } } as never).find((f) => f.info.id === 'proc.problems')!
    const { procs: _p, ...rest } = problem
    assert.deepEqual(await fn.run(being('Sol'), {}), { problems: [{ ...rest, processes: ['web'], sides: [{ process: 'web', pane: 's1', who: 'Ana', needs: 'n' }] }] })

    const ruler = await done('Sol', 'perf.read', { samples: 1 })
    assert.ok(ruler.now > 0 && ruler.samples.length <= 1 && ruler.incidents.length <= 1)
    assert.deepEqual((await done('Sol', 'perf.read', { since: ruler.now + 60_000 })).samples, [])
  })
})

describe('proc.output: its bounds and its cursor', () => {
  const home = tempHome()
  const line = (n: number, text = `line ${n}`): string => `${new Date(Date.UTC(2026, 0, 1) + n).toISOString()} ${text}\n`
  const lines = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, i) => line(from + i)).join('')
  const path = (name: string, run = 1): string => { mkdirSync(procLogsDir(home, name), { recursive: true }); return procLogPath(home, name, run) }
  const read = (name: string, ask: { lines?: number; run?: number; cursor?: string } = {}, secrets: string[] = []) => readProcOutput(home, { name, ...ask }, secrets)
  const texts = (output: string): string[] => (output === '' ? [] : output.split('\n').map((l) => l.replace(/^\d\d:\d\d:\d\d /, '')))
  after(() => removeHome(home))

  test('the last lines, then only what came after, in order and with none lost', async () => {
    writeFileSync(path('a'), lines(1, 900))
    const first = await read('a')
    assert.deepEqual([first.lines, texts(first.output)[0], first.earlier, first.more], [200, 'line 701', true, false])
    assert.equal((await read('a', { lines: 9_999 })).lines, LINES_MAX)
    appendFileSync(path('a'), `${lines(901, 1000)}2026-01-01T00:00:09.000Z not ended`)
    const got: string[] = []
    let { cursor } = first
    for (let more = true, n = 0; more && n < 9; n++) { const r = await read('a', { cursor, lines: 40 }); got.push(...texts(r.output)); cursor = r.cursor; more = r.more }
    assert.deepEqual(got, Array.from({ length: 100 }, (_, i) => `line ${901 + i}`))
  })

  test('a log cut meanwhile, or a run no longer kept, gives the last lines and says so', async () => {
    writeFileSync(path('b'), lines(1, 100))
    const { cursor } = await read('b')
    writeFileSync(path('b'), lines(60, 260))
    const r = await read('b', { cursor, lines: 2 })
    assert.deepEqual([r.reset, texts(r.output)], [true, ['line 259', 'line 260']])
    writeFileSync(path('b', 9), line(1, 'new run'))
    assert.deepEqual([(await read('b')).run, (await read('b', { run: 1 })).run, (await read('b', { cursor: r.cursor })).run], [9, 1, 1])
    assert.deepEqual([(await read('b', { cursor: '4.0.10.0' })).reset, (await read('b', { cursor: '4.0.10.0' })).run], [true, 9])
    await assert.rejects(read('b', { cursor: '../x' }), { code: 'invalid-cursor' })
    await assert.rejects(read('b', { cursor: r.cursor, run: 9 }), { code: 'invalid-input' })
    await assert.rejects(read('none'), { code: 'no-output' })
  })

  test('the size is bounded: long lines are cut, a big answer has fewer, a giant line is only told', async () => {
    writeFileSync(path('c'), Array.from({ length: 100 }, (_, i) => line(i, 'ab '.repeat(1_000))).join(''))
    const r = await read('c')
    assert.ok(r.output.length <= OUTPUT_CHARS && r.lines < 100 && r.earlier)
    assert.ok(texts(r.output).every((l) => l.length === LINE_CHARS + 1))
    writeFileSync(path('d'), line(1))
    const { cursor } = await read('d')
    appendFileSync(path('d'), line(2, 'x'.repeat(READ_MAX * 2)) + line(3))
    const giant = await read('d', { cursor })
    assert.deepEqual([texts(giant.output), giant.more], [['[a line too long to show]'], true])
    assert.deepEqual(texts((await read('d', { cursor: giant.cursor })).output), ['line 3'])
    assert.deepEqual(texts((await read('d')).output), ['line 3'])
    writeFileSync(path('e'), '')
    assert.deepEqual([(await read('e')).lines, (await read('e')).earlier], [0, false])
  })

  test('secrets: by shape, by value and the body of a key across lines and calls', async () => {
    const body = 'Ab3/'.repeat(16) // as long as a line of a real one
    const key = ['-----BEGIN PRIVATE KEY-----', body, body, 'shortEnd==', '-----END PRIVATE KEY-----']
    writeFileSync(path('f'), ['go', 'Authorization: Bearer abcdef123456', 'say open sesame now', ...key, 'after'].map((t, i) => line(i, t)).join(''))
    const all = await read('f', {}, ['open sesame'])
    assert.deepEqual(texts(all.output), ['go', 'Authorization: [redacted]', 'say [redacted] now', ...key.map(() => '[redacted]'), 'after'])
    writeFileSync(path('g'), key.slice(0, 3).map((t, i) => line(i, t)).join(''))
    const { cursor } = await read('g')
    appendFileSync(path('g'), key.slice(3).concat('after').map((t, i) => line(9 + i, t)).join(''))
    assert.deepEqual(texts((await read('g', { cursor })).output), ['[redacted]', '[redacted]', 'after'])
  })
})
