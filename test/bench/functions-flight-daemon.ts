// The tetherd of the functions bench flight (functions-flight.ts): the parts src/daemon/main.ts wires together. The parent
// registered the beings before this started.
import { subscribe } from 'node:diagnostics_channel'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { extensionCatalog } from '../../app/shared/ext-catalog.ts'
import { extensions } from '../../extensions/index.daemon.ts'
import { DerivedAgentStore } from '../../src/agents/derived-store.ts'
import { choicesIn } from '../../src/agents/load.ts'
import { agentRegistry } from '../../src/agents/registry.ts'
import { tetherHome } from '../../src/core/paths.ts'
import { ProfileStore } from '../../src/core/profile.ts'
import { UserSettings } from '../../src/core/user-settings.ts'
import { ContextService } from '../../src/daemon/context-service.ts'
import { DaemonExtensionHost } from '../../src/daemon/ext-host.ts'
import { houseDoor } from '../../src/daemon/house-door.ts'
import { pipePath } from '../../src/daemon/protocol.ts'
import { agentsReloader } from '../../src/daemon/reload-agents.ts'
import { startDaemon, type Daemon } from '../../src/daemon/server.ts'
import { createExecutor } from '../../src/exec/executor.ts'
import { runsFromSource } from '../../app/shared/unpacked-path.ts'

if (!process.send) throw new Error('this entry is started by functions-flight.ts')

const home = tetherHome()
mkdirSync(home, { recursive: true })
const pipe = pipePath(home, userInfo().username)
const log = (msg: string): void => appendFileSync(join(home, 'tetherd.log'), `${new Date().toISOString()} [${process.pid}] ${msg}\n`)

const executor = createExecutor()
const profileStore = new ProfileStore(home, executor, log)
const userSettings = new UserSettings(home, executor, process.env, log)
await userSettings.fresh()
const derived = new DerivedAgentStore(home, executor, agentRegistry, log)
await derived.fresh()
const door = houseDoor({ home, log })
const context = new ContextService({ exec: executor, home, log, compose: (...a) => executor.run('contextComposition', a) })
agentRegistry.markLoaded()
const extHost = new DaemonExtensionHost({
  home, log, ...choicesIn(userSettings.get()), extensions: [...extensions], catalog: extensionCatalog(),
  fromSource: runsFromSource(import.meta.dirname), profileStore, settings: userSettings, executor, door, context,
})
extHost.activate()
derived.activate()
derived.start()

let daemon: Daemon | undefined
let leaving = false
const leave = (): void => {
  if (leaving) return
  leaving = true
  void Promise.resolve(daemon?.close()).finally(() => process.exit(0))
  setTimeout(() => process.exit(1), 15_000).unref()
}
process.on('disconnect', leave) // the flight died: nothing of it stays behind
/** The HTTP requests being answered now, of any server of this process. */
const underWay = new Map<ServerResponse, IncomingMessage>()
subscribe('http.server.request.start', message => {
  const { request, response } = message as { request: IncomingMessage; response: ServerResponse }
  underWay.set(response, request)
  response.once('close', () => underWay.delete(response))
})
/** Breaks the connections of a being that have a request under way, as when the network falls. Returns the methods of those requests. */
function drop(being: string): string[] {
  const methods: string[] = []
  for (const request of [...underWay.values()]) {
    if (request.url?.split('?')[0] !== `/mcp/${being}`) continue
    methods.push(request.method ?? '')
    request.socket.destroy()
  }
  return methods
}
process.on('message', (m: { ask?: string; being?: string }) => {
  if (m.ask === 'drop' && m.being) process.send!({ dropped: drop(m.being) })
  if (m.ask === 'verbs') process.send!({ verbs: door.verbs.list('mcp', 'being').map(({ verb }) => `${verb.ns}.${verb.name}`) })
})

daemon = await startDaemon({
  home, pipe, log, backgroundBoot: true, executor, profileStore, userSettings, onShutdown: leave,
  transformPlan: extHost.transformPlan, onSlot: extHost.emitSlot, extFailed: extHost.failed, agentNames: extHost.names,
  door, context, reloadAgents: agentsReloader({ settings: userSettings, extensions: extHost, profiles: profileStore, derived }),
})
writeFileSync(join(home, 'tetherd.pid'), `${process.pid}\n`)
log(`bench tetherd started, pid ${process.pid}, home ${home}`)
await door.releaseInactive(extHost.activated)
extHost.emitStarted(daemon.adopted())
process.send!({ ready: true })
