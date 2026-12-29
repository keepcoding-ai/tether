// The remote extension's Electron-main side: keeps the window out of screen captures and screen shares while the QR of the
// authenticator's key is on it (renderer/code-view.ts), since a picture of that QR is the key. The person still sees it.
import type { TetherMain } from '../../app/main/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { RemoteChannels } from './ipc.ts'

export { manifest } from './manifest.ts'

export function activate(main: TetherMain): IDisposable[] {
  return [main.ipc<RemoteChannels>().handle('shield', on => {
    const w = main.window.current()
    if (!w) throw new Error('A janela do tether não está aberta.')
    w.setContentProtection(on === true)
  })]
}
