// The tether-dev extension: for whoever programs the tether or writes extensions for it. It registers nothing of its own;
// while it is on in tetherd, the skills extension hands its agents the `tether-dev` skill
// (extensions/skills/library/tether-dev/SKILL.md, frontmatter `extension: tether-dev`). Off by default (the product's list
// leaves it out, app/shared/ext-product.ts) and offered in every tether, packaged ones too: it also serves whoever writes
// extensions with only the compiled tether.
// Ids never change.
import type { ExtensionManifest } from '../types.ts'

export const EXT_ID = 'tether-dev'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '1.0.0',
  displayName: 'Desenvolvimento do Tether',
  description: 'Entrega aos agentes a skill tether-dev: o que ler e o que não quebrar ao programar o tether ou criar extensões para ele.',
  hosts: ['daemon'],
}
