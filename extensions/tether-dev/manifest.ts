// The tether-dev extension: for whoever writes extensions for the tether. It registers nothing of its own; while it is on in
// tetherd, the skills extension hands its agents the `tether-dev` skill (extensions/skills/library/tether-dev/SKILL.md,
// frontmatter `extension: tether-dev`). Off by default (the product's list leaves it out, app/shared/ext-product.ts) and offered
// in every tether, packaged ones too. Whoever programs the tether itself has the repository's skill, .claude/skills/tether-core.
// Ids never change.
import type { ExtensionManifest } from '../types.ts'

export const EXT_ID = 'tether-dev'

export const manifest: ExtensionManifest = {
  id: EXT_ID,
  version: '1.0.0',
  displayName: 'Criação de extensões',
  description: 'Entrega aos agentes a skill tether-dev: como planejar, criar e entregar uma extensão para o tether.',
  hosts: ['daemon'],
}
