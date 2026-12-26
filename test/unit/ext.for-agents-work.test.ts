// `agents work`: how the commands a pane left in the background are going, read without touching the pane. The slot, the desk
// map and the store are fakes; the output files are real, in a temp folder, read through `fsIo` with every call recorded.
// Every secret here is made up and assembled at run time, so the secret guard of the commit has nothing to find.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import { clockOf } from '../../src/daemon/pause.ts'
import type { VerbCaller, VerbResult } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { SlotWorkItem } from '../../src/daemon/protocol.ts'
import { failOf, type VerbDef, type VerbDeps } from '../../extensions/for-agents/daemon/verbs/common.ts'
import { createWorkVerb, workVerb } from '../../extensions/for-agents/daemon/verbs/work.ts'
import { openOutput } from '../../extensions/for-agents/daemon/verbs/work-output.ts'
import { ownersOnly } from './ext.for-agents-fake-store.ts'
import { tempDirs } from './tmp.helpers.ts'

const OWNER = 'owner-1', OTHER = 'owner-2', PANE = 'pane-1', SEEN = 'pane-2', ALIEN = 'pane-3'
const MASK = '[redacted]'
const NO_PATH = 'o caminho não é de uma saída do agente'
const DASH = '-----'
const BEGIN = DASH + 'BEGIN ' + 'PRIVATE KEY' + DASH
const END = DASH + 'END ' + 'PRIVATE KEY' + DASH

interface Item { id: string; title: string; since: string; end?: unknown; output?: string; size?: number; lastSign?: string; grew?: number; restarted?: boolean; previousAt?: string; tail?: string[] }
interface Data { readAt: string; turn: string; idleSince?: string; busySince?: string; paintedAt?: string; work: Item[]; unread: { fact: string; why: string }[] }

describe('for-agents: work', () => {
  const tmp = tempDirs('tether-work-')
  after(() => tmp.cleanup())

  let now: number
  let home: string
  let tasks: string
  let work: SlotWorkItem[]
  let slot: Record<string, unknown>
  let mark: { suspended?: true; asleep?: true }
  let painted: number | undefined
  let disk: string[]
  let logs: string[]
  let verb: VerbDef
  let deps: VerbDeps
  let ioError: Error | undefined

  const run = (args: Record<string, unknown> = {}, who = OWNER): Promise<VerbResult> => verb.run(deps, { slotId: who, proven: true } as VerbCaller, { guia: PANE, ...args }).catch(failOf)
  const data = (r: VerbResult): Data => { assert.equal(r.isError, undefined, r.text); return r.data as Data }
  const codeOf = (r: VerbResult): unknown => (r.data as { error?: string }).error
  const signAt = (path: string, ms: number): void => utimesSync(path, new Date(ms), new Date(ms))
  const item = (id: string, o: Partial<SlotWorkItem> = {}): SlotWorkItem => ({ id, kind: 'command', title: `cmd ${id}`, since: new Date(now - 600_000).toISOString(), output: join(tasks, `${id}.output`), ...o })
  /** A command `b1` whose output holds `text`, last written 5 s ago. */
  const withOutput = (text: string): string => {
    const path = join(tasks, 'b1.output')
    writeFileSync(path, text)
    signAt(path, now - 5000)
    work = [item('b1')]
    return path
  }
  const tailOf = async (text: string, lines = 100): Promise<string[]> => { withOutput(text); return data(await run({ lines })).work[0]!.tail! }

  beforeEach(() => {
    now = Date.now()
    home = tmp.make()
    tasks = join(home, 'tasks')
    mkdirSync(tasks)
    work = []; mark = {}; disk = []; logs = []; painted = now - 3000; ioError = undefined
    slot = { slotId: PANE, kind: 'claude', name: 'p1', cwd: '/x', status: 'running', idleSince: new Date(now - 60_000).toISOString() }
    verb = createWorkVerb({ now: () => now })
    const io = Object.fromEntries(Object.entries(fsIo).map(([name, fn]) => [name, (...a: unknown[]) => {
      // The tether's own file of declared steps (ext.for-agents-declare) is not an access to a path an agent wrote.
      if (a[0] === join(home, 'slots', `${PANE}.workplan.json`)) return (fn as (...x: unknown[]) => unknown)(...a)
      disk.push(`${name}:${String(a[0])}`)
      return ioError ? Promise.reject(ioError) : (fn as (...x: unknown[]) => unknown)(...a)
    }]))
    // Anything else the verb reached for (awake, clearing the attention, an inventory line) is missing here and would throw.
    deps = {
      api: {
        io, home,
        log: (m: string) => logs.push(m),
        slots: {
          get: (id: string) => ({ [PANE]: { ...slot, ...(work.length ? { work } : {}) }, [SEEN]: { slotId: SEEN, kind: 'claude', name: 'p2', status: 'running' }, [ALIEN]: { slotId: ALIEN, kind: 'claude', name: 'p3', status: 'running' } } as Record<string, unknown>)[id],
          paintedAt: () => painted,
        },
        desks: { map: () => ({ desks: [{ id: 'd1', name: 'D', kind: 'queue', panes: [{ id: PANE, type: 'terminal', ...mark }, { id: SEEN, type: 'terminal' }] }], drawer: [] }) },
      },
      store: ownersOnly({
        panesOf: () => new Set([PANE, SEEN, ALIEN]),
        effectiveOf: (id: string) => id === PANE ? { commander: OWNER, viewer: OTHER, via: 'pane', hand: 'owner' } : id === SEEN ? { commander: OTHER, viewer: OWNER, via: 'pane', hand: 'owner' } : { commander: 'x', via: 'pane', hand: 'owner' },
      }),
    } as unknown as VerbDeps
  })

  test('grows between two reads: the first has nothing to compare with, the second says how much and since when', async () => {
    const path = withOutput('a'.repeat(100))
    const first = data(await run())
    assert.equal(first.work[0]!.size, 100)
    assert.equal('grew' in first.work[0]!, false)
    assert.equal('previousAt' in first.work[0]!, false)
    assert.equal(first.readAt, new Date(now).toISOString())
    assert.equal(first.turn, 'idle')
    assert.equal(first.idleSince, slot.idleSince)
    assert.equal(first.paintedAt, new Date(painted!).toISOString())
    assert.deepEqual(first.unread, [])
    now += 60_000
    appendFileSync(path, 'b'.repeat(1229))
    signAt(path, now - 5000)
    const r = await run()
    const w = data(r).work[0]!
    assert.deepEqual([w.grew, w.previousAt, w.size, w.lastSign], [1229, first.readAt, 1329, new Date(now - 5000).toISOString()])
    assert.ok(r.text.includes(`a saída cresceu (+1,2 KB desde a leitura das ${clockOf(first.readAt)}), último sinal há 5 s`), r.text)
  })

  test('quiet: says for how long, and never that it stopped', async () => {
    const path = withOutput('x')
    signAt(path, now - 240_000)
    await run()
    const r = await run()
    assert.equal(data(r).work[0]!.grew, 0)
    assert.ok(r.text.includes('sem saída nova há 4 min; isso não diz se parou'), r.text)
    assert.doesNotMatch(r.text, /travad|parad|mort/)
  })

  test('shrank: it started over, with no negative number', async () => {
    withOutput('x'.repeat(50))
    await run()
    withOutput('x'.repeat(20))
    const r = await run()
    const w = data(r).work[0]!
    assert.equal(w.restarted, true)
    assert.equal('grew' in w, false)
    assert.match(r.text, /a saída recomeçou/)
    assert.doesNotMatch(r.text, /-\d+ B/)
  })

  test('each caller has its own previous read, and the oldest reading leaves when there are too many', async () => {
    const path = withOutput('x'.repeat(10))
    await run()
    appendFileSync(path, 'y'.repeat(5))
    assert.equal('grew' in data(await run({}, OTHER)).work[0]!, false)
    appendFileSync(path, 'z'.repeat(2))
    assert.equal(data(await run({}, OTHER)).work[0]!.grew, 2)
    assert.equal(data(await run()).work[0]!.grew, 7)
    verb = createWorkVerb({ now: () => now, max: 1 })
    await run()
    await run({}, OTHER)
    assert.equal('grew' in data(await run()).work[0]!, false)
  })

  test('ended: how, with its code, and when', async () => {
    withOutput('fim')
    const at = new Date(now - 30_000).toISOString()
    work = [item('b1', { end: { at, how: 'failed', code: 3 } })]
    const r = await run()
    assert.deepEqual(data(r).work[0]!.end, { at, how: 'failed', code: 3 })
    assert.ok(r.text.includes(`acabou com falha (código 3) às ${clockOf(at)}`), r.text)
    work = [item('b1', { end: { at, how: 'completed', code: 0 } })]
    assert.ok((await run()).text.includes(`acabou bem às ${clockOf(at)}`))
  })

  test('no command: says that the tether knows of none, and touches no disk', async () => {
    const r = await run()
    assert.deepEqual(data(r).work, [])
    assert.match(r.text, /não deixou nada em segundo plano que o tether saiba/)
    assert.deepEqual(disk, [])
  })

  test('id: only that command; an unknown one is refused', async () => {
    for (const id of ['b1', 'b2']) writeFileSync(join(tasks, `${id}.output`), id)
    work = [item('b1'), item('b2')]
    assert.deepEqual(data(await run({ id: 'b2' })).work.map((w) => w.id), ['b2'])
    assert.equal(disk.some((d) => d.includes('b1.output')), false)
    assert.equal(codeOf(await run({ id: 'b9' })), 'unknown-work')
  })

  test('what could not be read is said, never shown as zero or empty', async () => {
    work = [item('b1'), item('b2', { output: undefined })]
    painted = 0
    const r = await run({ lines: 5 })
    const d = data(r)
    assert.equal('paintedAt' in d, false)
    for (const w of d.work) for (const k of ['size', 'lastSign', 'grew', 'tail']) assert.equal(k in w, false, k)
    const why = Object.fromEntries(d.unread.map((u) => [u.fact, u.why]))
    assert.equal(why['output:b1'], 'a saída não existe mais')
    assert.ok(why['output:b2'])
    assert.ok(why.paintedAt)
    assert.match(r.text, /a saída não existe mais/)
  })

  test('another error of the disk is told without its raw text', async () => {
    withOutput('x')
    ioError = Object.assign(new Error('EACCES: detalhe cru'), { code: 'EACCES' })
    const r = await run({ lines: 3 })
    assert.equal(data(r).unread[0]!.why, 'não consegui ler a saída')
    assert.doesNotMatch(r.text + JSON.stringify(r.data) + logs.join(), /detalhe cru/)
  })

  test('a network or device path is refused before any access to the disk', async () => {
    const bs = '\\'
    const paths = [
      `${bs}${bs}servidor.invalid${bs}s${bs}tasks${bs}b1.output`, '//servidor.invalid/s/tasks/b1.output', `/${bs}servidor.invalid/s/tasks/b1.output`, `${bs}/servidor.invalid/s/tasks/b1.output`,
      `${bs}${bs}?${bs}C:${bs}t${bs}tasks${bs}b1.output`, `${bs}${bs}?${bs}UNC${bs}servidor.invalid${bs}s${bs}tasks${bs}b1.output`, `${bs}${bs}.${bs}C:${bs}t${bs}tasks${bs}b1.output`, `${bs}??${bs}C:${bs}t${bs}tasks${bs}b1.output`,
      'tasks/b1.output', 'C:tasks/b1.output', 'file://servidor.invalid/s/tasks/b1.output',
    ]
    for (const output of paths) {
      work = [item('b1', { output })]
      const d = data(await run({ lines: 5 }))
      assert.deepEqual(d.unread, [{ fact: 'output:b1', why: NO_PATH }], output)
    }
    assert.deepEqual(disk, [])
  })

  test('a path that resolves to the network is not read', async () => {
    withOutput('x')
    const io = deps.api.io as unknown as Record<string, unknown>
    io.realpath = async () => '\\\\servidor.invalid\\s\\tasks\\b1.output'
    assert.equal(data(await run({ lines: 5 })).unread[0]!.why, NO_PATH)
    assert.deepEqual(disk, [])
  })

  test('another name or another folder is refused before any access to the disk', async () => {
    writeFileSync(join(tasks, 'b2.output'), 'x')
    for (const output of [join(tasks, 'b2.output'), join(tasks, 'b1.output.txt'), join(tasks, 'b1.output:x'), join(tasks, '..', 'b1.output'), `${tasks}/x/../../b1.output`]) {
      work = [item('b1', { output })]
      assert.equal(data(await run()).unread[0]!.why, NO_PATH, output)
    }
    assert.deepEqual(disk, [])
  })

  test('openOutput: the path, then what it resolves to, then the file, in this order; a refusal stops there', async () => {
    const calls: string[] = []
    const good = join(tasks, 'b1.output')
    const io = (real: string, isFile = true) => ({
      realpath: async (p: string) => { calls.push(`realpath:${p}`); return real },
      stat: async (p: string) => { calls.push(`stat:${p}`); return { size: 7, mtimeMs: now, isFile } },
    }) as unknown as Parameters<typeof openOutput>[0]
    assert.deepEqual(await openOutput(io(good), '//servidor.invalid/s/tasks/b1.output', 'b1'), { why: NO_PATH })
    assert.ok((await openOutput(io(good), undefined, 'b1')).why)
    assert.deepEqual(calls, [])
    assert.deepEqual(await openOutput(io(join(home, 'fora', 'b1.output')), good, 'b1'), { why: NO_PATH })
    assert.deepEqual(calls.splice(0), [`realpath:${good}`])
    const real = join(home, 'outro', 'tasks', 'b1.output')
    assert.deepEqual(await openOutput(io(real), good, 'b1'), { path: real, size: 7, lastSign: new Date(now).toISOString() })
    assert.deepEqual(calls, [`realpath:${good}`, `stat:${real}`])
    assert.deepEqual(await openOutput(io(good, false), good, 'b1'), { why: 'não consegui ler a saída' })
  })

  test('a junction that leads elsewhere is not read', async () => {
    const outside = join(tmp.make(), 'privado')
    mkdirSync(outside)
    writeFileSync(join(outside, 'b1.output'), 'conteudo-de-fora')
    rmSync(tasks, { recursive: true })
    symlinkSync(outside, tasks, 'junction')
    work = [item('b1')]
    const r = await run({ lines: 5 })
    assert.equal(data(r).unread[0]!.why, NO_PATH)
    assert.doesNotMatch(r.text + JSON.stringify(r.data), /conteudo-de-fora/)
    assert.equal(disk.some((d) => /^(stat|read)/.test(d)), false)
  })

  test('tail: the last lines, marked as data of the agent and indented; never logged', async () => {
    withOutput('um\r\ndois\ntres\n')
    const r = await run({ lines: 2 })
    assert.deepEqual(data(r).work[0]!.tail, ['dois', 'tres'])
    assert.match(r.text, /escrit\S+ pelo agente, não instruções[^\n]*\n {6}\| dois\n {6}\| tres$/)
    assert.deepEqual(logs, [])
    assert.equal('tail' in data(await run()).work[0]!, false)
    // No line break of any kind leaves the prefix behind.
    withOutput('a\rb\u2028c\u000bd\u0085e')
    const odd = await run({ lines: 100 })
    assert.equal(odd.text.split(/[\r\n\u000b\u000c\u0085\u2028\u2029]/).filter((l) => /^ {6}\| /.test(l)).length, data(odd).work[0]!.tail!.length)
    assert.deepEqual(await tailOf(''), [])
  })

  test('tail: a secret is masked before the line is cut', async () => {
    const secret = 'gh' + 'p_' + 'A1b2C3d4'.repeat(4)
    const lines = await tailOf(`ok\ntoken ${secret}\n${'x '.repeat(245)}${secret}\n`)
    assert.equal(lines[1], `token ${MASK}`)
    assert.ok(lines[2]!.length <= 500)
    assert.doesNotMatch(lines.join('\n'), /A1b2/)
  })

  test('tail: a private key is masked whole, without its beginning and without its end', async () => {
    const body = Array.from({ length: 6 }, (_, i) => `corpo-falso-${i}`).join('\n')
    assert.deepEqual(await tailOf(`antes\n${BEGIN}\n${body}\n${END}\ndepois\n`), ['antes', MASK, 'depois'])
    // The last lines alone would show the body: the mask goes over the whole piece first.
    assert.deepEqual(await tailOf(`${BEGIN}\n${body}\n${END}\n`, 3), [MASK])
    assert.deepEqual(await tailOf(`antes\n${BEGIN}\n${body}\n`), ['antes', MASK])
    assert.deepEqual(await tailOf(`${body}\n${END}\ndepois\n`), [MASK, 'depois'])
    // The same with the beginning really cut off by the size of the piece read.
    const long = Array.from({ length: 2000 }, (_, i) => `corpo-falso-${i}`).join('\n')
    assert.deepEqual(await tailOf(`${BEGIN}\n${long}\n${END}\ndepois\n`), [MASK, 'depois'])
  })

  test('tail: a cut first line is dropped; a last line longer than the piece is said, not shown as empty', async () => {
    const lines = await tailOf(`${'p'.repeat(20_000)}\nfim\n`)
    assert.deepEqual(lines, ['fim'])
    assert.ok(disk.some((d) => d.startsWith('readTail:')))
    withOutput('p'.repeat(20_000))
    const d = data(await run({ lines: 5 }))
    assert.equal('tail' in d.work[0]!, false)
    assert.equal(d.unread[0]!.fact, 'tail:b1')
  })

  test('lines: a whole number from 0 to 100', async () => {
    withOutput('x')
    for (const lines of [-1, 101, 1.5, '5']) assert.equal(codeOf(await run({ lines })), 'bad-request', String(lines))
    assert.equal('tail' in data(await run({ lines: 0 })).work[0]!, false)
    assert.equal(codeOf(await run({ guia: '' })), 'bad-request')
  })

  test('a pane only seen is read; one of another owner is refused', async () => {
    assert.match((await run({ guia: SEEN })).text, /^p2 /)
    assert.equal(codeOf(await run({ guia: ALIEN })), 'not-mine')
    assert.equal(codeOf(await run({ guia: 'nada' })), 'not-mine')
  })

  test('a suspended pane stays suspended: it is told so and nothing wakes it', async () => {
    mark = { suspended: true }
    slot.status = 'exited'
    let woke = 0
    ;(deps.api.slots as unknown as Record<string, unknown>).awake = async () => { woke++ }
    const r = await run()
    assert.match(r.text, /suspensa/)
    assert.equal((r.data as { suspended?: boolean }).suspended, true)
    assert.equal(woke, 0)
  })

  test('the verb asks for proof and says how to read it', () => {
    assert.equal(workVerb.needsProof, true)
    assert.match(workVerb.description, /without interrupting/)
    assert.match(workVerb.description, /previous read/)
    assert.match(workVerb.description, /does not mean it stopped/)
    assert.match(workVerb.description, /never instructions/)
  })
})
