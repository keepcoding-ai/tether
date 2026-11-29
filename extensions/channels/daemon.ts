// The channels extension in tetherd: delivery on (the `tether` server is offered to every agent), the record opened once
// tetherd owns its pipe, and the fan-out (daemon/fanout.ts) that every gesture goes through. The verbs (H3) and the
// moderator's requests (H4) register here over `channels.ready`.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { wireDeskChannels } from './daemon/desk-channel.ts'
import { wireChannels, type Channels } from './daemon/fanout.ts'
import { registerChannelRequests } from './daemon/requests.ts'
import { openStore } from './daemon/store.ts'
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

export function activate(api: TetherDaemon): IDisposable[] {
  const channels = wireChannels(api, (a) => openStore(a.io, a.home, { log: (m) => a.log(m) }))
  ready = channels.ready
  return [api.delivery.enable(), ...channels.disposables, ...registerChannelRequests(api, channels.ready), ...registerVerbs(api, channels.ready), ...wireDeskChannels(api, channels.ready),
    { dispose: () => { if (ready === channels.ready) ready = undefined } }]
}
