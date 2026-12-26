// The agent door's slot service (slice D1): what a daemon extension drives slots with. Every act goes through the server's
// SlotPort, the same methods the pipe's requests run, so there is no rule here that the core does not already have. The
// service also fans the server's `stateChanged` hook out to `onState` listeners and answers the pipe's `read-screen`.
import { toDisposable, type DisposableStore, type IDisposable } from '../../../app/shared/vscode-lifecycle.ts'
import type { SlotMeta } from '../../core/event.ts'
import { parseSlotExt } from '../../core/slot-ext.ts'
import type { DeskMap, SlotState } from '../protocol.ts'
import { DoorError, doorUnavailable, type DoorReplyBody, type DoorRequestHandler, type SlotPort } from './port.ts'
import { keyBytes } from './keys.ts'
import type { Reach } from './reach.ts'
import type { InputOrigin } from './port.ts'
import { countsAsTyping } from './user-presence.ts'
import type { SuspendWaker } from './suspend.ts'
import type { DoorSlots, KeyName, SlotCreate, SlotHold } from './types.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** What the desks service (D2) offers `create`: the pane request for a desk, or `bad-request` when the map is known and the desk is not. */
export interface PaneRequester {
  paneRequestFor(deskId: string): { deskId: string }
  /** The desk map the app last told (kept on disk, so it answers with the app closed): `slots.sleep` reads `noSuspend` there. */
  map?(): DeskMap | undefined
}

/** Whether the person marked the pane "Não suspender" in the map (desks or drawer). */
const noSuspendIn = (map: DeskMap | undefined, paneId: string): boolean =>
  map !== undefined && (map.desks.some((d) => d.panes.some((p) => p.id === paneId && p.noSuspend === true)) || map.drawer.some((p) => p.id === paneId && p.noSuspend === true))

/** What `userFree` reads: the delivery's user interlock (UserPresence), for the person alone, at the present moment. */
export interface UserFreeness {
  isFree(slotId: string): boolean
  /** When the person (never the agent) last typed, ms epoch; undefined when never. */
  typedAt?(slotId: string): number | undefined
}

const unknownSlot = (slotId: string): DoorError => new DoorError('unknown-slot', `slot desconhecido: ${slotId}`)

export class SlotsService {
  private readonly port: () => SlotPort | undefined
  private readonly log: (msg: string) => void
  private readonly desks: () => PaneRequester | undefined
  private readonly listeners = new Set<(slot: SlotState) => void>()
  /** Who listens to the output of one slot; a slot nobody listens to has no entry. */
  private readonly outputListeners = new Map<string, Set<() => void>>()
  private readonly typedListeners = new Set<(slotId: string) => void>()
  /** Held slots whose first user typing of the current held period was already told. `setHeld` takes the slot out. */
  private readonly typedTold = new Set<string>()
  private readonly presence: () => UserFreeness | undefined
  private readonly waker: () => SuspendWaker | undefined
  private readonly reach: Reach | undefined

  /** `port` is read at each act: it is undefined in a satellite (and before the server attaches), where every act is `door-unavailable`. */
  constructor(port: () => SlotPort | undefined, log: (msg: string) => void, desks: () => PaneRequester | undefined = () => undefined, presence: () => UserFreeness | undefined = () => undefined, waker: () => SuspendWaker | undefined = () => undefined, reach?: Reach) {
    this.port = port
    this.waker = waker
    this.reach = reach
    this.log = log
    this.desks = desks
    this.presence = presence
  }

  /** The server's `input` hook: the person's first typing into a held pane goes to `onUserTyped`, once per held period. */
  input(slotId: string, data: string, origin: InputOrigin): void {
    if (origin !== 'user' || this.typedListeners.size === 0 || this.typedTold.has(slotId)) return
    if (!countsAsTyping(data) || !this.port()?.meta(slotId)?.held) return
    this.typedTold.add(slotId)
    for (const listener of [...this.typedListeners]) {
      try { listener(slotId) } catch (e) { this.log(`door: ouvinte de digitação falhou: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }

  /** The slot was forgotten: nothing of it stays here. */
  forgotten(slotId: string): void { this.typedTold.delete(slotId); this.outputListeners.delete(slotId) }

  /** The server's `output` hook, on every chunk of every slot: one lookup when nobody listens to this one. */
  output(slotId: string): void {
    const listeners = this.outputListeners.get(slotId)
    if (!listeners) return
    for (const listener of [...listeners]) {
      try { listener() } catch (e) { this.log(`door: ouvinte de saída falhou: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }

  /** The server's `stateChanged` hook: every listener hears it; one that throws does not silence the others. */
  stateChanged(state: SlotState): void {
    for (const listener of [...this.listeners]) {
      try { listener(state) } catch (e) { this.log(`door: ouvinte de estado falhou: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }

  /** The pipe's `read-screen`: the same read the extensions get, for the CLI and for tests. */
  readonly handleReadScreen: DoorRequestHandler = (req): DoorReplyBody => {
    const slotId = req.slotId
    if (typeof slotId !== 'string' || !slotId) throw new DoorError('bad-request', 'read-screen precisa de slotId')
    const since = req.since
    if (since !== undefined && (typeof since !== 'number' || !Number.isFinite(since) || since < 0)) throw new DoorError('bad-request', 'read-screen: since deve ser um número não negativo')
    return { screen: this.need('slots.readScreen').readScreen(slotId, since) }
  }

  /** In a being's call, a slot it does not reach: every read and act answers as for a slot that does not exist. */
  private hidden(slotId: string): boolean { return this.reach?.hides('pane', slotId) === true }

  /** The state as the caller may see it: a being does not learn of a desk that is not its own from a pane it opened there. */
  seen(state: SlotState): SlotState {
    const hides = (desk: { id: string } | undefined): boolean => desk !== undefined && this.reach?.hides('desk', desk.id) === true
    const asked = state.paneRequest && { id: state.paneRequest.deskId }
    if (!hides(state.desk) && !hides(state.originDesk) && !hides(asked)) return state
    const { desk, originDesk, paneRequest, ...rest } = state
    return { ...rest, ...(desk && !hides(desk) ? { desk } : {}), ...(originDesk && !hides(originDesk) ? { originDesk } : {}), ...(paneRequest && !hides(asked) ? { paneRequest } : {}) }
  }

  /** The slots part of extension `ext`'s API; its `onState` listeners land in `own`. */
  apiFor(ext: string, own: DisposableStore): DoorSlots {
    const live = (what: string): SlotPort => this.need(`${what}, extensão ${ext}`)
    // What the act sets off (a process, a state sent to everyone) is the tether's: it never runs in a being's scope.
    const outside = <T>(run: () => T): T => (this.reach ? this.reach.outside(run) : run())
    const act = <T>(what: string, run: (port: SlotPort) => T | Promise<T>): Promise<T> => {
      try { const port = live(what); return Promise.resolve(outside(() => run(port))) } catch (e) { return Promise.reject(e) }
    }
    const actOn = <T>(what: string, slotId: string, run: (port: SlotPort) => T | Promise<T>): Promise<T> =>
      this.hidden(slotId) ? act<T>(what, () => { throw unknownSlot(slotId) }) : act(what, run)
    const asSeen = (p: Promise<SlotState>): Promise<SlotState> => p.then((s) => this.seen(s))
    return {
      create: (input) => {
        // The desk asked for is looked up as the caller sees it.
        let request: Parameters<SlotPort['create']>[0]
        try { live('slots.create'); request = createInput(ext, input, this.desks()) } catch (e) { return Promise.reject(e) }
        return asSeen(act('slots.create', (port) => port.create(request)))
      },
      write: (slotId, data, opts) => actOn('slots.write', slotId, (port) => opts?.answer ? port.write(slotId, data, 'agent', { answer: true }) : port.write(slotId, data, 'agent')),
      keys: (slotId, keys, opts) => actOn('slots.keys', slotId, (port) => typeKeys(port, slotId, keys, opts?.gapMs ?? 0, opts?.answer === true)).then(() => undefined),
      readScreen: (slotId, opts) => {
        const port = live('slots.readScreen')
        if (this.hidden(slotId)) throw unknownSlot(slotId)
        return port.readScreen(slotId, opts?.since)
      },
      start: (slotId, choice) => asSeen(actOn('slots.start', slotId, (port) => port.start(slotId, choice))),
      stop: (slotId) => asSeen(actOn('slots.stop', slotId, (port) => port.stop(slotId))),
      sleep: (slotId, want) => { const hidden = this.hidden(slotId); return asSeen(act('slots.sleep', (port) => {
        const state = hidden ? undefined : port.stateOf(slotId)
        if (!state) throw new DoorError('unknown-slot', `slot ${slotId} desconhecido`)
        if (want !== 'asleep' && want !== 'suspended') throw new DoorError('bad-request', 'sleep: want deve ser asleep ou suspended')
        if (state.kind === 'shell') throw new DoorError('not-agent', `o slot ${slotId} é um terminal (shell): não há sessão para retomar`)
        if (this.presence()?.isFree(slotId) === false) throw new DoorError('with-user', 'a pessoa está usando esta guia agora')
        if (want === 'suspended' && noSuspendIn(this.desks()?.map?.(), slotId)) throw new DoorError('no-suspend', `a guia ${slotId} está marcada "Não suspender" pela pessoa`)
        return port.sleep(slotId, want)
      })) },
      restart: (slotId) => asSeen(actOn('slots.restart', slotId, (port) => port.restart(slotId))),
      forget: (slotId) => actOn('slots.forget', slotId, (port) => port.forget(slotId)),
      rename: (slotId, name) => asSeen(actOn('slots.rename', slotId, (port) => port.rename(slotId, name))),
      setExt: (slotId, ext) => asSeen(actOn('slots.setExt', slotId, (port) => setExt(port, slotId, ext))),
      get: (slotId) => {
        const state = this.hidden(slotId) ? undefined : this.port()?.stateOf(slotId)
        return state && this.seen(state)
      },
      list: () => {
        const all = this.port()?.list() ?? []
        return this.reach?.current() === undefined ? all : all.filter((s) => !this.hidden(s.slotId)).map((s) => this.seen(s))
      },
      onState: (listener) => {
        this.listeners.add(listener)
        return own.add(toDisposable(() => { this.listeners.delete(listener) }))
      },
      setHeld: (slotId, held) => actOn('slots.setHeld', slotId, async (port) => { await setHeld(port, slotId, held); this.typedTold.delete(slotId) }),
      onUserTyped: (listener) => {
        this.typedListeners.add(listener)
        return own.add(toDisposable(() => { this.typedListeners.delete(listener) }))
      },
      userFree: (slotId) => this.hidden(slotId) || (this.presence()?.isFree(slotId) ?? true),
      userTypedAt: (slotId) => this.hidden(slotId) ? undefined : this.presence()?.typedAt?.(slotId),
      paintedAt: (slotId) => this.hidden(slotId) ? undefined : this.port()?.paintedAt(slotId),
      onOutput: (slotId, listener) => {
        // An object of its own per call: the same function given twice is two subscriptions.
        const entry = (): void => listener()
        const set = this.outputListeners.get(slotId) ?? new Set<() => void>()
        this.outputListeners.set(slotId, set.add(entry))
        const off = toDisposable(() => {
          own.delete(off)
          set.delete(entry)
          if (set.size === 0 && this.outputListeners.get(slotId) === set) this.outputListeners.delete(slotId)
        })
        return own.add(off)
      },
      awake: (slotId, why) => {
        if (this.hidden(slotId)) return Promise.resolve(undefined)
        const waker = this.waker()
        return outside(() => waker ? waker.awake(slotId, why) : Promise.resolve(this.port()?.stateOf(slotId))).then((s) => s && this.seen(s))
      },
    }
  }

  private need(what: string): SlotPort {
    const port = this.port()
    if (!port) throw doorUnavailable(what)
    return port
  }
}

/** The door's meta (who created it, the desk asked for) rides with the create, so it is on disk before the reply and any launch. */
function createInput(ext: string, input: SlotCreate, desks: PaneRequester | undefined): Parameters<SlotPort['create']>[0] {
  const meta: NonNullable<Parameters<SlotPort['create']>[0]['meta']> = {
    createdBy: { ext, ...(input.onBehalfOf ? { slotId: input.onBehalfOf } : {}) },
    ...(input.desk ? { paneRequest: desks ? desks.paneRequestFor(input.desk) : { deskId: input.desk } } : {}),
  }
  return {
    kind: input.kind,
    cwd: input.cwd,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.args ? { args: input.args } : {}),
    // The contract's default is to start; the pipe's `create` starts only when asked.
    start: input.start ?? true,
    ...(input.profileId ? { profileId: input.profileId } : {}),
    ...(input.ext !== undefined ? { ext: input.ext } : {}),
    meta,
  }
}

async function typeKeys(port: SlotPort, slotId: string, keys: readonly KeyName[], gapMs: number, answer: boolean): Promise<void> {
  // Translate first: a typo in the last key must not leave the first ones typed.
  const bytes = keys.map((k) => keyBytes(k))
  for (let i = 0; i < bytes.length; i++) {
    if (answer) port.write(slotId, bytes[i]!, 'agent', { answer: true })
    else port.write(slotId, bytes[i]!, 'agent')
    if (gapMs > 0 && i < bytes.length - 1) await sleep(gapMs)
  }
}

async function setHeld(port: SlotPort, slotId: string, held: SlotHold | undefined): Promise<void> {
  const meta: SlotMeta | undefined = port.meta(slotId)
  if (!meta) throw new DoorError('unknown-slot', `slot desconhecido: ${slotId}`)
  if (held) meta.held = { ext: held.ext, by: held.by }
  else delete meta.held
  await port.saveMeta(slotId)
  port.broadcastState(slotId)
}

async function setExt(port: SlotPort, slotId: string, ext: unknown): Promise<SlotState> {
  const meta: SlotMeta | undefined = port.meta(slotId)
  if (!meta) throw new DoorError('unknown-slot', `slot desconhecido: ${slotId}`)
  const given = parseSlotExt(ext)
  if ('error' in given) throw new DoorError('bad-request', given.error)
  const merged = parseSlotExt({ ...meta.ext, ...given.ext }) // the sum obeys the same limits as a creation
  if ('error' in merged) throw new DoorError('bad-request', merged.error)
  meta.ext = merged.ext
  await port.saveMeta(slotId)
  port.broadcastState(slotId)
  const state = port.stateOf(slotId)
  if (!state) throw new DoorError('unknown-slot', `slot desconhecido: ${slotId}`)
  return state
}
