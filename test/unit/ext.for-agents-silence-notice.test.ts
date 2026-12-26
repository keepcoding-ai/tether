// The silence of a background command, told: one notice to the agent that commands the pane (extensions/for-agents/daemon/
// work-silence-follow.ts, notices.ts) and the verdict in `agents work`. Everything is joined by the real `wire`; the door, the disk,
// the processes, the timers and the hour are fakes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { wire } from '../../extensions/for-agents/daemon.ts'
import type { SilenceState } from '../../extensions/for-agents/daemon/work-silence.ts'
import type { DeliveryMessage, DeliveryReceipt, FileHolders, HolderProcess, VerbCaller, VerbContribution, VerbResult } from '../../src/daemon/ext-api.ts'
import type { DeskMap, SlotState, SlotWorkItem } from '../../src/daemon/protocol.ts'

const HOME = process.platform === 'win32' ? 'C:\\t' : '/t'
const PANE = 'pane-1', OWNER = 'owner-1', OTHER = 'owner-2'
const BEAT = 60_000
const T0 = Date.parse('2026-01-01T00:00:00.000Z')
const SECRET = 'zebra-crossing'
const outputOf = (id: string): string => join(HOME, 'tasks', `${id}.output`)
const turn = (): Promise<void> => new Promise((r) => { setImmediate(r) })
const settled = async (): Promise<void> => { for (let i = 0; i < 40; i++) await turn() }
const proc = (o: Partial<HolderProcess> = {}): HolderProcess => ({ pid: 1, name: 'node.exe', bornAt: new Date(T0 - 1000).toISOString(), cpuMs: 1000, writes: 100, ...o })
const owned = (owner: string): object => ({ owner, since: 'then', givenBy: 'user' })

/** What the test says nothing about: callable, and any member of it is another one. */
const standIn = (): never => new Proxy<() => void>(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 'x' : k === 'then' || k === Symbol.iterator ? undefined : standIn()),
  apply: () => standIn(),
}) as never
const over = (o: Record<string, unknown>): never => new Proxy(o, { get: (_t, k) => (k in o ? o[k as string] : standIn()) }) as never

describe('for-agents: the silence of a background command, told', () => {
  let slots: Map<string, SlotState>
  let files: Map<string, { text: string; mtimeMs: number }>
  let held: Map<string, FileHolders>
  let objs: Map<string, unknown>
  let map: DeskMap
  let delivered: { to: string; msg: DeliveryMessage; id: string }[]
  let cancelled: string[]
  let queue: boolean
  let lists: number
  let logs: string[]
  let verbs: Map<string, VerbContribution>
  let disposables: { dispose(): void }[]
  let onState: ((s: SlotState) => void)[], onSlot: ((e: unknown) => void)[], onObject: ((e: unknown) => void)[], onDesks: ((m: DeskMap) => void)[]

  const told = (): { to: string; msg: DeliveryMessage; id: string }[] => delivered.filter((d) => d.msg.body.startsWith('comando '))
  const setSlot = (id: string, patch: Partial<SlotState>): void => {
    const s = { slotId: id, kind: 'claude', name: id, cwd: '/x', status: 'running', ...slots.get(id), ...patch } as SlotState
    slots.set(id, s)
    for (const l of onState) l(s)
  }
  const setObj = async (kind: string, id: string, key: string, value: unknown): Promise<void> => {
    if (value === undefined) objs.delete(`${kind}|${id}|${key}`)
    else objs.set(`${kind}|${id}|${key}`, value)
    for (const l of onObject) l({ kind, id, key, value })
    await turn()
  }
  const item = (id: string, o: Partial<SlotWorkItem> = {}): SlotWorkItem => ({ id, kind: 'command', title: 'Bateria de testes', since: new Date(T0).toISOString(), output: outputOf(id), ...o })
  const write = (id: string, text: string): void => { files.set(outputOf(id), { text, mtimeMs: Date.now() }) }
  const hold = (id: string, p = proc()): void => { held.set(outputOf(id), { processes: [p] }) }
  const beat = async (times = 1): Promise<void> => { for (let i = 0; i < times; i++) { mock.timers.tick(BEAT); await settled() } }
  /** The pane has `b1` running, which wrote `text` now and is held by an idle process. */
  const one = (text = `${SECRET}\n`): void => { write('b1', text); hold('b1'); setSlot(PANE, { work: [item('b1')] }) }
  const file = <T>(p: string, answer: (f: { text: string; mtimeMs: number }) => T) => turn().then(() => {
    const f = files.get(p)
    if (!f) throw Object.assign(new Error(`ENOENT: '${p}'`), { code: 'ENOENT' })
    return answer(f)
  })
  const work = async (args: Record<string, unknown> = {}): Promise<{ text: string; silence: SilenceState | undefined }> => {
    const r: VerbResult = await verbs.get('agents work')!.run({ slotId: OWNER, proven: true } as VerbCaller, { guia: PANE, ...args })
    assert.equal(r.isError, undefined, r.text)
    return { text: r.text, silence: (r.data as { work: { silence?: SilenceState }[] }).work[0]?.silence }
  }

  beforeEach(async () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 })
    slots = new Map(); files = new Map(); held = new Map(); objs = new Map(); delivered = []; cancelled = []; queue = false; lists = 0; logs = []; verbs = new Map()
    onState = []; onSlot = []; onObject = []; onDesks = []
    map = { desks: [
      { id: 'd1', name: 'Obra', kind: 'queue', panes: [{ id: PANE, type: 'terminal' }] },
      { id: 'd2', name: 'Outra', kind: 'queue', panes: [{ id: OWNER, type: 'terminal' }, { id: OTHER, type: 'terminal' }] },
    ], drawer: [] } as unknown as DeskMap
    for (const id of [PANE, OWNER, OTHER]) setSlot(id, {})
    objs.set('desk|d1|owner', owned(OWNER))
    const hear = <T>(list: T[]) => (l: T) => { list.push(l); return { dispose: () => { list.splice(list.indexOf(l), 1) } } }
    disposables = wire(over({
      home: HOME, reach: undefined, log: (m: string) => { logs.push(m) }, onSlot: hear(onSlot),
      io: {
        realpath: (p: string) => file(p, () => p),
        stat: (p: string) => file(p, (f) => ({ size: f.text.length, mtimeMs: f.mtimeMs, isFile: true, isDirectory: false })),
        readTail: (p: string, max: number) => file(p, ({ text }) => ({ text: text.slice(-max), size: text.length, truncated: text.length > max })),
        readRange: (p: string) => file(p, () => ({ text: '', next: 0, size: 0 })),
        tryReadText: async () => undefined,
        holders: async (paths: string[]) => { await turn(); return paths.map((p) => held.get(p) ?? { processes: [] }) },
      },
      slots: over({ get: (id: string) => slots.get(id), list: () => { lists++; return [...slots.values()] }, onState: hear(onState), paintedAt: () => T0, userFree: () => true }),
      desks: over({ ready: Promise.resolve(), map: () => map, deskOf: (id: string) => map.desks.find((d) => d.panes.some((p) => p.id === id)), onDidChange: hear(onDesks) }),
      objects: over({
        ready: Promise.resolve(), get: (k: string, id: string, key: string) => objs.get(`${k}|${id}|${key}`), set: setObj, onDidChange: hear(onObject),
        entries: (kind: string, key: string) => [...objs].map(([k, v]) => [k.split('|'), v] as const).filter(([k]) => k[0] === kind && k[2] === key).map(([k, v]) => [k[1], v]),
      }),
      delivery: over({
        deliver: async (to: string, msg: DeliveryMessage): Promise<DeliveryReceipt> => { const id = `r${delivered.length}`; delivered.push({ to, msg, id }); return { id, slotId: to, state: queue ? 'queued' : 'inside', at: 'now' } },
        cancel: (id: string) => { cancelled.push(id); return true },
      }),
      attention: over({ routeOf: () => undefined }),
      verbs: over({ register: (v: VerbContribution) => { verbs.set(`${v.ns} ${v.name}`, v); return { dispose: () => {} } } }),
    })).disposables
    await settled()
  })
  afterEach(() => { for (const d of disposables) d.dispose(); mock.timers.reset() })

  test('one notice per silence, to the owner and nobody else, with the exact text; another after it moved and went quiet again', async () => {
    one()
    await beat(6)
    assert.deepEqual(told(), [])
    await beat()
    assert.equal(told().length, 1)
    const { to, msg } = told()[0]!
    assert.deepEqual([to, msg.kind, msg.from, msg.about?.id], [OWNER, 'notice', { name: 'tether', id: 'tether', role: 'system' }, PANE])
    assert.equal(msg.body, [
      `comando parado sem explicação · guia ${PANE} · mesa Obra`,
      'Comando: Bateria de testes [b1]',
      'Calado há 7 min; 6 olhadas seguidas sem avanço; 1 processo vivo.',
      `Investigue: agents work ${PANE} --id b1 --lines 20`,
      'O tether não encerrou nada.',
    ].join('\n'))
    await beat(30)
    assert.equal(told().length, 1, 'the same silence')
    write('b1', 'it goes on\n')
    await beat(120)
    assert.deepEqual(told().map((d) => d.to), [OWNER, OWNER])
    assert.deepEqual(delivered.length, 2)
  })

  test('waiting for input; nothing of the output, no path, and a title is one line and cut', async () => {
    write('b1', `${SECRET} overwrite? (y/n) `); hold('b1')
    setSlot(PANE, { work: [item('b1', { title: `um\ntítulo\u2028${'x'.repeat(300)}` })] })
    await beat(2)
    const body = told()[0]!.msg.body
    const lines = body.split('\n')
    assert.equal(lines[0], `comando espera entrada · guia ${PANE} · mesa Obra`)
    assert.equal(lines[2], 'Calado há 2 min; 1 olhada seguida sem avanço; 1 processo vivo.')
    assert.deepEqual([lines.length, lines[1]!.length], [5, 'Comando: '.length + 120 + ' [b1]'.length])
    assert.ok(![SECRET, 'overwrite', 'tasks', '.output', HOME, 'node.exe', '\u2028'].some((s) => body.includes(s)), body)
    assert.ok(!logs.join('\n').includes(SECRET))
  })

  test('an id that is no plain word is not put in a command', async () => {
    const id = 'b1 "; x'
    files.set(outputOf(id), { text: 'x', mtimeMs: T0 }); hold(id)
    setSlot(PANE, { work: [item(id)] })
    await beat(7)
    assert.ok(told()[0]!.msg.body.includes(`Investigue: agents work ${PANE} --lines 20`))
    assert.ok(!told()[0]!.msg.body.includes('"; x'))
  })

  test('nobody is told with no owner, the hand with the person, the owner paused everywhere, or a pane that is its own', async () => {
    const cases: [string, () => Promise<void>, () => Promise<void>][] = [
      ['no owner', () => setObj('desk', 'd1', 'owner', undefined), () => setObj('desk', 'd1', 'owner', owned(OWNER))],
      ['taken', () => setObj('pane', PANE, 'hand', { with: 'user', why: 'taken' }), () => setObj('pane', PANE, 'hand', undefined)],
      ['desk paused', () => setObj('desk', 'd1', 'hand', { with: 'user', why: 'paused' }), () => setObj('desk', 'd1', 'hand', undefined)],
      ['frozen', () => setObj('pane', OWNER, 'frozen', { since: 'then' }), () => setObj('pane', OWNER, 'frozen', undefined)],
      ['its own', () => setObj('pane', PANE, 'owner', owned(PANE)), () => setObj('pane', PANE, 'owner', undefined)],
      ['owner away', async () => setSlot(OWNER, { status: 'exited' }), async () => setSlot(OWNER, { status: 'running' })],
      ['out of the desk', async () => move('d2'), async () => move('d1')],
    ]
    const move = (to: string): void => {
      map = { ...map, desks: map.desks.map((d) => ({ ...d, panes: [...d.panes.filter((p) => p.id !== PANE), ...(d.id === to ? [{ id: PANE, type: 'terminal' }] : [])] })) } as DeskMap
      for (const l of onDesks) l(map)
    }
    for (const [what, off, on] of cases) {
      delivered = []
      one()
      await beat(3)
      await off()
      await beat(12)
      assert.deepEqual([told(), (await stateOf())], [[], undefined], what)
      await on()
      await beat(6)
      assert.equal(told().length, 0, `${what}: the silence starts over`)
      await beat()
      assert.deepEqual(told().map((d) => d.to), [OWNER], `${what}: and is told`)
      setSlot(PANE, { work: [] })
    }
  })
  const stateOf = async (): Promise<SilenceState | undefined> => {
    const r = await verbs.get('agents work')!.run({ slotId: OWNER, proven: true } as VerbCaller, { guia: PANE })
    return (r.data as { work?: { silence?: SilenceState }[] }).work?.[0]?.silence
  }

  test('a pane that goes to another agent: the new one is told of the silence, the old one no more', async () => {
    one()
    await beat(5)
    await setObj('desk', 'd1', 'owner', owned(OTHER))
    await beat(6)
    assert.deepEqual(told(), [])
    await beat()
    assert.deepEqual(told().map((d) => d.to), [OTHER])
    await setObj('desk', 'd1', 'owner', owned(OWNER))
    await beat(20)
    assert.deepEqual(told().map((d) => d.to), [OTHER, OWNER])
  })

  test('an ordinary state goes through no other pane', async () => {
    one()
    await beat(2)
    lists = 0
    for (let i = 0; i < 20; i++) for (const id of [OWNER, PANE, OTHER]) setSlot(id, { turn: i % 2 ? 'busy' : 'idle' })
    assert.equal(lists, 0)
  })

  test('a silence that waits: apart from the other notices of the pane and of the other commands', async () => {
    queue = true
    write('b1', 'x'); hold('b1'); write('b2', 'y'); hold('b2')
    setSlot(PANE, { work: [item('b1'), item('b2')] })
    await beat(7)
    assert.equal(told().length, 2)
    setSlot(PANE, { attentionFor: { slotId: OWNER, value: 'done' }, idleSince: 'T1' })
    await settled()
    assert.deepEqual([delivered.at(-1)!.msg.body.split(' ')[0], cancelled], ['terminou', []])
    const [first, second] = told().map((d) => d.id)
    setSlot(PANE, { work: [item('b1', { end: { how: 'completed', at: 'now' } }), item('b2')] })
    assert.deepEqual(cancelled, [first], 'it ended')
    write('b2', 'yy')
    await beat()
    setSlot(OWNER, { turn: 'idle' })
    assert.deepEqual(cancelled, [first, second], 'it moved, seen when the owner stirs')
  })

  test('a silence that waits stays while its processes work with no output, and goes with the owner', async () => {
    queue = true
    one()
    await beat(7)
    hold('b1', proc({ cpuMs: 90_000 }))
    await beat(5)
    setSlot(OWNER, { turn: 'idle' })
    assert.deepEqual([(await work()).silence?.verdict, cancelled], ['quiet-working', []])
    await setObj('desk', 'd1', 'owner', undefined)
    assert.deepEqual(cancelled, [told()[0]!.id])
  })

  test('agents work: each verdict with its proofs, and the old one is not shown', async () => {
    const plain = 'isso não diz se parou'
    one()
    await beat()
    let r = await work()
    assert.equal(r.silence?.verdict, 'gathering')
    assert.ok(r.text.includes('quieto; o tether ainda junta provas'), r.text)
    hold('b1', proc({ cpuMs: 2200, writes: 112 }))
    await beat()
    r = await work()
    assert.deepEqual([r.silence?.verdict, r.silence?.cpuMs, r.silence?.writes], ['quiet-working', 1200, 12])
    assert.ok(r.text.includes('sem saída nova há 2 min; quieto, mas trabalhando (neste silêncio gastou 1,2 s de processador e fez 12 escritas)'), r.text)
    await beat(6)
    r = await work()
    assert.deepEqual([r.silence?.verdict, r.silence?.still, r.silence?.processes], ['stopped', 6, 1])
    assert.ok(r.text.includes('sem saída nova há 8 min; parado sem explicação: 6 olhadas seguidas sem avanço, 1 processo vivo; investigue'), r.text)
    assert.ok(!r.text.includes(plain))
    held.set(outputOf('b1'), { unread: 'failed' })
    await beat(5)
    r = await work()
    assert.deepEqual([r.silence?.verdict, r.silence?.why], ['unknown', 'failed'])
    assert.ok(r.text.includes('não sei se parou: a olhada nos processos falhou'), r.text)
    mock.timers.tick(1000)
    write('b1', `${SECRET}\nmore\n`)
    r = await work()
    assert.equal(r.silence, undefined, 'a sign after the verdict')
    r = await work()
    assert.ok(r.silence === undefined && r.text.includes(plain), r.text)
    mock.timers.tick(30_000); write('b1', 'moving now\n'); mock.timers.tick(29_000)
    await settled()
    r = await work()
    assert.equal(r.silence?.verdict, 'moving')
    r = await work()
    assert.ok(r.text.includes('sem saída nova há 29 s') && !r.text.includes(plain) && !r.text.includes('quieto'), r.text)
  })

  test('agents work: waiting for input, a command that ended, and one that is not followed', async () => {
    one('Continue? ')
    await beat(2)
    let r = await work()
    assert.equal(r.silence?.verdict, 'waiting-input')
    assert.ok(r.text.includes('parece esperar entrada: a última linha é um pedido, 1 olhada seguida sem avanço; investigue'), r.text)
    setSlot(PANE, { work: [item('b1', { end: { how: 'completed', at: new Date().toISOString() } })] })
    r = await work()
    assert.ok(r.silence === undefined && !r.text.includes('entrada'), r.text)
    setSlot(PANE, { work: [item('b1')] })
    await setObj('pane', PANE, 'hand', { with: 'user', why: 'taken' })
    await work()
    r = await work()
    assert.ok(r.silence === undefined && r.text.includes('isso não diz se parou'), r.text)
  })
})

test('nothing in reach of the file that follows can stop, kill, interrupt or write', () => {
  const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
  const dir = 'extensions/for-agents/daemon'
  const seen = new Set<string>()
  const visit = (f: string): void => {
    if (seen.has(f)) return
    seen.add(f)
    const text = readFileSync(join(root, f), 'utf8')
    assert.doesNotMatch(text, /\bimport\(|\brequire\(|^import\s+['"]/m, f)
    for (const [, type, from] of text.matchAll(/^(?:import|export)\s+(type\s)?(?:[^'"\n;]|\n)*?from\s+['"]([^'"]+)['"]/gm)) {
      if (type) continue // erased
      assert.ok(from!.startsWith('.'), `${f} imports ${from}`)
      visit(relative(root, resolve(root, dirname(f), from!)).replaceAll('\\', '/'))
    }
  }
  visit(`${dir}/work-silence-follow.ts`)
  assert.deepEqual([...seen].sort(), [
    'app/shared/vscode-lifecycle.ts', `${dir}/verbs/work-output.ts`, `${dir}/work-silence-follow.ts`, `${dir}/work-silence-rules.ts`, `${dir}/work-silence.ts`,
    'src/core/faults-redact.ts', 'src/core/redact-args.ts',
  ])
  const code = readFileSync(join(root, dir, 'work-silence-follow.ts'), 'utf8').replace(/^\s*(?:\/\/|\/\*\*|\*).*$/gm, '')
  assert.doesNotMatch(code, /\bprocess\s*[.[]|globalThis|TetherDaemon|\.(?:kill|interrupt|suspend|close|write\w*|rm|rename|appendText|deliver)\s*\(/)
  const used = new Set([...code.matchAll(/\b(?:ports|on)\.(\w+(?:\.\w+)?)/g)].map(([, name]) => name))
  assert.deepEqual([...used].sort(), [
    'desks.onDidChange', 'desks.ready', 'effectiveOf', 'io', 'isThere', 'log', 'objects.onDidChange', 'objects.onDidDrop', 'objects.ready', 'onSlot', 'slots.get', 'slots.list', 'slots.onState',
  ])
})
