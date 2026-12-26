// A being that runs a command of the app, for the tests of whose name an act carries: the app offers one command, a being of
// total reach runs it through tetherd's registry, and `act` is what the command does while its call is under way.
import type { FunctionCall, FunctionInfo } from '../../app/shared/functions.ts'
import type { DaemonClient } from '../../src/daemon/client.ts'
import { beingFunctionCaller } from '../../src/daemon/beings/caller.ts'
import type { DoorHost } from '../../src/daemon/door/host.ts'
import type { DoorRequestContext } from '../../src/daemon/door/port.ts'

const COMMAND: FunctionInfo = { id: 'command.probe.act', title: 'Agir', description: 'Acts.', input: { type: 'object', properties: {} }, output: {}, host: 'window', scope: 'house' }

export interface AppSide {
  request(body: { t: string } & Record<string, unknown>): Promise<unknown>
  onCall(listener: (call: FunctionCall) => void): void
}

export const appSideOf = (app: DaemonClient): AppSide => ({
  request: (body) => app.request(body as never),
  onCall: (listener) => { app.on('function-call', listener) },
})

/** The app's connection number `conn`, on a door with no pipe. */
export function appSideOn(door: DoorHost, conn: number): AppSide {
  let heard: (call: FunctionCall) => void = () => {}
  const ctx = { client: 'app', conn, send: (e: { t: string } & Record<string, unknown>) => { if (e.t === 'function-call') heard(e as unknown as FunctionCall) } } as unknown as DoorRequestContext
  return {
    request: async (body) => door.requestHandler(body.t)!({ id: 1, ...body }, ctx),
    onCall: (listener) => { heard = listener },
  }
}

/** A new being, of total reach. `run` answers what `act` gave, and the name of the call it ran in. */
export async function beingInApp(door: DoorHost, app: AppSide, name: string) {
  const { registry } = door.beings!
  const { being } = await registry.add(name)
  await registry.setReach(being.id, { desks: 'all', house: 'yes' })
  await app.request({ t: 'functions-offer', host: 'window', functions: [COMMAND] })
  let act: (call: string) => Promise<unknown> = async () => undefined
  let end: (r: { call: string; value?: unknown; error?: unknown }) => void = () => {}
  let box = false
  const result = (call: string, pending?: true) => app.request({ t: 'function-result', call, ok: true, output: null, ...(pending ? { pending } : {}) })
  app.onCall(({ call }) => {
    if (box) { void result(call, true).then(() => { end({ call }) }); return }
    void act(call).then((value) => ({ call, value }), (error: unknown) => ({ call, error })).then(async (r) => {
      await result(call)
      end(r)
    })
  })
  return {
    id: being.id, name: being.name,
    async run<T>(does: (call: string) => Promise<T>): Promise<{ call: string; value: T }> {
      act = does
      const done = new Promise<{ call: string; value?: unknown; error?: unknown }>((resolve) => { end = resolve })
      const r = await door.functions.run(beingFunctionCaller(being), COMMAND.id)
      if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
      const { call, value, error } = await done
      if (error) throw error
      return { call, value: value as T }
    },
    /** It runs the command, which opens a box: the being was answered, and the box stays on the screen until `settle`. */
    async opensBox(): Promise<{ call: string; settle(): Promise<unknown> }> {
      box = true
      const open = new Promise<{ call: string }>((resolve) => { end = resolve })
      const r = await door.functions.run(beingFunctionCaller(being), COMMAND.id)
      box = false
      if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
      const { call } = await open
      return { call, settle: () => result(call) }
    },
  }
}
