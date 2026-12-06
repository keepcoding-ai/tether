// The slice of the computer use extension the core draws (the agent rows' seal): the profile option's key and the rule that
// says whether a slot gets computer use. The extension (the computer extension's rules.ts) re-exports it for the daemon and the
// profile editor, so the rule has one home. Pure.

/** The extension's id, the key of `profile.extensions` / `slot.ext` (the extension's manifest.ts holds the same value). */
export const COMPUTER_EXT_ID = 'computer'
/** The key inside `profile.extensions.computer`: true = the agents launched with this profile get `tether-computer`. */
export const PROFILE_OPTION = 'serve'
export const EMBLEM_TOOLTIP = 'Uso do computador ligado'

export const ownOption = (v: Record<string, unknown> | undefined): unknown => {
  const opts = v?.[COMPUTER_EXT_ID]
  return typeof opts === 'object' && opts !== null ? (opts as Record<string, unknown>)[PROFILE_OPTION] : undefined
}

/** The profile's option: `profile.extensions.computer.serve === true`. */
export function profileServes(extensions: Record<string, unknown> | undefined): boolean {
  return ownOption(extensions) === true
}

/**
 * Whether a slot gets computer use: the slot's own `ext.computer.serve` (a boolean) wins, a `false` too; without it, the
 * profile's option. The daemon (serveFor) and the tab emblem use this same rule.
 */
export function computerOn(slotExt: Record<string, unknown> | undefined, profileExtensions: Record<string, unknown> | undefined): boolean {
  const mine = ownOption(slotExt)
  return typeof mine === 'boolean' ? mine : profileServes(profileExtensions)
}
