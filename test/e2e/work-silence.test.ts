// The clock of the silences with real processes: of three background commands that all went quiet, the one that does nothing is
// told as `stopped` at the sixth comparison and not before, the one that spends processor in silence is never told, the one that
// asks for input is told as waiting; two notices to the owner, with nothing of what was run or printed, and nothing is ended.
// Real: the executor's `io` (with the `holders` query), the files, the processes, the clock, the follow and the notices.
// Made up: the slots, desks, ownership and delivery around them, and the clock's timer and hour.
// Windows only. About a minute (90 s at most). It SPENDS PROCESSOR (one child keeps about a third of a core busy) and opens
// NO WINDOW.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { registerNotices, type NoticesApi } from '../../extensions/for-agents/daemon/notices.ts'
import type { OwnershipStore } from '../../extensions/for-agents/daemon/ownership.ts'
import { ownerIsThere } from '../../extensions/for-agents/daemon/owner.ts'
import { registerSilenceFollow, SilenceFollow, type FollowEvents } from '../../extensions/for-agents/daemon/work-silence-follow.ts'
import { SILENCE_BEAT_MS } from '../../extensions/for-agents/daemon/work-silence.ts'
import type { SilenceVerdict } from '../../extensions/for-agents/daemon/work-silence-rules.ts'
import { effective, type Ownership } from '../../extensions/for-agents/rules.ts'
import type { DaemonIo, DeliveryMessage, DeliveryReceipt, FileHolders } from '../../src/daemon/ext-api.ts'
import { createExecutorIo } from '../../src/daemon/ext-io.ts'
import type { DeskMap, SlotState, SlotWorkItem } from '../../src/daemon/protocol.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { claim, killOwned, stillOurs, type Owned } from '../kill.ts'

const PANE = 'pane-1', OWNER = 'owner-1'
/** Real time between two beats; the clock's hour moves a whole beat each time, on top of the real one. */
const GAP_MS = 2500
const LIMIT_MS = 90_000
/** A child that is left behind ends by itself. */
const ORPHAN_MS = 180_000

const IDS = ['waits', 'burns', 'asks'] as const
type Id = (typeof IDS)[number]

const COMMANDS: Record<Id, { title: string; code: string; stdin: 'ignore' | 'pipe' }> = {
  waits: {
    title: 'Alpha job', stdin: 'ignore',
    code: `process.stdout.write('zebra-waits-marker\\n');setTimeout(()=>process.exit(),${ORPHAN_MS})`,
  },
  burns: {
    title: 'Beta job', stdin: 'ignore',
    code: `process.stdout.write('otter-burns-marker\\n');setInterval(()=>{const t=Date.now();while(Date.now()-t<30);},100);setTimeout(()=>process.exit(),${ORPHAN_MS})`,
  },
  asks: {
    title: 'Gamma job', stdin: 'pipe',
    code: `process.stdout.write('Overwrite? (y/n) ');process.stdin.on('data',()=>process.exit());setTimeout(()=>process.exit(),${ORPHAN_MS})`,
  },
}

test('work silence with real processes: one stopped, one quiet but working, one waiting for input', {
  skip: process.platform !== 'win32' && 'Windows only: `holders` answers `unsupported` elsewhere',
  timeout: LIMIT_MS + 60_000,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tether-silence-'))
  const tasks = join(dir, 'tasks')
  mkdirSync(tasks)
  const outputOf = (id: Id): string => join(tasks, `${id}.output`)

  const executor = createExecutor({ mode: 'worker' })
  const real = createExecutorIo(executor)
  /** The last answer of `holders` for each output, only for the failure messages. */
  const seen = new Map<string, FileHolders>()
  const io: DaemonIo = {
    ...real,
    holders: async (files) => {
      const answers = await real.holders(files)
      files.forEach((f, i) => seen.set(basename(f), answers[i]!))
      return answers
    },
  }

  const children = new Map<Id, ChildProcess>()
  const owned = new Map<Id, Owned>()
  const disposables: { dispose(): void }[] = []
  t.after(async () => {
    for (const d of disposables) d.dispose()
    for (const p of owned.values()) await killOwned(p, { tree: true })
    await executor.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  // ---- the world around the clock ---------------------------------------------------------------

  const slots = new Map<string, SlotState>()
  const onState: ((s: SlotState) => void)[] = []
  const hear = <T>(list: T[]) => (l: T) => { list.push(l); return { dispose: () => { list.splice(list.indexOf(l), 1) } } }
  const never = () => () => ({ dispose: () => {} })
  const setSlot = (slotId: string, patch: Partial<SlotState>): void => {
    const s = { slotId, kind: 'claude', name: slotId, cwd: dir, status: 'running', ...slots.get(slotId), ...patch } as SlotState
    slots.set(slotId, s)
    for (const l of onState) l(s)
  }
  const map = { desks: [{ id: 'd1', name: 'Obra', kind: 'queue', panes: [{ id: PANE, type: 'terminal' }] }], drawer: [] } as unknown as DeskMap
  const ownership: Ownership = { owner: OWNER, since: new Date().toISOString(), givenBy: 'user' }
  const effectiveOf = (id: string) => effective(id === PANE ? { id, owner: ownership } : { id }, undefined, new Set())
  const delivered: { to: string; msg: DeliveryMessage }[] = []
  const logs: string[] = []

  const api = {
    home: dir, io, log: (m: string) => { logs.push(m) }, onSlot: never(),
    slots: { get: (id: string) => slots.get(id), list: () => [...slots.values()], onState: hear(onState) },
    desks: { ready: Promise.resolve(), map: () => map, deskOf: (id: string) => map.desks.find((d) => d.panes.some((p) => p.id === id)), onDidChange: never() },
    objects: { ready: Promise.resolve(), get: () => undefined, set: async () => {}, entries: () => [], onDidChange: never(), onDidDrop: never() },
    delivery: {
      deliver: async (to: string, msg: DeliveryMessage): Promise<DeliveryReceipt> => {
        delivered.push({ to, msg })
        return { id: `r${delivered.length}`, slotId: to, state: 'inside', at: new Date().toISOString() }
      },
      cancel: () => true, onDidDeliver: never(),
    },
    attention: { routeOf: () => undefined },
  } as unknown as NoticesApi & FollowEvents

  // ---- the clock's timer and hour ---------------------------------------------------------------

  let beats = 0
  let pending: { run: () => void } | undefined
  let armed: (() => void) | undefined
  const follow = new SilenceFollow(
    { io, slots: api.slots, effectiveOf, isThere: (owner) => ownerIsThere(api, owner), log: (m) => api.log(m) },
    {
      now: () => Date.now() + beats * SILENCE_BEAT_MS,
      timers: {
        set: (run, ms) => {
          assert.equal(ms, SILENCE_BEAT_MS)
          pending = { run }
          armed?.()
          return pending
        },
        clear: (h) => { if (h === pending) pending = undefined },
      },
    },
  )
  const store = { effectiveOf, ownedPanes: () => [], ownedDesks: () => [] } as unknown as OwnershipStore
  // The order of daemon.ts: the notices listen to the follow before the follow is fed.
  disposables.push(...registerNotices(api, { store, gate: {} as never, silence: follow }))
  disposables.push(...registerSilenceFollow(api, follow))

  // ---- where it is, for the failures ------------------------------------------------------------

  const started = Date.now()
  const dump = (): string => {
    const commands = IDS.map((id) => {
      let size: number | string
      try { size = statSync(outputOf(id)).size } catch (e) { size = (e as Error).message }
      const child = children.get(id)
      return `  ${id}: pid=${child?.pid} exit=${child?.exitCode} signal=${child?.signalCode} size=${size}\n` +
        `    state=${JSON.stringify(follow.state(PANE, id))}\n    holders=${JSON.stringify(seen.get(`${id}.output`))}`
    })
    return [
      `beat ${beats}, ${((Date.now() - started) / 1000).toFixed(1)} s, timer ${pending ? 'armed' : 'not armed'}`,
      ...commands,
      `  notices=${JSON.stringify(delivered.map((d) => ({ to: d.to, body: d.msg.body })))}`,
      `  logs=${JSON.stringify(logs)}`,
    ].join('\n')
  }
  /** `p`, or a failure that says what was being waited for when the time of the whole test ran out. */
  const within = async <T>(what: string, p: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`over ${LIMIT_MS / 1000} s while ${what}\n${dump()}`)), Math.max(0, started + LIMIT_MS - Date.now()))
    })
    try { return await Promise.race([p, late]) } finally { clearTimeout(timer) }
  }
  const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })

  /** Fires the clock's timer and waits for the beat to end, which is when it arms the next one. */
  const beat = async (): Promise<void> => {
    await within(`pausing before beat ${beats + 1}`, sleep(GAP_MS))
    const next = pending
    assert.ok(next, `no timer armed\n${dump()}`)
    pending = undefined
    beats++
    const ended = new Promise<void>((r) => { armed = r })
    next.run()
    await within(`beat ${beats} was running`, ended)
    armed = undefined
  }

  // ---- the three commands -----------------------------------------------------------------------

  for (const id of IDS) {
    const fd = openSync(outputOf(id), 'w')
    let child: ChildProcess
    try {
      child = spawn(process.execPath, ['-e', COMMANDS[id].code, outputOf(id)], { windowsHide: true, stdio: [COMMANDS[id].stdin, fd, fd] })
    } finally { closeSync(fd) }
    child.on('error', (e) => { logs.push(`spawn ${id}: ${e.message}`) })
    children.set(id, child)
    owned.set(id, await within(`claiming ${id}`, claim(child.pid!, { cmdIncludes: basename(dir), what: id })))
  }
  while (IDS.some((id) => statSync(outputOf(id)).size === 0)) await within('waiting for the first output of each', sleep(100))

  setSlot(OWNER, {})
  setSlot(PANE, {
    work: IDS.map((id): SlotWorkItem => ({ id, kind: 'command', title: COMMANDS[id].title, since: new Date().toISOString(), output: outputOf(id) })),
  })

  // ---- the beats --------------------------------------------------------------------------------

  /** The verdict and the comparisons with no advance of each, after the beat just run. */
  const expect = (want: Record<Id, [SilenceVerdict, number]>, notices: number): void => {
    const got = Object.fromEntries(IDS.map((id) => {
      const s = follow.state(PANE, id)
      return [id, [s?.verdict, s?.still]]
    }))
    assert.deepEqual(got, want, dump())
    assert.equal(delivered.length, notices, dump())
  }

  // Beat 1 is the base look; each later one is a comparison.
  await beat()
  expect({ waits: ['gathering', 0], burns: ['gathering', 0], asks: ['gathering', 0] }, 0)
  for (let comparison = 1; comparison <= 5; comparison++) {
    await beat()
    expect({ waits: ['gathering', comparison], burns: ['quiet-working', 0], asks: ['waiting-input', comparison] }, 1)
  }
  await beat()
  expect({ waits: ['stopped', 6], burns: ['quiet-working', 0], asks: ['waiting-input', 6] }, 2)
  for (let more = 0; more < 2; more++) {
    await beat()
    expect({ waits: ['stopped', 6], burns: ['quiet-working', 0], asks: ['waiting-input', 6] }, 2)
  }

  // ---- what was told ----------------------------------------------------------------------------

  for (const { to, msg } of delivered) assert.deepEqual([to, msg.kind, msg.about?.id], [OWNER, 'notice', PANE], dump())
  const [asked, stopped] = delivered.map((d) => d.msg.body.split('\n'))
  assert.deepEqual(asked!.slice(0, 2), [`comando espera entrada · guia ${PANE} · mesa Obra`, 'Comando: Gamma job [asks]'], dump())
  assert.match(asked![2]!, /^Calado há \d+ min; 1 olhada seguida sem avanço; 1 processo vivo\.$/, dump())
  assert.deepEqual(stopped!.slice(0, 2), [`comando parado sem explicação · guia ${PANE} · mesa Obra`, 'Comando: Alpha job [waits]'], dump())
  assert.match(stopped![2]!, /^Calado há \d+ min; 6 olhadas seguidas sem avanço; 1 processo vivo\.$/, dump())
  const hidden = [
    'zebra-waits-marker', 'otter-burns-marker', 'Overwrite', '(y/n)', basename(dir), 'tasks', '.output',
    process.execPath, 'node.exe', 'process.stdout', 'setTimeout', 'setInterval',
  ]
  const spoken = [...delivered.map((d) => d.msg.body), ...logs].join('\n').toLowerCase()
  assert.deepEqual(hidden.filter((h) => spoken.includes(h.toLowerCase())), [], dump())
  assert.deepEqual(logs, [], dump())

  // ---- nothing was ended ------------------------------------------------------------------------

  for (const id of IDS) {
    assert.equal(children.get(id)!.exitCode, null, dump())
    assert.ok(await within(`asking whether ${id} is alive`, stillOurs(owned.get(id)!)), `${id} is gone\n${dump()}`)
  }
})
