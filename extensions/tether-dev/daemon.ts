// The tether-dev extension in tetherd: nothing to register. Being active here is what the skills extension asks
// (api.extensions.isActive) before handing an agent the `tether-dev` skill.
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import type { TetherDaemon } from '../../src/daemon/ext-api.ts'

export { manifest } from './manifest.ts'

export function activate(_api: TetherDaemon): IDisposable[] {
  return []
}
