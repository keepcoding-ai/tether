// The boards extension in the app: nothing is drawn yet (the screen is the next slice). The pure rules the screen will use are
// filter-rules.ts, which must stay free of zod (test/unit/arch.boards-renderer-no-zod.test.ts).
import type { Disposable } from '../../app/renderer/ext-api.ts'

export { manifest } from './manifest.ts'

export function activate(): Disposable[] {
  return []
}
