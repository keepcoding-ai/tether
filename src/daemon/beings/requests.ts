// The pipe's `being-*` requests: the person's hand on the registry of beings, the only one there is (asker-guard.ts refuses them
// to every agent and to a pane that proved nothing). A reply names the file of a key, never the key nor its digest.
import type { BeingInfo } from '../protocol.ts'
import { DoorError, doorUnavailable, type DoorRequestHandler } from '../door/port.ts'
import { beingKeyPath, type Being, type BeingReach, type BeingRegistry } from './registry.ts'

export interface BeingRequestsDeps {
  /** Undefined where the beings are not served. */
  registry(): BeingRegistry | undefined
  home(): string | undefined
  log(msg: string): void
}

export function beingRequests(deps: BeingRequestsDeps): [string, DoorRequestHandler][] {
  type Req = Parameters<DoorRequestHandler>[0]
  const handler = (run: (registry: BeingRegistry, req: Req, info: (b: Being) => BeingInfo) => ReturnType<DoorRequestHandler>): DoorRequestHandler => async (req) => {
    const registry = deps.registry()
    const home = deps.home()
    if (!registry || home === undefined) throw doorUnavailable('beings')
    await registry.ready
    return run(registry, req, ({ id, name, createdAt, reach }) => ({ id, name, createdAt, reach, keyPath: beingKeyPath(home, id) }))
  }
  const text = (req: Req, key: string): string => {
    const v = req[key]
    if (typeof v !== 'string' || v === '') throw new DoorError('bad-request', `${req.t} precisa de ${key}`)
    return v
  }
  /** Passed on as it came: the registry refuses a value it does not know. */
  const reachIn = (req: Req): Partial<BeingReach> => ({
    ...(req.desks !== undefined ? { desks: req.desks as BeingReach['desks'] } : {}),
    ...(req.house !== undefined ? { house: req.house as BeingReach['house'] } : {}),
  })
  const said = ({ desks, house }: BeingReach): string => `mesas=${desks} casa=${house}`

  return [
    ['being-list', handler((registry, _req, info) => ({ beings: registry.list().map(info) }))],
    ['being-add', handler(async (registry, req, info) => {
      const { being } = await registry.add(text(req, 'name'), reachIn(req))
      deps.log(`beings: a pessoa registrou ${being.id} (${said(being.reach)})`)
      return { being: info(being) }
    })],
    ['being-remove', handler(async (registry, req, info) => {
      const id = text(req, 'being')
      const being = registry.get(id)
      if (!being || !(await registry.remove(id))) throw new DoorError('bad-request', 'não existe um ser com esse id')
      deps.log(`beings: a pessoa removeu ${being.id}`)
      return { being: info(being) }
    })],
    ['being-renew', handler(async (registry, req, info) => {
      const { being } = await registry.renew(text(req, 'being'))
      deps.log(`beings: a pessoa renovou a chave de ${being.id}`)
      return { being: info(being) }
    })],
    ['being-reach', handler(async (registry, req, info) => {
      const reach = reachIn(req)
      if (reach.desks === undefined && reach.house === undefined) throw new DoorError('bad-request', 'being-reach precisa de desks ou house')
      const being = await registry.setReach(text(req, 'being'), reach)
      deps.log(`beings: a pessoa mudou o alcance de ${being.id}: ${said(being.reach)}`)
      return { being: info(being) }
    })],
  ]
}
