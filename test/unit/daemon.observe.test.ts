// RR6 6.1: `attach { observe: true }`, the way a device peeks at a terminal. Proved on a bench tetherd (home under the bench dir,
// a real shell in a PTY, a portal credential of its own; never the person's tether):
// - the observer gets the scrollback, the live output and the PTY's size, and never sets it (the shell itself reports its size);
// - a `resize` from a connection that only observes the slot is refused, and the PTY keeps its size;
// - when the app resizes, the observers (and only they) hear `resized`;
// - the `remote` client attaches only as an observer (nothing else in the message either) and detaches;
// - an observer of the machine is invisible to the app: no state event, the same list, no event of its own;
// - RR6 6.2: the `remote` client types (`input`) only into a slot it observes, with the slot and the keys alone, and the PTY
//   keeps its size; the slot's state (`afar`) says while a remote connection watches it and when keys last came from afar.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { DaemonClient, DaemonError } from '../../src/daemon/client.ts'
import { setPortalCredential } from '../../src/daemon/handshake.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { Recorder, removeHome, sleep, uniquePipe } from './daemon.helpers.ts'
import { benchHome, until } from './remoted.helpers.ts'

const denied = (e: unknown): boolean => e instanceof DaemonError && e.code === 'door-denied'
/** A command that makes the shell print the size its terminal has now, as `<tag>=<cols>x<rows>`. */
const sizeCmd = (tag: string): string => `Write-Output ('${tag}=' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height)\r`

describe('tetherd: attach with observe (RR6 6.1)', () => {
  const home = benchHome('tether-observe-')
  const pipe = uniquePipe(home)
  const cred = randomBytes(32)
  let daemon: Daemon
  let app: Recorder
  let remote: DaemonClient
  let slotId: string
  let seen = ''
  const sizes: { slotId: string; cols: number; rows: number }[] = []
  const appHeard: unknown[] = []
  const logs: string[] = []

  before(async () => {
    const cwd = join(home, 'work')
    mkdirSync(cwd)
    daemon = await startDaemon({ home, pipe, memoryIntervalMs: 0, log: (m) => logs.push(m) })
    setPortalCredential(home, cred)
    remote = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
    remote.on('data', (_id, data) => { seen += data })
    remote.on('resized', (id, cols, rows) => sizes.push({ slotId: id, cols, rows }))
    app = await Recorder.connect(pipe)
    app.client.on('resized', (...a) => appHeard.push(a))
    slotId = (await app.client.request({ t: 'create', kind: 'shell', cwd, start: true })).slot!.slotId
  })
  after(async () => {
    app?.close(); remote?.close(); setPortalCredential(home, undefined)
    await daemon?.close(); await removeHome(home)
  })

  test('(a) the app attaches at 120x30; the observer gets the scrollback, the size and live output, and the PTY keeps 120x30', async () => {
    await app.client.request({ t: 'attach', slotId, cols: 120, rows: 30 })
    app.client.input(slotId, sizeCmd('s1'))
    await app.see(slotId, /s1=120x30/)

    const reply = await remote.request({ t: 'attach', slotId, observe: true })
    assert.deepEqual([reply.cols, reply.rows], [120, 30], 'the reply says the PTY size')
    assert.match(reply.scrollback ?? '', /s1=120x30/, 'the replay is the ring')

    app.client.input(slotId, sizeCmd('s2'))
    await until(() => /s2=120x30/.test(seen) || undefined, 20_000, 'live output with the PTY still at 120x30')
    assert.deepEqual(sizes, [], 'no resize happened, so none was announced')
  })

  test('(b) a resize from a connection that only observes is refused and the PTY does not change', async () => {
    const obs = await Recorder.connect(pipe)
    await obs.client.request({ t: 'attach', slotId, observe: true, cols: 40, rows: 10 })
    await assert.rejects(obs.client.request({ t: 'resize', slotId, cols: 40, rows: 10 }), denied)
    await assert.rejects(remote.request({ t: 'resize', slotId, cols: 40, rows: 10 }), denied, 'and the remote never had a path to it')
    app.client.input(slotId, sizeCmd('s3'))
    await until(() => /s3=120x30/.test(seen) || undefined, 20_000, 'the shell still has 120x30')
    assert.deepEqual(sizes, [])

    // detach works as always: the connection hears nothing more, and is no longer held back from the resize it has no right to anyway
    const heard = (): number => obs.text(slotId).length
    await obs.client.request({ t: 'detach', slotId })
    const at = heard()
    app.client.input(slotId, sizeCmd('s4'))
    await app.see(slotId, /s4=120x30/)
    await sleep(200)
    assert.equal(heard(), at, 'a detached observer gets no more output')
    obs.close()
  })

  test('(c) when the app resizes, the observers hear the new size; a repeat says nothing; the app hears no `resized`', async () => {
    const obs = await Recorder.connect(pipe)
    const mine: [string, number, number][] = []
    obs.client.on('resized', (id, cols, rows) => mine.push([id, cols, rows]))
    await obs.client.request({ t: 'attach', slotId, observe: true })

    await app.client.request({ t: 'resize', slotId, cols: 100, rows: 25 })
    await until(() => sizes.length === 1 || undefined, 5_000, 'the remote observer hears the resize')
    assert.deepEqual(sizes, [{ slotId, cols: 100, rows: 25 }])
    await until(() => mine.length === 1 || undefined, 5_000, 'the second observer hears it too')
    assert.deepEqual(mine, [[slotId, 100, 25]])

    await app.client.request({ t: 'resize', slotId, cols: 100, rows: 25 })
    await app.client.request({ t: 'attach', slotId, cols: 100, rows: 25 })
    app.client.input(slotId, sizeCmd('s5'))
    await until(() => /s5=100x25/.test(seen) || undefined, 20_000, 'the shell has 100x25')
    assert.equal(sizes.length, 1, 'the same size is no news')
    assert.deepEqual(appHeard, [], 'the app is no observer: it never hears `resized`')
    assert.deepEqual((await obs.client.request({ t: 'attach', slotId, observe: true })).cols, 100, 'a later observer is told the size now')
    obs.close()
  })

  test('(d) the remote client attaches only as an observer, and nothing else in the message; detach passes', async () => {
    for (const m of [
      { t: 'attach', slotId, cols: 40, rows: 10 },
      { t: 'attach', slotId },
      { t: 'attach', slotId, observe: false, cols: 40, rows: 10 },
      { t: 'attach', slotId, observe: true, cols: 40, rows: 10 },
      { t: 'attach', slotId, observe: 'yes' },
    ]) await assert.rejects(remote.request(m as never), denied, JSON.stringify(m))
    app.client.input(slotId, sizeCmd('s6'))
    await until(() => /s6=100x25/.test(seen) || undefined, 20_000, 'the refused attaches changed nothing')
    assert.equal(sizes.length, 1)

    await remote.request({ t: 'detach', slotId })
    const at = seen.length
    app.client.input(slotId, sizeCmd('s7'))
    await app.see(slotId, /s7=100x25/)
    await sleep(200)
    assert.equal(seen.length, at, 'after its detach the remote hears no more output')
    assert.equal((await remote.request({ t: 'attach', slotId, observe: true })).rows, 25, 'and it can observe again')
  })

  test('(e) an observer of the machine is invisible to the app: no state event, the same list, nothing delivered to a client that did not ask', async () => {
    const quiet = await Recorder.connect(pipe)
    const obs = await Recorder.connect(pipe)
    const listed = async (): Promise<string> => {
      const s = (await quiet.client.request({ t: 'list' })).slots!.find((x) => x.slotId === slotId)!
      return JSON.stringify({ status: s.status, pid: s.pid, name: s.name, turn: s.turn, attention: s.attention, want: s.want, ptyHost: s.ptyHost, afar: s.afar })
    }
    await app.client.request({ t: 'detach', slotId }) // only the observer is left on the slot
    await remote.request({ t: 'detach', slotId })
    const before = await listed()
    await sleep(300)
    const states = quiet.states.length
    const outputs = app.output.get(slotId)?.length ?? 0

    await obs.client.request({ t: 'attach', slotId, observe: true })
    assert.equal(await listed(), before, 'the list says the same about the slot')
    app.client.input(slotId, sizeCmd('s8')) // input still reaches the PTY and the observer sees it, with nobody attached
    await obs.see(slotId, /s8=100x25/, 20_000)
    await obs.client.request({ t: 'detach', slotId })
    await sleep(300)
    assert.equal(await listed(), before)
    assert.equal(quiet.states.length, states, 'no state event reached the other clients')
    assert.equal(app.output.get(slotId)?.length ?? 0, outputs, 'the detached app got no output on the observer\'s account')
    assert.equal(quiet.text(slotId), '', 'a client that did not attach gets no output')
    quiet.close()
    obs.close()
  })

  test('the app reading the host directly (direct) keeps its way; the observer still gets output and size', async () => {
    const direct = await Recorder.connect(pipe, { direct: true })
    const attached = await direct.client.request({ t: 'attach', slotId, cols: 90, rows: 20 })
    assert.equal(attached.scrollback, undefined, 'a direct client takes the hosted ring from the host')
    const reply = await remote.request({ t: 'attach', slotId, observe: true })
    assert.equal(typeof reply.scrollback, 'string', 'the observer is not direct: it gets the ring from tetherd')
    assert.deepEqual([reply.cols, reply.rows], [90, 20])
    app.client.input(slotId, sizeCmd('s9'))
    await until(() => /s9=90x20/.test(seen) || undefined, 20_000, 'the observer reads the pane while a direct client is attached')
    assert.equal(direct.text(slotId), '', 'tetherd sends the direct client no output')
    direct.close()
  })

  test('(f) RR6 6.2: the remote types only into a slot it observes, with the slot and the keys alone; the PTY keeps its size', async () => {
    const from = logs.length
    await remote.request({ t: 'attach', slotId, observe: true })
    remote.input(slotId, sizeCmd('r1'))
    await until(() => /r1=90x20/.test(seen) || undefined, 20_000, 'the keys from afar ran in the shell, whose terminal kept 90x20')
    assert.equal(sizes.length, 1, 'typing announced no resize')

    // A second pane the remote does not observe: its keys are dropped, the person's own still run.
    const other = (await app.client.request({ t: 'create', kind: 'shell', cwd: join(home, 'work'), start: true })).slot!.slotId
    await app.client.request({ t: 'attach', slotId: other, cols: 100, rows: 25 })
    remote.input(other, `Write-Output ('afar' + 'leak')\r`)
    // Into the observed pane, but with what the rule does not list (a probe) or more keys than one message carries: dropped too.
    remote.input(slotId, `Write-Output ('probe' + 'leak')\r`, { seq: 1, t: [1] } as never)
    remote.input(slotId, `Write-Output ('big' + 'leak')${' '.repeat(5000)}\r`)
    app.client.input(other, `Write-Output ('loc' + 'al')\r`)
    await app.see(other, /local/, 20_000)
    remote.input(slotId, sizeCmd('r2'))
    await until(() => /r2=90x20/.test(seen) || undefined, 20_000, 'the observed pane still takes keys from afar')
    assert.doesNotMatch(app.text(other), /afarleak/, 'the pane the remote does not observe got nothing from it')
    assert.doesNotMatch(seen, /probeleak|bigleak/, 'a message outside the rule wrote nothing')

    // After its detach the same pane takes nothing more from afar.
    await remote.request({ t: 'detach', slotId })
    remote.input(slotId, `Write-Output ('gone' + 'leak')\r`)
    const watcher = await Recorder.connect(pipe)
    await watcher.client.request({ t: 'attach', slotId, observe: true })
    app.client.input(slotId, sizeCmd('r3'))
    await watcher.see(slotId, /r3=90x20/, 20_000)
    assert.doesNotMatch(watcher.text(slotId), /goneleak/)
    watcher.close()
    const refused = logs.slice(from).filter((l) => l === 'remote client: a input outside its reach refused')
    assert.equal(refused.length, 4, 'each dropped message left one line, with the type alone')
    assert.equal(logs.slice(from).some((l) => /leak/.test(l)), false, 'no key reached the log')
  })

  test('(g) the slot\'s state says it is watched from afar and when keys came from afar; it goes out with the last remote observer', async () => {
    const quiet = await Recorder.connect(pipe)
    const afarOf = async (): Promise<unknown> => (await quiet.client.request({ t: 'list' })).slots!.find((x) => x.slotId === slotId)!.afar
    assert.equal(await afarOf(), undefined)
    let from = quiet.states.length
    const since = (): typeof quiet.states => quiet.states.slice(from).filter((s) => s.slotId === slotId)

    await remote.request({ t: 'attach', slotId, observe: true })
    await until(() => since().length > 0 || undefined, 5_000, 'the state after the remote began to watch')
    assert.deepEqual(since()[0]!.afar, {}, 'watched, and nothing typed')
    await sleep(200)
    const told = since().length
    await remote.request({ t: 'attach', slotId, observe: true })
    await sleep(200)
    assert.equal(since().length, told, 'attaching again is no news')

    from = quiet.states.length
    const t0 = Date.now()
    for (let i = 0; i < 20; i++) remote.input(slotId, 'x')
    await until(() => since().some((s) => typeof s.afar?.typedAt === 'number') || undefined, 5_000, 'the state after keys from afar')
    await sleep(300)
    assert.ok(since().every((s) => (s.afar?.typedAt ?? 0) >= t0 - 5), 'the instant is of these keys')
    assert.ok(since().length <= 3, `twenty keys are not twenty events to every client (${since().length})`)
    assert.ok(Number((await afarOf() as { typedAt?: number }).typedAt) >= t0 - 5, 'the list says the same')
    remote.input(slotId, '\x1b') // clears the line the keys left in the shell

    from = quiet.states.length
    await remote.request({ t: 'detach', slotId })
    await until(() => since().length > 0 || undefined, 5_000, 'the state after the remote left')
    assert.equal(since().at(-1)!.afar, undefined)
    assert.equal(await afarOf(), undefined)

    // An observer of the machine (a test client, the app) never lights the mark; the remote's connection closing puts it out.
    const obs = await Recorder.connect(pipe)
    await obs.client.request({ t: 'attach', slotId, observe: true })
    assert.equal(await afarOf(), undefined)
    const second = await DaemonClient.open(pipe, 'remote', { home, cred: cred.toString('hex') })
    await second.request({ t: 'attach', slotId, observe: true })
    assert.deepEqual(await afarOf(), {}, 'watched again, and the instant of the earlier keys did not come back')
    second.close()
    for (let i = 0; i < 50 && (await afarOf()) !== undefined; i++) await sleep(100)
    assert.equal(await afarOf(), undefined, 'a connection that closes stops watching')
    obs.close()
    quiet.close()
  })
})
