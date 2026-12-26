// `web-bridge.install` as an agent runs it (window functions): the folder of the extension is prepared, and no browser opens.
// Loading it in the browser is three clicks only the person can make.
import type { UiIpc } from '../../app/shared/ext-ipc.ts'
import { textOf, type AgentInput } from '../command-input.ts'
import type { WebBridgeChannels } from './ipc.ts'

export const installAct = (ipc: Pick<UiIpc<WebBridgeChannels>, 'invoke'>) => async (input: AgentInput): Promise<unknown> => {
  const id = textOf(input, 'browser')
  const browsers = await ipc.invoke('browsers')
  const browser = browsers.find(b => b.id === id)
  if (!browser) throw new Error(browsers.length === 0 ? 'no browser that takes the extension was found on this computer' : `there is no browser "${id}"; there is ${browsers.map(b => b.id).join(', ')}`)
  const r = await ipc.invoke('install', id, { open: false })
  if (!r.ok) throw new Error(r.message)
  return {
    folder: r.dir, extension: r.extensionId, browser: r.browser.name, daemon: r.daemon,
    next: `The person loads it: in ${r.browser.name}, at ${r.browser.extensionsUrl}, developer mode on, "Load unpacked", this folder.`,
  }
}
