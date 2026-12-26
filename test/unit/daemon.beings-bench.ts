// A real DoorHost (its registry of beings, its reach, its delivery) over a fake slot port, for the tests of an extension's verbs
// called by beings: every call goes through the registry of functions, as a being's call over MCP does.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { DisposableStore, type IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { SlotMeta } from '../../src/core/event.ts'
import { beingCaller, beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import type { BeingEvent } from '../../src/daemon/beings/server.ts'
import { DoorHost } from '../../src/daemon/door/host.ts'
import type { SlotPort } from '../../src/daemon/door/port.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { fsIo } from '../../src/daemon/ext-io.ts'
import type { DeskMap, SlotState } from '../../src/daemon/protocol.ts'
import { removeHome, tempHome } from './daemon.basics.ts'

export interface Being { id: string; name: string }
export type Answer = { ok: true; output: { text: string; data: Record<string, any> } } | { ok: false; code: string; message: string }

export async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) { if (ok()) return; await sleep(10) }
  assert.fail(`did not happen: ${what}`)
}

export class BeingsBench {
  readonly home: string
  readonly own = new DisposableStore()
  readonly metas = new Map<string, SlotMeta>()
  readonly pushed: { to: string; event: BeingEvent }[] = []
  /** What the tether's log got: the door's lines and the extensions'. */
  readonly logs: string[] = []
  readonly door: DoorHost
  map: DeskMap = { desks: [], drawer: [] }
  private mapSeq = 0

  /** `home`: of a tether that was stopped with `keep`, which this one comes after. */
  constructor(home = tempHome()) {
    this.home = home
    this.door = new DoorHost({ log: (m: string) => { this.logs.push(m) }, ask: true, beings: true })
    this.door.attach({
      home: this.home, stateOf: (id: string) => this.stateOf(id), list: () => [...this.metas.keys()].map((id) => this.stateOf(id)!),
      meta: (id: string) => this.metas.get(id), saveMeta: async () => {}, isAlive: (id: string) => this.metas.has(id), paintedAt: () => 0,
      readScreen: () => ({ data: '', cols: 80, rows: 24, start: 0, end: 0, reset: false }),
      write: () => {}, start: async () => {}, forget: async () => {}, seen: () => {}, signal: () => {}, broadcastState: () => {}, broadcast: () => {},
    } as unknown as SlotPort)
  }

  async start(...activates: { id: string; activate(api: TetherDaemon): IDisposable[] }[]): Promise<void> {
    const { server, registry } = this.door.beings!
    await registry.ready
    const push = server.push.bind(server)
    server.push = (to, event) => { this.pushed.push({ to, event }); return push(to, event) }
    for (const { id, activate } of activates) for (const d of activate(this.apiOf(id))) this.own.add(d)
  }

  stateOf(slotId: string): SlotState | undefined {
    const meta = this.metas.get(slotId)
    if (!meta) return undefined
    const state = { slotId, kind: meta.agent, name: meta.name, cwd: meta.cwd, status: 'running' } as SlotState
    this.door.decorate(meta, state)
    return state
  }

  apiOf(id: string): TetherDaemon {
    return {
      ...this.door.apiFor(id, this.own), id, home: this.home, log: (m: string) => { this.logs.push(m) },
      agents: { get: () => undefined, nameOf: (x: string) => x },
      profiles: { get: () => undefined, list: () => [], defaultFor: () => undefined },
      settings: { get: () => undefined }, extensions: { isActive: () => false },
      io: fsIo, context: { get: () => undefined, onDidChange: () => ({ dispose() {} }) },
      onSlot: () => ({ dispose() {} }), onStarted: (l: () => void) => { l(); return { dispose() {} } },
    } as unknown as TetherDaemon
  }

  async setMap(map: DeskMap): Promise<void> {
    this.map = map
    await this.door.desks.handleMap({ t: 'desk-map', id: ++this.mapSeq, map }, { client: 'app' })
    await this.door.objects.handleDeskMap(map)
  }

  /** A pane in `desk`; `owner`: the being it comes from, which is all that makes an isolated one reach it. */
  async addPane(slotId: string, desk: string, cwd = this.home, owner?: Being): Promise<void> {
    this.metas.set(slotId, { slotId, agent: 'claude', cwd, name: slotId, ...(owner ? { ofBeing: owner.id } : {}) } as unknown as SlotMeta)
    await this.setMap({ ...this.map, desks: this.map.desks.map((d) => (d.id === desk ? { ...d, panes: [...d.panes, { id: slotId, type: 'terminal' }] } : d)) })
  }

  async register(name: string, total = false): Promise<Being> {
    const { being } = await this.door.beings!.registry.add(name)
    if (total) await this.door.beings!.registry.setReach(being.id, { desks: 'all', house: 'yes' })
    return { id: being.id, name: being.name }
  }

  run(who: Being, id: string, input: Record<string, unknown> = {}): Promise<Answer> {
    return this.door.functions.run(beingFunctionCaller(who), id, input) as Promise<Answer>
  }

  async does(who: Being, id: string, input: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const r = await this.run(who, id, input)
    assert.ok(r.ok, `${who.name} ${id}: ${JSON.stringify(r)}`)
    if (r.output.data) return r.output.data
    // A verb whose text says everything gives a being the text alone; the test reads the data of the same call, made again.
    const entry = this.door.verbs.list('mcp').find((v) => `${v.verb.ns}.${v.verb.name}` === id)!
    return (await this.door.verbs.run(entry, beingCaller(who), input)).data as Record<string, any>
  }

  /** What the app asks of an extension, as the person. */
  async person(ext: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const r = await this.door.requestHandler('ext-request')!({ t: 'ext-request', id: 1, ext, name, args }, { client: 'app' }) as { ok?: boolean; result?: unknown }
    assert.notEqual(r.ok, false, `${ext} ${name}: ${JSON.stringify(r)}`)
    return r.result ?? r
  }

  /** The verb called by a pane, in the sight of the being it comes from when it comes from one. */
  async byPane(slotId: string, id: string, input: Record<string, unknown> = {}): Promise<{ text: string; data: Record<string, any>; isError?: boolean }> {
    const entry = this.door.verbs.list('mcp').find((v) => `${v.verb.ns}.${v.verb.name}` === id)!
    return await this.door.verbs.run(entry, { slotId, state: this.stateOf(slotId)!, via: 'mcp', proven: true }, input) as never
  }

  /** `real`, which `who` does not reach, answers `make(real)` word for word as `invented`, which nobody has. */
  async sameAsInvented(who: Being, id: string, make: (ref: string) => Record<string, unknown>, real: string, invented: string): Promise<void> {
    const said = async (ref: string): Promise<string> => JSON.stringify(await this.run(who, id, make(ref))).replaceAll(ref, '<ref>')
    const got = await said(real)
    assert.equal(got, await said(invented), `${id} ${JSON.stringify(make(real))}`)
    assert.match(got, /"ok":false/, `${id} ${JSON.stringify(make(real))} is refused`)
  }

  /** The lines of the registry of functions, for what beings ran. */
  runs(): string[] { return this.logs.filter((l) => l.includes('functions: ')) }

  async stop(keep = false): Promise<void> {
    this.own.dispose()
    await sleep(20)
    await this.door.closing()
    await this.door.desks.flush()
    await this.door.objects.flush()
    if (!keep) await removeHome(this.home)
  }
}
