// The profile option of the computer use extension, shared by the daemon (who reads it at every launch) and the renderer
// (who shows it in the profile editor). Pure.
import { COMPUTER_EXT_ID, computerOn, EMBLEM_TOOLTIP, PROFILE_OPTION, profileServes } from '../../app/shared/computer-option.ts'
import { EXT_ID } from './manifest.ts'

// The rule itself lives in app/shared (the core draws the agent rows' seal from it); the extension re-exports it.
export { computerOn, EMBLEM_TOOLTIP, PROFILE_OPTION, profileServes }
if (COMPUTER_EXT_ID !== EXT_ID) throw new Error('computer-option.ts and manifest.ts disagree on the extension id')

export const PROFILE_OPTION_LABEL = 'Uso do computador'

export const CREATE_OPTION_HINT = 'O agente vê a tela e usa o mouse e o teclado'

/** The agent panes whose tab carries the emblem: placed, alive or not, and `computerOn` by the slot or its profile. */
export function emblemPanes(
  panes: readonly { paneId: string; placed?: false; ext?: Record<string, unknown>; profile?: { id: string } }[],
  profileExtensions: (profileId: string) => Record<string, unknown> | undefined,
): Set<string> {
  const out = new Set<string>()
  for (const p of panes) {
    if (p.placed === false) continue
    if (computerOn(p.ext, p.profile ? profileExtensions(p.profile.id) : undefined)) out.add(p.paneId)
  }
  return out
}
export const PROFILE_OPTION_HINT = 'Os agentes lançados com este perfil veem a tela e usam o mouse e o teclado deste computador, como você. Vale a partir do próximo início do agente.'
