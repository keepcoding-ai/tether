// The pipe's `being-*` requests: the person's hand on the registry of beings (asker-guard.ts refuses them to every agent in a
// pane and to a pane that proved nothing). A being with the person's power changes the registry too, not through these; an
// isolated one never does. A reply names the file of a key, never the key nor its digest.
//
// The account is the authority on the reach a being is born with. Only the account that runs tetherd opens its pipe, so a
// `being-add` from a client of that pipe registers a being of total reach, and isolated is an explicit choice. A request that
// names `desks` or `house` spells the reach: what it does not name is isolated. A client of any other kind (the remote portal,
// whatever comes later) registers an isolated one. Nothing a request says about its origin counts.
import type { BeingInfo } from '../protocol.ts'
import { DoorError, doorUnavailable, type DoorRequestHandler } from '../door/port.ts'
import { beingKeyPath, type Being, type BeingReach, type BeingRegistry } from './registry.ts'

/** The kinds of client whose request is the account's own, by the connection's hello (`remote` needs the portal's credential). */
const OF_THE_ACCOUNT: ReadonlySet<string | undefined> = new Set(['app', 'cli'])
const TOTAL: Readonly<BeingReach> = Object.freeze({ desks: 'all', house: 'yes' })

export interface BeingRequestsDeps {
  /** Undefined where the beings are not served. */
  registry(): BeingRegistry | undefined
  home(): string | undefined
  log(msg: string): void
}

export function beingRequests(deps: BeingRequestsDeps): [string, DoorRequestHandler][] {
  type Req = Parameters<DoorRequestHandler>[0]
  type Ctx = Parameters<DoorRequestHandler>[1]
  const handler = (run: (registry: BeingRegistry, req: Req, info: (b: Being) => BeingInfo, ctx: Ctx) => ReturnType<DoorRequestHandler>): DoorRequestHandler => async (req, ctx) => {
    const registry = deps.registry()
    const home = deps.home()
    if (!registry || home === undefined) throw doorUnavailable('beings')
    await registry.ready
    return run(registry, req, ({ id, name, createdAt, reach, home: folder }) => ({ id, name, createdAt, reach, ...(folder !== undefined ? { home: folder } : {}), keyPath: beingKeyPath(home, id) }), ctx)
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
  const bornWith = (req: Req, { client }: Ctx): Partial<BeingReach> => {
    if (!OF_THE_ACCOUNT.has(client)) return {}
    const named = reachIn(req)
    return Object.keys(named).length > 0 ? named : TOTAL
  }
  const who = ({ as }: Ctx): string => as ? `o ser ${as.id}, na guia ${as.pane},` : 'a pessoa'
  const said = ({ desks, house }: BeingReach): string => `mesas=${desks} casa=${house}`

  return [
    ['being-list', handler((registry, _req, info) => ({ beings: registry.list().map(info) }))],
    ['being-add', handler(async (registry, req, info, ctx) => {
      const { being } = await registry.add(text(req, 'name'), bornWith(req, ctx))
      deps.log(`beings: ${who(ctx)} registrou ${being.id} (${said(being.reach)})`)
      return { being: info(being) }
    })],
    ['being-remove', handler(async (registry, req, info, ctx) => {
      const id = text(req, 'being')
      const being = registry.get(id)
      if (!being || !(await registry.remove(id))) throw new DoorError('bad-request', 'não existe um ser com esse id')
      deps.log(`beings: ${who(ctx)} removeu ${being.id}`)
      return { being: info(being) }
    })],
    ['being-renew', handler(async (registry, req, info, ctx) => {
      const { being } = await registry.renew(text(req, 'being'))
      deps.log(`beings: ${who(ctx)} renovou a chave de ${being.id}`)
      return { being: info(being) }
    })],
    ['being-reach', handler(async (registry, req, info, ctx) => {
      const reach = reachIn(req)
      if (reach.desks === undefined && reach.house === undefined) throw new DoorError('bad-request', 'being-reach precisa de desks ou house')
      const being = await registry.setReach(text(req, 'being'), reach)
      deps.log(`beings: ${who(ctx)} mudou o alcance de ${being.id}: ${said(being.reach)}`)
      return { being: info(being) }
    })],
    ['being-home', handler(async (registry, req, info, ctx) => {
      const id = text(req, 'being')
      const being = await registry.setHome(id, req.home === null ? undefined : text(req, 'home'))
      deps.log(`beings: ${who(ctx)} ${being.home === undefined ? `tirou a pasta de ${being.id}` : `mudou a pasta de ${being.id}: ${JSON.stringify(being.home)}`}`)
      return { being: info(being) }
    })],
  ]
}
