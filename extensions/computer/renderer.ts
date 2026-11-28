// The computer use extension in the app: the checkbox "Computer use" of the profile editor, stored in the profile as
// `extensions.computer.serve` (the daemon reads it at every launch, daemon.ts). The checkbox of the agent creation card is
// a later slice.
import type { TetherUi } from '../../app/renderer/ext-api.ts'
import type { IDisposable } from '../../app/shared/vscode-lifecycle.ts'
import { PROFILE_OPTION, PROFILE_OPTION_HINT, PROFILE_OPTION_LABEL } from './rules.ts'

export { manifest } from './manifest.ts'

export function activate(ui: TetherUi): IDisposable[] {
  return [ui.profiles.registerOption({ key: PROFILE_OPTION, label: PROFILE_OPTION_LABEL, hint: PROFILE_OPTION_HINT })]
}
