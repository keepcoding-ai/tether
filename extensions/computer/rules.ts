// The profile option of the computer use extension, shared by the daemon (who reads it at every launch) and the renderer
// (who shows it in the profile editor). Pure.
import { EXT_ID } from './manifest.ts'

/** The key inside `profile.extensions.computer`: true = the agents launched with this profile get `tether-computer`. */
export const PROFILE_OPTION = 'serve'
export const PROFILE_OPTION_LABEL = 'Uso do computador'

export const CREATE_OPTION_HINT = 'O agente vê a tela e usa o mouse e o teclado'
export const EMBLEM_TOOLTIP = 'Uso do computador ligado'

const own = (v: Record<string, unknown> | undefined): unknown => {
  const opts = v?.[EXT_ID]
  return typeof opts === 'object' && opts !== null ? (opts as Record<string, unknown>)[PROFILE_OPTION] : undefined
}

/** The profile's option: `profile.extensions.computer.serve === true`. */
export function profileServes(extensions: Record<string, unknown> | undefined): boolean {
  return own(extensions) === true
}

/**
 * Whether a slot gets computer use: the slot's own `ext.computer.serve` (a boolean) wins, a `false` too; without it, the
 * profile's option. The daemon (serveFor) and the tab emblem use this same rule.
 */
export function computerOn(slotExt: Record<string, unknown> | undefined, profileExtensions: Record<string, unknown> | undefined): boolean {
  const mine = own(slotExt)
  return typeof mine === 'boolean' ? mine : profileServes(profileExtensions)
}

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
