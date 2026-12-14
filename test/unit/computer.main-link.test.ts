// The control as Electron main follows it (extensions/computer/main-link.ts) over main's own line to tetherd
// (app/main/ext-daemon.ts): with the window closed (tray) the frame still shows and the shortcut still pauses, with a system
// notification. No screen, no mouse: the daemon, the frame's windows and the timer are fakes.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Reply } from '../../src/daemon/protocol.ts'
import type { RequestBody } from '../../app/shared/api.ts'
import { NO_DAEMON } from '../../app/shared/api.ts'
import { MainExtDaemon, MainExtRequestError } from '../../app/main/ext-daemon.ts'
import type { ComputerState } from '../../extensions/computer/control.ts'
import { FrameDriver } from '../../extensions/computer/frame-rules.ts'
import { ComputerLink, isComputerState, PAUSE_FAILED_TOAST, PAUSED_TOAST, STOPPED_TOAST, STOP_FAILED_TOAST } from '../../extensions/computer/main-link.ts'
import { EVENT_STATE, REQUEST_PAUSE, REQUEST_STATUS, REQUEST_STOP_TURN } from '../../extensions/computer/wire.ts'

const state = (over: Partial<ComputerState> = {}): ComputerState => ({
  control: 'agent', pausedAt: null, person: { active: false, at: null, hook: 'ok' }, turn: null, now: 1_000, ...over,
})
const turn = (until: number | null, name = 'Sonda') => ({ slotId: 's1', name, since: 900, until })

/** A fake tetherd behind main's connection: the computer handlers, a switch for all agents, and a way to fail. */
function daemonRig() {
  let control: ComputerState = state({ turn: turn(4_000) })
  const asked: string[] = []
  const args: unknown[] = []
  let failing = false
  let connected = false
  const ask = async (body: RequestBody): Promise<Reply> => {
    if (!connected) return { t: 'error', id: -1, code: 'bad-request', message: NO_DAEMON }
    const b = body as { t: string; ext: string; name: string; args?: unknown }
    asked.push(`${b.ext}/${b.name}`)
    args.push(b.args)
    if (failing) return { t: 'error', id: 1, code: 'bad-request', message: 'falhou' }
    if (b.name === REQUEST_PAUSE) control = { ...control, control: 'paused', pausedAt: control.now, now: control.now + 1 }
    if (b.name === REQUEST_STOP_TURN) control = { ...control, turn: null, now: control.now + 1 }
    if (b.name === REQUEST_STATUS) return { t: 'ok', id: 1, result: { ...control, last: [{ slotId: 's1', tool: 'ComputerClick' }] } } as Reply
    return { t: 'ok', id: 1, result: control } as Reply
  }
  const ext = new MainExtDaemon(ask)
  return {
    ext, asked, args,
    connect() { connected = true; ext.connected() },
    drop() { connected = false; ext.lost() },
    fail(on: boolean) { failing = on },
    set(s: ComputerState) { control = s },
    emit(s: ComputerState) { control = s; ext.event({ ext: 'computer', name: EVENT_STATE, payload: s }) },
  }
}

/** The extension's main side as main.ts wires it, minus Electron: the window may be open or closed (tray). */
function appRig(rig: ReturnType<typeof daemonRig>, windowOpen = false) {
  const api = rig.ext.apiFor('computer')
  const frame: string[] = []
  const toasts: string[] = []
  const timers = new Set<() => void>()
  let clock = 5_000
  let open = windowOpen
  const driver = new FrameDriver({
    now: () => clock,
    setTimer: fn => { timers.add(fn); return fn },
    clearTimer: h => { timers.delete(h as () => void) },
    show: name => frame.push(`show ${name}`),
    hide: () => frame.push('hide'),
    refresh: () => { void link.status() },
  })
  const link: ComputerLink = new ComputerLink({
    request: (name, a) => api.request(name, a),
    apply: s => driver.update(s),
    windowOpen: () => open,
    toast: title => toasts.push(title),
    log: () => {},
  })
  const subs = [api.onEvent(EVENT_STATE, s => link.event(s)), api.onConnected(() => link.connected()), api.onLost(() => link.lost())]
  return {
    link, driver, frame, toasts, timers,
    setOpen(v: boolean) { open = v },
    tick(ms: number) { clock += ms },
    dispose() { for (const s of subs) s.dispose(); driver.dispose() },
  }
}

const settle = () => new Promise<void>(r => setImmediate(r))

describe('MainExtDaemon: an extension reaches its daemon half from main, window or not', () => {
  test('a request carries the extension id set by the host; a refusal rejects with the code', async () => {
    const bodies: unknown[] = []
    const ext = new MainExtDaemon(async body => { bodies.push(body); return { t: 'error', id: 1, code: 'unknown-request', message: 'não há' } })
    await assert.rejects(ext.apiFor('computer').request('pause'), (e: unknown) => e instanceof MainExtRequestError && e.code === 'unknown-request')
    assert.deepEqual(bodies, [{ t: 'ext-request', ext: 'computer', name: 'pause' }])
  })

  test('events reach only the listeners of that extension and name; disposed listeners hear nothing', () => {
    const ext = new MainExtDaemon(async () => ({ t: 'ok', id: 1 }) as Reply)
    const heard: string[] = []
    const a = ext.apiFor('computer').onEvent<string>('state', p => heard.push(`computer ${p}`))
    ext.apiFor('browser').onEvent<string>('state', p => heard.push(`browser ${p}`))
    ext.event({ ext: 'computer', name: 'state', payload: 'x' })
    ext.event({ ext: 'computer', name: 'action', payload: 'y' })
    a.dispose()
    ext.event({ ext: 'computer', name: 'state', payload: 'z' })
    assert.deepEqual(heard, ['computer x'])
  })

  test('onConnected runs at once when connected and on every new connection; onLost once per loss', () => {
    const ext = new MainExtDaemon(async () => ({ t: 'ok', id: 1 }) as Reply)
    const seen: string[] = []
    ext.apiFor('computer').onConnected(() => seen.push('up'))
    ext.apiFor('computer').onLost(() => seen.push('down'))
    assert.deepEqual(seen, [], 'nothing before a connection')
    ext.connected()
    ext.lost()
    ext.lost()
    ext.connected()
    const late: string[] = []
    ext.apiFor('computer').onConnected(() => late.push('up'))
    assert.deepEqual(seen, ['up', 'down', 'up'])
    assert.deepEqual(late, ['up'], 'a listener that comes while connected runs at once')
  })
})

describe('ComputerLink: the frame and the pause live in main, with the window closed', () => {
  test('in the tray, a turn of an agent shows the frame from the daemon alone', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    assert.deepEqual(app.frame, ['show Sonda'], 'the status asked at connection shows the frame')
    assert.deepEqual(rig.asked, ['computer/status'])
    rig.emit(state({ turn: null, now: 2_000 }))
    assert.deepEqual(app.frame, ['show Sonda', 'hide'], 'the event hides it when the turn ends')
    app.dispose()
  })

  test('the shortcut pauses every agent without a window, and the person is told by a notification', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    await app.link.pause()
    assert.deepEqual(rig.asked, ['computer/status', 'computer/pause'], 'the pause goes straight to the daemon, no renderer')
    assert.equal(app.driver.showing(), undefined, 'paused: the frame goes')
    assert.deepEqual(app.toasts, [PAUSED_TOAST.title])
    app.dispose()
  })

  test('with the window open the pause shows no notification', async () => {
    const rig = daemonRig()
    const app = appRig(rig, true)
    rig.connect()
    await settle()
    await app.link.pause()
    assert.deepEqual(app.toasts, [])
    app.dispose()
  })

  test('a pause that fails with the window closed says so, and the control is asked again', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    rig.fail(true)
    await app.link.pause()
    await settle()
    assert.deepEqual(app.toasts, [PAUSE_FAILED_TOAST.title])
    assert.deepEqual(rig.asked, ['computer/status', 'computer/pause', 'computer/status'])
    app.dispose()
  })

  test('without a connection the pause fails at once and tells the person', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    await app.link.pause()
    assert.deepEqual(app.toasts, [PAUSE_FAILED_TOAST.title])
    assert.deepEqual(rig.asked, [], 'nothing reached a daemon')
    app.dispose()
  })

  test('the shortcut tells the daemon where the pause came from', async () => {
    const rig = daemonRig()
    const app = appRig(rig, true)
    rig.connect()
    await settle()
    await app.link.pause('shortcut')
    assert.deepEqual(rig.args.at(-1), { via: 'shortcut' })
    await app.link.pause('pad')
    assert.deepEqual(rig.args.at(-1), { via: 'pad' })
    app.dispose()
  })

  test('stopTurn asks stopTurn, never pause, and applies the snapshot: the control stays with the agents', async () => {
    const rig = daemonRig()
    const app = appRig(rig, true)
    rig.connect()
    await settle()
    await app.link.stopTurn()
    assert.deepEqual(rig.asked, ['computer/status', 'computer/stopTurn'])
    assert.equal(app.driver.showing(), undefined, 'the turn ended: the frame goes')
    assert.equal(rig.asked.includes('computer/pause'), false)
    assert.deepEqual(app.toasts, [])
    app.dispose()
  })

  test('stopTurn(slotId) sends the slot the frame shows; without one it sends no args', async () => {
    const rig = daemonRig()
    const app = appRig(rig, true)
    rig.connect()
    await settle()
    await app.link.stopTurn('slotA')
    assert.equal(rig.asked.at(-1), 'computer/stopTurn')
    assert.deepEqual(rig.args.at(-1), { slotId: 'slotA' })
    await app.link.stopTurn()
    assert.equal(rig.args.at(-1), undefined)
    app.dispose()
  })

  test('stopTurn with the window closed says the agent was stopped', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    await app.link.stopTurn()
    assert.deepEqual(app.toasts, [STOPPED_TOAST.title])
    app.dispose()
  })

  test('a stopTurn that fails with the window closed says so, and the control is asked again', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    rig.fail(true)
    await app.link.stopTurn()
    await settle()
    assert.deepEqual(app.toasts, [STOP_FAILED_TOAST.title])
    assert.deepEqual(rig.asked, ['computer/status', 'computer/stopTurn', 'computer/status'])
    app.dispose()
  })

  test('a late status answer older than the last event never undoes it', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    rig.emit(state({ control: 'paused', pausedAt: 1_500, turn: null, now: 1_500 }))
    await settle() // the status answer (now 1000) arrives after the event (now 1500)
    assert.equal(app.driver.showing(), undefined, 'still paused, no frame')
    assert.deepEqual(app.frame, [])
    app.dispose()
  })

  test('losing tetherd hides the frame; the next connection asks again and shows it', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    rig.drop()
    assert.equal(app.driver.showing(), undefined)
    rig.set(state({ turn: turn(9_000, 'Outra'), now: 500 }))
    rig.connect()
    await settle()
    assert.equal(app.driver.showing(), 'Outra', 'a restarted daemon (its clock starts over) is believed')
    app.dispose()
  })

  test('the frame keeps only the control: the status answer\'s last actions are dropped', async () => {
    const rig = daemonRig()
    const got: unknown[] = []
    const link = new ComputerLink({ request: (n, a) => rig.ext.apiFor('computer').request(n, a), apply: s => got.push(s), windowOpen: () => false, toast: () => {}, log: () => {} })
    rig.connect()
    await link.status()
    assert.equal(got.length, 1)
    assert.equal('last' in (got[0] as object), false)
  })

  test('isComputerState refuses what is not a snapshot', () => {
    assert.equal(isComputerState(null), false)
    assert.equal(isComputerState({ control: 'x', now: 1, turn: null }), false)
    assert.equal(isComputerState({ control: 'agent', now: 1, turn: { slotId: 's', name: 1, until: null } }), false)
    assert.equal(isComputerState(state({ turn: turn(null) })), true)
  })

  test('one link for the whole app: no timer of its own; the only timer is the frame driver\'s one', async () => {
    const rig = daemonRig()
    const app = appRig(rig, false)
    rig.connect()
    await settle()
    assert.equal(app.timers.size, 1, 'the driver waits for the turn to end')
    await app.link.pause()
    assert.equal(app.timers.size, 0, 'paused: nothing waits')
    app.dispose()
  })
})
