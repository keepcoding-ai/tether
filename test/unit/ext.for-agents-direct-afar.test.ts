// The Direto on a phone, the whole road in one process: the faces of extensions/for-agents/renderer/direct.ts, the page's
// `window.tether` (remote/web/src/afar/api.ts and talk.ts) and a real House with its queue, its holds and its projector;
// only the relay and tetherd are fakes. A face is mounted and disposed here as the app's pane does it (app/renderer/panel.ts
// `syncFace`: `provider.mount` when its host is on screen, `unmountFace` → `view.dispose()` when it leaves).
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { Reply } from '../../src/daemon/protocol.ts'
import { DIRECT_OPEN_PER_DEVICE } from '../../src/remote/direct.ts'
import type { DirectRequestFn } from '../../src/remoted/direct.ts'
import { pipeReads } from '../../src/remoted/reads.ts'
import { manifests } from '../../extensions/index.manifests.ts'
import type { direct } from '../../extensions/for-agents/renderer/direct.ts'
import { afarApi, type AfarSession } from '../../remote/web/src/afar/api.ts'
import { ORIGIN, registerAndUnlock } from './remoted.authenticator.ts'
import { startHouseBench, type HouseBench } from './remoted.house-bench.ts'
import { until, type DeviceSession } from './remoted.helpers.ts'
import { FakeElement, loadView, page } from './support/channel-dom.ts'

globalThis.matchMedia ??= (() => ({ matches: true, addEventListener: () => {} })) as never
const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** tetherd and its for-agents extension: readers per slot of the portal's one connection, and each agent's lines. */
const readers = new Map<string, number>()
const lines = new Map<string, string[]>()
const opened: string[] = []
/** Holds the answers of `direct.open` back (the reader is counted at once, as the extension counts it). */
let gate: Promise<void> | undefined
let failOpen = false
const eventOf = (text: string, i: number): Record<string, unknown> => ({ id: `e${i}`, kind: 'agent', text, pos: (i + 1) * 1024, at: '2026-12-29T10:00:00.000Z' })
const request: DirectRequestFn = async (body) => {
  const slot = String(body.args.slot)
  if (body.name === 'direct.open') {
    if (failOpen) throw new Error('tetherd is away')
    opened.push(slot)
    readers.set(slot, (readers.get(slot) ?? 0) + 1)
    if (gate) await gate
    return { result: { readers: 1, degraded: false, found: true } }
  }
  if (body.name === 'direct.close') {
    const n = (readers.get(slot) ?? 0) - 1
    if (n > 0) readers.set(slot, n)
    else readers.delete(slot)
    return { result: {} }
  }
  if (body.name === 'direct.read') return { result: { events: (lines.get(slot) ?? []).map(eventOf), cursor: null, degraded: false } }
  return { result: { state: 'idle' } }
}

type Spec = { mount(host: FakeElement, paneId: string): { dispose(): void } }
/** A pane of the app: its face is on screen (`show`) or not. */
interface Pane { host: FakeElement; view: { dispose(): void } | undefined; show(): void; hide(): void }

describe('the Direto on a phone: faces, the page and the house', () => {
  let bench: HouseBench
  let s: DeviceSession
  let spec: Spec
  let extension: { dispose(): void }[] = []
  let forwarded = 0
  let hadTether: unknown
  const panes = new Map<string, Pane>()
  const win = (): { tether?: unknown } => ((globalThis as { window?: object }).window ?? globalThis) as { tether?: unknown }

  const pane = (slot: string): Pane => {
    let p = panes.get(slot)
    if (p) return p
    const host = new FakeElement('div')
    page.body.append(host)
    const made: Pane = {
      host, view: undefined,
      show() { made.view ??= spec.mount(host, slot) },
      hide() { made.view?.dispose(); made.view = undefined; host.replaceChildren() },
    }
    panes.set(slot, p = made)
    return p
  }
  const bar = (slot: string): FakeElement | null => pane(slot).host.querySelector('.fa-stopped')
  const barred = (): string[] => [...panes.keys()].filter((k) => bar(k) !== null)
  const shows = (slot: string, text: string): boolean => (pane(slot).host.querySelector('.ch-msg') ? pane(slot).host.textContent.includes(text) : false)
  /** The agent says something: the house hands it to the devices that hold this Direto open. */
  const says = (slot: string, text: string): void => {
    const all = [...(lines.get(slot) ?? []), text]
    lines.set(slot, all)
    bench.house.extEvent('for-agents', 'direct.events', { slot, events: [eventOf(text, all.length - 1)] })
  }
  const held = (): number => bench.house.directLoad().held
  const settled = async (): Promise<void> => { for (let i = 0; i < 4; i++) await tick() }
  const followed = async (slot: string, text: string): Promise<void> => {
    says(slot, text)
    await until(() => shows(slot, text) || undefined, 3_000, `"${text}" on the pane of ${slot}`)
  }
  const closeAll = async (): Promise<void> => {
    for (const p of panes.values()) p.hide()
    await settled()
    panes.clear()
    page.body.replaceChildren()
    opened.length = 0
  }

  before(async () => {
    bench = await startHouseBench({ origin: ORIGIN, directRequest: request, reads: pipeReads(request), limits: { hsPerTicketPerMin: 1_000 } })
    await registerAndUnlock(bench.fresh, bench.device.kD.pub)
    s = bench.fresh
    const session = { ended: undefined, sessionId: new Uint8Array(16), request: (op: number, body: Record<string, unknown>) => s.request(op, body) } as unknown as AfarSession
    const api = afarApi({ house: 'h', kept: {}, save: async () => {}, manifests, active: [], houseName: 'Casa', prover: {} as never, onLocked: () => {}, reconnect: () => {} } as never)
    api.up(session)
    const feed = setInterval(() => { for (const e of s.events.slice(forwarded)) { forwarded++; api.event(e.evt, e.body as Record<string, unknown>) } }, 10)
    extension.push({ dispose: () => clearInterval(feed) })

    const mod = await loadView<{ direct: typeof direct }>('extensions/for-agents/renderer/direct.ts')
    const none = (): { dispose(): void } => ({ dispose() {} })
    const ui = {
      extensions: { on: () => manifests },
      panes: {
        registerFace: (_id: string, made: Spec) => { spec = made; return none() }, tabMenu: none, describe: () => ({ agent: 'claude' }),
        faceOf: () => undefined, setFace() {}, personEmblem: () => undefined, onDidChangeMarks: none, peek() {}, identityMenu() {},
      },
      agents: { get: () => undefined, nameOf: (id: string) => id },
      commands: { registerCommand: none, run: async () => 'ran' },
      daemon: {
        // What the app's screen does with `ui.daemon`, over the page's `window.tether`.
        request: async (name: string, args: Record<string, unknown>) => {
          const r = await api.tether.request({ t: 'ext-request', ext: 'for-agents', name, args } as never) as Reply & { result?: unknown; message?: string }
          if (r.t !== 'ok') throw new Error(r.message)
          return r.result
        },
        onEvent: (name: string, listener: (payload: unknown) => void) => {
          const off = api.tether.onEvent((e) => { if (e.t === 'ext-event' && e.ext === 'for-agents' && e.name === name) listener(e.payload) })
          return { dispose: off }
        },
      },
      settings: { get: () => undefined },
      desks: { tree: () => ({ desks: [] }), onDidChangeTree: none },
      links: { follow() {}, resolvePath: () => undefined, showMenu() {}, element: () => new FakeElement('a') },
      menus: { context() {} }, dialogs: { ask: async () => ({}) }, toast: { show() {} }, shell: { writeClipboard() {} },
      keybindings: { table: () => ({ bindingsOf: () => [], hint: () => '' }) },
      test: { expose() {} },
    }
    hadTether = win().tether
    win().tether = { onUi() {}, getUi: () => new Promise(() => {}) }
    extension.push(...mod.direct(ui as never))
  })
  after(async () => {
    for (const p of panes.values()) p.hide()
    for (const d of extension.reverse()) d.dispose()
    extension = []
    win().tether = hadTether
    await bench?.stop()
  })

  test('one face on screen at a time, nine in turn: the house holds one, lets none go, and going back follows by itself', async () => {
    for (let i = 0; i <= DIRECT_OPEN_PER_DEVICE; i++) {
      const slot = `a${i}`
      pane(slot).show()
      await followed(slot, `oi de ${slot}`)
      await until(() => held() === 1 || undefined, 2_000, 'one held')
      pane(slot).hide()
      await until(() => held() === 0 || undefined, 2_000, 'the hidden face closed at the house')
    }
    assert.equal(readers.size, 0)
    lines.set('a0', [...lines.get('a0')!, 'dito enquanto fora'])
    pane('a0').show()
    await until(() => shows('a0', 'dito enquanto fora') || undefined, 3_000, 'the newest page')
    await followed('a0', 'dito depois de voltar')
    assert.deepEqual([barred(), readers.get('a0'), held()], [[], 1, 1])
    await closeAll()
  })

  test('nine faces on screen: the bar is on the one used longest ago and nowhere else; the tap follows it and moves the bar on', async () => {
    for (let i = 0; i <= DIRECT_OPEN_PER_DEVICE; i++) { pane(`b${i}`).show(); await followed(`b${i}`, `oi de b${i}`) }
    await until(() => bar('b0') ?? undefined, 3_000, 'the bar of b0')
    assert.deepEqual(barred(), ['b0'])
    assert.match(bar('b0')!.textContent, /parou de se atualizar/)
    bar('b0')!.querySelector('button')!.click()
    await until(() => bar('b1') ?? undefined, 3_000, 'the bar of b1')
    await settled()
    assert.deepEqual([barred(), held()], [['b1'], DIRECT_OPEN_PER_DEVICE])
    await followed('b0', 'b0 de volta')
    // Its face unmounted and mounted again: the new one has no bar, and follows.
    pane('b1').hide()
    pane('b1').show()
    await followed('b1', 'b1 montada de novo')
    assert.equal(bar('b1'), null)
    await closeAll()
    assert.deepEqual([held(), readers.size], [0, 0])
  })

  test('a tap that does not reach the house leaves the bar where it was', async () => {
    for (let i = 0; i <= DIRECT_OPEN_PER_DEVICE; i++) { pane(`c${i}`).show(); await followed(`c${i}`, `oi de c${i}`) }
    await until(() => bar('c0') ?? undefined, 3_000, 'the bar of c0')
    failOpen = true
    bar('c0')!.querySelector('button')!.click()
    await settled()
    failOpen = false
    assert.ok(bar('c0'), 'not followed, so it still says so')
    bar('c0')!.querySelector('button')!.click()
    await followed('c0', 'c0 de volta')
    assert.equal(bar('c0'), null)
    await closeAll()
  })

  test('a face that leaves and comes back while its open is on the way is followed, and the house holds it once', async () => {
    let land!: () => void
    gate = new Promise((r) => { land = r })
    pane('d0').show()
    await until(() => opened.includes('d0') || undefined, 2_000, 'the first open at tetherd')
    pane('d0').hide()
    pane('d0').show()
    await tick(100)
    gate = undefined
    land()
    await settled()
    assert.deepEqual([held(), readers.get('d0')], [1, 1])
    await followed('d0', 'd0 na tela')
    await closeAll()
    assert.deepEqual([held(), readers.size], [0, 0])
  })

  test('shown, hidden, shown and hidden before the house answered anything: nothing stays open there', async () => {
    let land!: () => void
    gate = new Promise((r) => { land = r })
    for (let i = 0; i < 2; i++) { pane('e0').show(); pane('e0').hide() }
    await tick(100)
    gate = undefined
    land()
    await settled()
    assert.deepEqual([held(), readers.size], [0, 0])
    await closeAll()
  })
})
