// The processes extension in tetherd: one request, `home`, so the pad's "Receitas" fill `${home}` (the tether's home, which only
// tetherd and main know) when the person presses "Ligar". Nothing else: the processes themselves are the core's (TetherUi.procs).
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'
import { REQUEST_HOME } from './manifest.ts'
export { manifest } from './manifest.ts'

export function activate(api: TetherDaemon): IDisposable[] {
  // The remote portal starts no recipe: the home's path stays with the machine's own clients.
  return [api.requests.handle(REQUEST_HOME, (_args, ctx) => { if (ctx.client === 'remote') throw new Error('só o app do tether pede a casa'); return api.home })]
}
