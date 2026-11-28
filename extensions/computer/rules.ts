// The profile option of the computer use extension, shared by the daemon (who reads it at every launch) and the renderer
// (who shows it in the profile editor). Pure.

/** The key inside `profile.extensions.computer`: true = the agents launched with this profile get `tether-computer`. */
export const PROFILE_OPTION = 'serve'
export const PROFILE_OPTION_LABEL = 'Computer use'
export const PROFILE_OPTION_HINT = 'Os agentes lançados com este perfil veem a tela e usam o mouse e o teclado deste computador, como você. Vale a partir do próximo início do agente.'
