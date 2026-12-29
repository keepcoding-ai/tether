// The for-agents extension in the app: draws what the daemon decides about ownership (renderer/marks.ts), through the same pure
// rules (rules.ts), which import nothing of either host.
import type { Disposable, TetherUi } from '../../app/renderer/ext-api.ts'
import { agentDesk } from './renderer/agent-desk.ts'
import { gestures } from './renderer/gestures.ts'
import { holds } from './renderer/holds.ts'
import { inventoryPad } from './renderer/inventory-pad.ts'
import { marks } from './renderer/marks.ts'
import { shareBeings } from './renderer/owner-name.ts'
import { sleepBridge } from './renderer/sleep.ts'
import { withYou } from './renderer/with-you.ts'
import { direct } from './renderer/direct.ts'

export { manifest } from './manifest.ts'
export { effective } from './rules.ts'

export function activate(ui: TetherUi): Disposable[] {
  // The agent desk's row goes first in an agent tab's ⋯ (the top rows keep their providers' order).
  return [...shareBeings(ui), ...marks(ui), ...agentDesk(ui), ...gestures(ui), ...inventoryPad(ui), ...sleepBridge(ui), ...holds(ui), ...withYou(ui), ...direct(ui)]
}
