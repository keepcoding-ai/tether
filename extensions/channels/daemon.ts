// The channels extension in tetherd: delivery on (the `tether` server is offered to every agent), the record opened once
// tetherd owns its pipe, and the fan-out (daemon/fanout.ts) that every gesture goes through. The verbs (H3) and the
// moderator's requests (H4) register here over `channels.ready`.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { interruptAsPerson } from '../for-agents/daemon/interrupt-act.ts'
import { createScreenReaders, type ScreenReaders } from '../for-agents/screen/index.ts'
import { teachChannels, wireBeings } from './daemon/beings.ts'
import { wireDeskChannels } from './daemon/desk-channel.ts'
import { wireChannels, type Channels } from './daemon/fanout.ts'
import { registerChannelRequests, type InterruptAgent } from './daemon/requests.ts'
import { openStore } from './daemon/store.ts'
import { identityOf } from './daemon/beings.ts'
import { registerVerbs } from './daemon/verbs.ts'

export { manifest } from './manifest.ts'

let ready: Promise<Channels> | undefined

/**
 * The door for another daemon extension (one that `requires` channels, so it activates after): the channels once their
 * record opened; undefined while channels did not activate in this process.
 */
export function channelsReady(): Promise<Channels> | undefined {
  return ready
}

/**
 * The person's "Interromper" of a chat reaches the engines' conductors (the registry of for-agents' conductor-api.ts, where every
 * conductor extension registers itself) through for-agents' own act. The screens it reads live only during the act: the
 * terminal of each slot read is dropped right after, so nothing stays per agent.
 */
function personInterrupter(api: TetherDaemon): { interrupt: InterruptAgent; dispose(): void } {
  let readers: ScreenReaders | undefined
  return {
    interrupt: async (slotId) => {
      readers ??= createScreenReaders()
      try { return await interruptAsPerson(api, readers, slotId, 'canal: interromper') } finally { readers.drop(slotId) }
    },
    dispose: () => { readers?.dispose(); readers = undefined },
  }
}

export function activate(api: TetherDaemon): IDisposable[] {
  const channels = wireChannels(api, (a) => openStore(a.io, a.home, { log: (m) => a.log(m), identityOf: (seat) => identityOf(api, seat) }))
  ready = channels.ready
  let opened: Channels | undefined
  void channels.ready.then((c) => { opened = c })
  const interrupter = personInterrupter(api)
  // Who is gone is doing nothing.
  const departures = api.delivery.onDidDisconnect?.((id) => opened?.doing.gone(id))
  return [api.delivery.enable(), ...channels.disposables, ...registerChannelRequests(api, channels.ready, undefined, undefined, undefined, interrupter.interrupt), ...registerVerbs(api, channels.ready), ...wireDeskChannels(api, channels.ready),
    ...teachChannels(api, () => opened?.store), ...wireBeings(api, channels.ready),
    ...(departures ? [departures] : []), interrupter, { dispose: () => { if (ready === channels.ready) ready = undefined } }]
}
