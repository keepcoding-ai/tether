// The app's sync runner (app/main/sync-runner.ts): one cycle at a time, the renderer's saves held while the child runs, the
// debounce after changes, echoes that do not feed back, the child's deadline, the bounded wait at open, the detached push at exit.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  CHANGE_DEBOUNCE_MS, CHILD_CEILING_MS, CHILD_TIMEOUT_MS, ECHO_MS, FLUSH_WAIT_MS, OPEN_WAIT_MS, PERIODIC_MS, SYNC_ARGS, SYNC_EXIT_ARGS,
  SyncRunner, rendererLayoutFlusher, withoutUrls, type ChildLike, type Clock, type SyncRunnerDeps,
  DISCONNECT_ARGS, cliSpawner, connectArgs, passphraseArgs, type SyncState,
} from '../../app/main/sync-runner.ts'
import { SYNC_SIGN } from '../../app/shared/sync-sign.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

const tick = async (n = 10): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>(r => setImmediate(r)) }

test("the CLI the app runs is the person's, also when an agent's pane or process opened the app", async () => {
  const home = tempHome()
  try {
    const cli = join(home, 'env.cjs')
    writeFileSync(cli, "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((k) => /^(TETHER|ELECTRON)_/i.test(k)).sort()))")
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TETHER|ELECTRON)_/i.test(k)))
    const env = { ...base, ELECTRON_RUN_AS_NODE: '1', TETHER_HOME: home, TETHER_USER_DIR: home, TETHER_SLOT_ID: 'aa000001', TETHER_SLOT_KEY: 'chave', tether_agent_process: home, TETHER_AGENT_PROCESS: home }
    const child = cliSpawner({ node: () => process.execPath, cli, cwd: home, env })([], false)
    let out = ''
    child.stdout!.on('data', (d) => { out += String(d) })
    await new Promise<void>((r) => { child.once('close', () => r()) })
    const names = (JSON.parse(out) as string[]).map((k) => k.toUpperCase())
    assert.deepEqual(names, ['TETHER_HOME', 'TETHER_USER_DIR'])
  } finally { await removeHome(home) }
})

class FakeClock implements Clock {
  t = 1_000_000
  private seq = 0
  timers = new Map<number, { at: number; fn: () => void }>()
  now(): number { return this.t }
  setTimeout(fn: () => void, ms: number): unknown { const id = ++this.seq; this.timers.set(id, { at: this.t + ms, fn }); return id }
  clearTimeout(h: unknown): void { this.timers.delete(h as number) }
  async advance(ms: number): Promise<void> {
    const end = this.t + ms
    for (;;) {
      await tick()
      const due = [...this.timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.timers.delete(due[0])
      this.t = Math.max(this.t, due[1].at)
      due[1].fn()
    }
    this.t = end
    await tick()
  }
}

class FakeChild extends EventEmitter implements ChildLike {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  unrefed = false
  readonly pid: number
  readonly args: readonly string[]
  readonly detached: boolean
  constructor(pid: number, args: readonly string[], detached: boolean) { super(); this.pid = pid; this.args = args; this.detached = detached }
  unref(): void { this.unrefed = true }
  /** Ends like `tether sync now --json` does. */
  finish(applied: Record<string, boolean> = {}, ok = true, born: string[] = [], more = false): void {
    this.stdout.emit('data', JSON.stringify({ at: new Date().toISOString(), ok, ...(ok ? {} : { error: { code: 'network', message: 'falhou em https://x.test/r.git' } }), report: ok ? { applied, born, ...(more ? { more } : {}) } : null }))
    this.emit('close', ok ? 0 : 1)
  }
}

function harness(opts: { configured?: boolean; flushAnswers?: boolean } = {}, override: (runner: () => SyncRunner) => Partial<SyncRunnerDeps> = () => ({})) {
  const clock = new FakeClock()
  const children: FakeChild[] = []
  const written: unknown[] = []
  const killed: number[] = []
  const logs: string[] = []
  const lasts: unknown[] = []
  let reloads = 0
  let flushes = 0
  let configured = opts.configured ?? true
  let configChecks = 0
  const deps: SyncRunnerDeps = {
    configExists: async () => { configChecks++; return configured },
    spawnChild: (args, detached) => { const c = new FakeChild(100 + children.length, args, detached); children.push(c); return c },
    kill: async pid => { killed.push(pid); return null },
    flushLayout: () => { flushes++; return opts.flushAnswers === false ? new Promise(() => {}) : Promise.resolve() },
    writeLayout: async l => { written.push(l) },
    reload: () => { reloads++ },
    writeLast: async l => { lasts.push(l) },
    log: l => logs.push(l),
    clock,
  }
  const runner: SyncRunner = new SyncRunner({ ...deps, ...override(() => runner) })
  return {
    runner, clock, children, written, killed, logs, lasts,
    get reloads() { return reloads }, get flushes() { return flushes }, get configChecks() { return configChecks },
    setConfigured: (v: boolean) => { configured = v },
    childNow: async () => { await tick(); const c = children.at(-1); assert.ok(c, 'a child was started'); return c },
  }
}

describe('sync runner: the cycle', () => {
  test('a waiting slot that was born reloads the window without an applied arrangement; slots applied with no birth (a rename) do not', async () => {
    const h = harness()
    const renamed = h.runner.run('link')
    ;(await h.childNow()).finish({ slots: true })
    await renamed
    assert.equal(h.reloads, 0, 'a rename leaves the window alone')
    assert.equal(h.flushes, 1)
    const p = h.runner.run('senha')
    const c = await h.childNow()
    await h.runner.saveLayout({ n: 1 })
    c.finish({ slots: true }, true, ['s1'])
    await p
    assert.equal(h.reloads, 1)
    assert.equal(h.flushes, 3, 'the renderer saves what is pending before the page goes')
    assert.deepEqual(h.written, [{ n: 1 }], 'the save held meanwhile is kept')
  })

  test('the folder of a waiting pane: guarded like a cycle, a cycle follows, and a refusal is told without becoming the last sync', async () => {
    const h = harness()
    const first = h.runner.run('link')
    ;(await h.childNow()).finish()
    await first
    const last = h.runner.state().last
    const refused = h.runner.giveFolder('s1', 'C:\\x')
    const c = await h.childNow()
    assert.deepEqual(c.args, ['sync', 'folder', 's1', 'C:\\x', '--from-app', '--json'])
    c.finish({}, false)
    assert.equal((await refused).ok, false)
    assert.equal(h.runner.state().last, last, 'the last sync stands')
    assert.deepEqual([h.lasts, h.reloads, h.children.length], [[], 0, 2], 'and no cycle follows')

    const given = h.runner.giveFolder('s1', 'C:\\y')
    ;(await h.childNow()).finish({ slots: true, layout: true }, true, ['s1'])
    assert.deepEqual(await given, { ok: true })
    assert.equal(h.reloads, 1)
    const next = await h.childNow()
    assert.deepEqual(next.args, ['sync', 'now', '--from-app', '--json'])
    next.finish()
  })

  test('a birth whose held save fails to reach the disk does not reload: the page still has the arrangement', async () => {
    const h = harness({}, () => ({ writeLayout: async () => { throw new Error('disk full') } }))
    const p = h.runner.run('senha')
    const c = await h.childNow()
    await h.runner.saveLayout({ n: 1 })
    c.finish({ slots: true }, true, ['s1'])
    await p
    assert.equal(h.reloads, 0)
  })

  test('one cycle at a time: requests during a cycle merge into ONE next cycle', async () => {
    const h = harness()
    const first = h.runner.run('link')
    const c1 = await h.childNow()
    assert.deepEqual(c1.args, SYNC_ARGS)
    assert.equal(c1.detached, false)
    assert.equal(h.runner.state().running, true)
    const a = h.runner.run('link')
    const b = h.runner.run('mudança')
    assert.equal(a, b, 'the two requests share the following cycle')
    assert.equal(h.children.length, 1, 'no second child while the first runs')
    c1.finish()
    assert.equal((await first)?.ok, true)
    const c2 = await h.childNow()
    assert.equal(h.children.length, 2)
    c2.finish()
    const r = await a
    assert.equal(r?.ok, true)
    assert.equal(r?.reason, 'link', 'the first request names the merged cycle')
    await tick()
    assert.equal(h.children.length, 2)
    assert.equal(h.runner.state().running, false)
    assert.equal(h.flushes, 2, 'each cycle asks the renderer to save first')
  })

  test('without sync.json nothing starts: one existence check and no child, no flush', async () => {
    const h = harness({ configured: false })
    assert.equal(await h.runner.run('periódico'), undefined)
    h.runner.changed('layout')
    await h.clock.advance(CHANGE_DEBOUNCE_MS)
    assert.equal(h.children.length, 0)
    assert.equal(h.flushes, 0)
    assert.equal(h.configChecks, 2)
    assert.deepEqual(h.runner.state(), { connected: false, running: false, last: null })
    assert.equal(h.runner.pushOnExit(), false)
    assert.equal(h.children.length, 0)
  })

  test('hold: saves during the child are kept (only the last) and written when the arrangement was not applied', async () => {
    const h = harness()
    const p = h.runner.run('link')
    const c = await h.childNow()
    await h.runner.saveLayout({ n: 1 })
    await h.runner.saveLayout({ n: 2 })
    assert.deepEqual(h.written, [], 'nothing reaches the disk while the child runs')
    c.finish({ settings: true })
    await p
    assert.deepEqual(h.written, [{ n: 2 }])
    assert.equal(h.reloads, 0)
  })

  test('hold: the arrangement applied by the child drops the held save and reloads the window', async () => {
    const h = harness()
    const p = h.runner.run('link')
    const c = await h.childNow()
    await h.runner.saveLayout({ n: 1 })
    c.finish({ layout: true })
    const r = await p
    assert.equal(r?.report?.applied?.layout, true)
    assert.deepEqual(h.written, [])
    assert.equal(h.reloads, 1)
    assert.ok(h.logs.some(l => l.includes('descartada')))
  })

  test('the flush\'s own save is written at once and is not a change', async () => {
    // The renderer answers the flush by saving (preload: the answer goes after saveLayout resolved).
    const h = harness({}, runner => ({ flushLayout: () => runner().saveLayout({ flushed: true }) }))
    const p = h.runner.run('link')
    const c = await h.childNow()
    assert.deepEqual(h.written, [{ flushed: true }], 'written before the child starts, not held')
    c.finish()
    await p
    await h.clock.advance(CHANGE_DEBOUNCE_MS + 1)
    assert.equal(h.children.length, 1, 'no cycle fed by the flush save')
    assert.equal(h.runner.pushOnExit(), false, 'nor a pending change at exit')
  })

  test('a renderer that never answers the flush delays the cycle by at most FLUSH_WAIT_MS', async () => {
    const h = harness({ flushAnswers: false })
    const p = h.runner.run('link')
    await tick()
    assert.equal(h.children.length, 0)
    await h.clock.advance(FLUSH_WAIT_MS)
    const c = await h.childNow()
    c.finish()
    assert.equal((await p)?.ok, true)
  })

  test('a child past its deadline is killed by pid and the failure is recorded (and left for a waiting terminal)', async () => {
    const h = harness()
    const p = h.runner.run('link')
    const c = await h.childNow()
    await h.runner.saveLayout({ held: true })
    await h.clock.advance(CHILD_TIMEOUT_MS)
    const r = await p
    assert.deepEqual(h.killed, [c.pid])
    assert.equal(r?.ok, false)
    assert.equal(r?.error?.code, 'timeout')
    assert.equal(h.runner.state().last?.error?.code, 'timeout')
    assert.equal(h.runner.state().running, false)
    assert.deepEqual(h.written, [{ held: true }], 'the hold is released even on failure')
    assert.equal(h.lasts.length, 1)
  })

  test('a child that signs lives past the limit of silence, up to the ceiling; the held save is written when it is killed', async () => {
    const h = harness()
    const p = h.runner.run('link')
    const c = await h.childNow()
    await h.runner.saveLayout({ held: true })
    const half = CHILD_TIMEOUT_MS / 2
    for (let t = half; t < CHILD_CEILING_MS; t += half) { await h.clock.advance(half); c.stderr.emit('data', `${SYNC_SIGN}\n`) }
    assert.deepEqual([h.killed, h.written], [[], []])
    await h.clock.advance(half)
    const r = await p
    assert.deepEqual([h.killed, h.written], [[c.pid], [{ held: true }]])
    assert.equal(r?.error?.code, 'timeout')
    assert.match(r?.error?.message ?? '', /continua de onde esta parou/)
  })

  test('the sign of life is never the message, also when it is the last line or comes in pieces', async () => {
    for (const said of [['tether: algo deu errado\n', `${SYNC_SIGN}\n`], [SYNC_SIGN.slice(0, 5), `${SYNC_SIGN.slice(5)}\ntether: algo deu errado\n`]]) {
      const h = harness()
      const p = h.runner.run('link')
      const c = await h.childNow()
      for (const s of said) c.stderr.emit('data', s)
      c.emit('close', 1)
      assert.equal((await p)?.error?.message, 'algo deu errado')
    }
  })

  test('a cycle that left a part to send: another follows at once, the held save is written between them, and the exit sends the rest', async () => {
    const h = harness()
    const p = h.runner.run('link')
    const c = await h.childNow()
    await h.runner.saveLayout({ n: 1 })
    c.finish({}, true, [], true)
    await p
    const next = await h.childNow()
    assert.equal(h.children.length, 2)
    assert.deepEqual(h.written, [{ n: 1 }])
    next.finish({}, true, [], true)
    await tick()
    h.runner.stop()
    ;(await h.childNow()).finish({}, true, [], true)
    await tick()
    assert.equal(h.children.length, 3, 'no more cycles once the app leaves')
    assert.equal(h.runner.pushOnExit(), true)
  })

  test('a failing child does not throw: logged without its URL, kept in memory; the child wrote its own sync-last.json', async () => {
    const h = harness()
    const p = h.runner.run('periódico')
    const c = await h.childNow()
    c.finish({}, false)
    const r = await p
    assert.equal(r?.ok, false)
    assert.equal(r?.error?.code, 'network')
    const line = h.logs.find(l => l.startsWith('sync: periódico: falhou'))
    assert.ok(line)
    assert.ok(!line.includes('https://'), line)
    assert.equal(h.lasts.length, 0)
  })

  test('a child that cannot start (no node) is a failure, not an exception', async () => {
    const h = harness({}, () => ({ spawnChild: () => { throw new Error('não encontrei o node') } }))
    const r = await h.runner.run('link')
    assert.equal(r?.ok, false)
    assert.equal(r?.error?.code, 'spawn')
  })

  test('stdout without a report (a lock held elsewhere): the stderr line is the message', async () => {
    const h = harness()
    const p = h.runner.run('link')
    const c = await h.childNow()
    c.stderr.emit('data', 'tether: outra sincronização está em curso\n')
    c.emit('close', 1)
    const r = await p
    assert.equal(r?.error?.code, 'child')
    assert.equal(r?.error?.message, 'outra sincronização está em curso')
  })
})

describe('sync runner: when it runs', () => {
  test('debounce: one cycle CHANGE_DEBOUNCE_MS after the LAST change', async () => {
    const h = harness()
    await h.runner.saveLayout({ a: 1 })
    await h.clock.advance(20_000)
    h.runner.changed('profiles')
    await h.clock.advance(20_000)
    assert.equal(h.children.length, 0, 'the second change pushed the cycle back')
    h.runner.settingsChanged(['window'])
    await h.clock.advance(CHANGE_DEBOUNCE_MS - 20_000)
    const c = await h.childNow()
    assert.equal(h.children.length, 1)
    c.finish()
    await tick()
    assert.equal(h.runner.state().last?.reason, 'mudança')
  })

  test('machine-local settings (window geometry) never schedule a cycle', async () => {
    const h = harness()
    h.runner.settingsChanged(['window', 'trayNoticeShown', 'extensionState.x'])
    await h.clock.advance(CHANGE_DEBOUNCE_MS * 2)
    assert.equal(h.children.length, 0)
    h.runner.settingsChanged(['window', 'theme'])
    await h.clock.advance(CHANGE_DEBOUNCE_MS)
    assert.equal(h.children.length, 1)
  })

  test('echo: what the child wrote (settings, keybindings, the reloaded arrangement) does not feed a new cycle', async () => {
    const h = harness()
    const p = h.runner.run('periódico')
    const c = await h.childNow()
    h.runner.settingsChanged(['theme']) // the watcher saw the child's write while it ran
    c.finish({ settings: true, keybindings: true, layout: true })
    await p
    h.runner.settingsChanged(['theme']) // ... or right after
    h.runner.changed('keybindings')
    await h.runner.saveLayout({ reloaded: true })
    await h.clock.advance(CHANGE_DEBOUNCE_MS * 2)
    assert.equal(h.children.length, 1, 'no cycle fed by its own writes')
    // After the echo window, a change is a change again.
    await h.clock.advance(ECHO_MS)
    h.runner.changed('settings')
    await h.clock.advance(CHANGE_DEBOUNCE_MS)
    assert.equal(h.children.length, 2)
  })

  test('a change of a kind the cycle did NOT apply, made while it ran, schedules the next cycle', async () => {
    const h = harness()
    const p = h.runner.run('periódico')
    const c = await h.childNow()
    h.runner.changed('profiles')
    c.finish({ settings: true })
    await p
    await h.clock.advance(CHANGE_DEBOUNCE_MS)
    assert.equal(h.children.length, 2)
  })

  test('what an extension wrote: one cycle after the last; written while one runs, another follows, whatever that one applied', async () => {
    const h = harness()
    h.runner.changed('extensions')
    await h.clock.advance(CHANGE_DEBOUNCE_MS - 1)
    h.runner.changed('extensions')
    await h.clock.advance(CHANGE_DEBOUNCE_MS - 1)
    assert.equal(h.children.length, 0)
    await h.clock.advance(1)
    const c = await h.childNow()
    h.runner.changed('extensions')
    c.finish({ profiles: true, layout: true, slots: true, settings: true, keybindings: true, habits: true })
    await h.clock.advance(CHANGE_DEBOUNCE_MS)
    assert.equal(h.children.length, 2)
  })

  test('with the sync off a write of an extension costs one existence check', async () => {
    const h = harness({ configured: false })
    for (let i = 0; i < 50; i++) h.runner.changed('extensions')
    await h.clock.advance(CHANGE_DEBOUNCE_MS)
    assert.deepEqual([h.configChecks, h.children.length, h.flushes], [1, 0, 0])
    assert.equal(h.runner.pushOnExit(), false)
  })

  test('periodic: every PERIODIC_MS after open', async () => {
    const h = harness()
    const open = h.runner.atOpen()
    ;(await h.childNow()).finish()
    assert.equal(await open, 'done')
    await h.clock.advance(PERIODIC_MS)
    ;(await h.childNow()).finish()
    await h.clock.advance(PERIODIC_MS)
    ;(await h.childNow()).finish()
    assert.equal(h.children.length, 3)
    assert.equal(h.runner.state().last?.reason, 'periódico')
  })

  test('open: the window waits at most OPEN_WAIT_MS; the cycle goes on and reloads if it applied the arrangement', async () => {
    const h = harness()
    const open = h.runner.atOpen()
    const c = await h.childNow()
    await h.clock.advance(OPEN_WAIT_MS)
    assert.equal(await open, 'timeout')
    assert.equal(h.runner.state().running, true)
    c.finish({ layout: true })
    await tick()
    assert.equal(h.reloads, 1)
    assert.equal(h.runner.state().running, false)
  })

  test('open without sync.json returns at once', async () => {
    const h = harness({ configured: false })
    assert.equal(await h.runner.atOpen(), 'done')
    assert.equal(h.children.length, 0)
  })
})

describe('sync runner: exit', () => {
  test('nothing changed since the last good cycle: no child at exit', async () => {
    const h = harness()
    const p = h.runner.run('abertura')
    ;(await h.childNow()).finish()
    await p
    assert.equal(h.runner.pushOnExit(), false)
    assert.equal(h.children.length, 1)
  })

  test('a change since the last good cycle: a detached child, unref\'d, not waited for; no more cycles afterwards', async () => {
    const h = harness()
    const p = h.runner.run('abertura')
    ;(await h.childNow()).finish()
    await p
    await h.runner.saveLayout({ moved: true })
    h.runner.stop()
    assert.equal(h.runner.pushOnExit(), true)
    const c = h.children.at(-1)!
    assert.deepEqual(c.args, SYNC_EXIT_ARGS)
    assert.equal(c.detached, true)
    assert.equal(c.unrefed, true)
    assert.equal(h.runner.pushOnExit(), false, 'once')
    await h.clock.advance(PERIODIC_MS + CHANGE_DEBOUNCE_MS)
    assert.equal(h.children.length, 2)
  })

  test('what an extension wrote is pending at exit: after the last cycle, during the one that runs, and while the app leaves', async () => {
    for (const when of ['after', 'during', 'leaving']) {
      const h = harness()
      const p = h.runner.run('abertura')
      const c = await h.childNow()
      if (when === 'during') h.runner.changed('extensions')
      else { c.finish(); await p }
      if (when === 'after') h.runner.changed('extensions')
      h.runner.stop()
      if (when === 'leaving') h.runner.changed('extensions')
      assert.equal(h.runner.pushOnExit(), true, when)
    }
  })

  test('a failed last cycle leaves the change pending for the exit push', async () => {
    const h = harness()
    await h.runner.saveLayout({ moved: true })
    const p = h.runner.run('link')
    ;(await h.childNow()).finish({}, false)
    await p
    assert.equal(h.runner.pushOnExit(), true)
  })

  test('stop during a cycle writes the held save (the person\'s latest arrangement is not lost)', async () => {
    const h = harness()
    void h.runner.run('link')
    await h.childNow()
    await h.runner.saveLayout({ last: true })
    h.runner.stop()
    await tick()
    assert.deepEqual(h.written, [{ last: true }])
    await h.runner.saveLayout({ later: true })
    assert.deepEqual(h.written, [{ last: true }, { later: true }], 'nobody would write one held now')
  })
})

describe('sync runner: helpers', () => {
  test('withoutUrls cuts URLs and scp-like remotes', () => {
    assert.equal(withoutUrls('falhou em https://user:tok@x.test/r.git agora'), 'falhou em <url> agora')
    assert.equal(withoutUrls('git@github.com:me/repo.git recusou'), '<url> recusou')
  })

  test('rendererLayoutFlusher: answered by id, false without a window or an answer', async () => {
    const ipc = new EventEmitter()
    let sent: number | undefined
    const win = { send: (_ch: string, id: number) => { sent = id } }
    let target: typeof win | undefined = win
    const flush = rendererLayoutFlusher({ on: (ch, fn) => ipc.on(ch, fn) }, () => target, 30)
    const p = flush()
    assert.equal(typeof sent, 'number')
    ipc.emit('tether:layout-flushed', {}, sent)
    assert.equal(await p, true)
    assert.equal(await flush(), false, 'no answer: false after the wait')
    target = undefined
    assert.equal(await flush(), false)
  })
})

describe('sync runner: connect, disconnect and the change event', () => {
  test('connect runs `sync connect <url> --from-app --json` in the guarded cycle without sync.json, and then is connected', async () => {
    const h = harness({ configured: false })
    const states: SyncState[] = []
    h.runner.onDidChange(s => states.push(s))
    const p = h.runner.connect('https://git.test/me/perfil.git')
    const c = await h.childNow()
    assert.deepEqual(c.args, connectArgs('https://git.test/me/perfil.git'))
    assert.equal(h.flushes, 1, 'the renderer saves first, as in `now`')
    assert.equal(h.runner.state().running, true)
    h.setConfigured(true) // the CLI wrote sync.json
    c.finish({ layout: true })
    const r = await p
    assert.equal(r?.ok, true)
    assert.equal(r?.reason, 'conexão')
    assert.equal(h.reloads, 1, 'an applied arrangement reloads the window')
    assert.equal(h.runner.state().connected, true)
    assert.ok(states.some(s => s.running), 'running was announced')
    assert.deepEqual(states.at(-1), { connected: true, running: false, last: r })
  })

  test('a failed connect keeps the one-line message of the CLI', async () => {
    const h = harness({ configured: false })
    const p = h.runner.connect('https://git.test/x.git')
    const c = await h.childNow()
    c.stderr.emit('data', 'tether: esta máquina já está conectada a https://***@git.test/y.git; rode "tether sync disconnect" antes de trocar\n')
    c.emit('close', 1)
    const r = await p
    assert.equal(r?.ok, false)
    assert.match(r?.error?.message ?? '', /^esta máquina já está conectada/)
  })

  test('disconnect runs `sync disconnect`, forgets the last result and announces it', async () => {
    const h = harness()
    const p1 = h.runner.run('link'); (await h.childNow()).finish(); await p1
    const states: SyncState[] = []
    h.runner.onDidChange(s => states.push(s))
    const p = h.runner.disconnect()
    const c = await h.childNow()
    assert.deepEqual(c.args, DISCONNECT_ARGS)
    h.setConfigured(false)
    c.stdout.emit('data', 'Desconectado. Os seus arquivos e a pasta de sincronização ficaram como estão.\n')
    c.emit('close', 0)
    assert.deepEqual(await p, { ok: true, message: 'Desconectado. Os seus arquivos e a pasta de sincronização ficaram como estão.' })
    assert.deepEqual(h.runner.state(), { connected: false, running: false, last: null })
    assert.deepEqual(states.at(-1), { connected: false, running: false, last: null })
  })

  test('a request during disconnect waits for it (and then finds no sync.json)', async () => {
    const h = harness()
    const p = h.runner.disconnect()
    const c = await h.childNow()
    const during = h.runner.run('mudança')
    h.setConfigured(false)
    c.emit('close', 0)
    await p
    assert.equal(await during, undefined)
    assert.equal(h.children.length, 1)
  })
})

describe('sync runner: the passphrase', () => {
  test('the secrets go on the child\'s stdin, never in its args; the outcome keeps its code; the last cycle is left as it was', async () => {
    let stdin = ''
    let piped: boolean | undefined
    const children: FakeChild[] = []
    const h = harness({}, () => ({
      spawnChild: (args, detached, input) => {
        piped = input
        const c = new FakeChild(500 + children.length, args, detached) as FakeChild & { stdin: ChildLike['stdin'] }
        c.stdin = { end: (d: string) => { stdin += d }, on: () => undefined }
        children.push(c)
        return c
      },
    }))
    const input = JSON.stringify({ passphrase: 'segredo-da-pessoa' })
    const p = h.runner.passphrase('unlock', input)
    await tick()
    const c = children.at(-1)!
    assert.deepEqual(c.args, passphraseArgs('unlock'))
    assert.ok(!c.args.join(' ').includes('segredo'))
    assert.equal(piped, true)
    assert.equal(stdin, input)
    c.stdout.emit('data', JSON.stringify({ ok: false, op: 'unlock', error: { code: 'wrong-passphrase', message: 'a senha da sincronização não confere.' } }))
    c.emit('close', 1)
    assert.deepEqual(await p, { ok: false, code: 'wrong-passphrase', message: 'a senha da sincronização não confere.' })
    assert.equal(h.runner.state().last, null)
    assert.ok(h.logs.every(l => !l.includes('segredo')))
    assert.ok(h.logs.some(l => l.includes('senha (unlock): falhou: wrong-passphrase')))
    assert.deepEqual(h.lasts, [], 'no sync-last.json written for it')
  })
})
