// The openclaw extension in the renderer: nothing to activate. Its recipe is manifest data (contributes.procRecipes) that the core
// declares while the extension is on; this entry exists so the renderer knows the extension and declares it.
import type { Disposable } from '../../app/renderer/ext-api.ts'
export { manifest } from './manifest.ts'

export function activate(): Disposable[] {
  return []
}
