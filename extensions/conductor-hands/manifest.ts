// The hands conductor (tether for agents, conductor-api.ts): an extension of its own, daemon only, on top of for-agents.
// Turned off, the panes it would conduct fall to the next conductor of the chain (the terminal's, for an agent CLI).
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'conductor-hands',
  version: '0.1.0',
  displayName: 'Condutor do Hands',
  description: 'Ensina o Tether for agents a comandar uma guia do Hands: enviar, interromper, responder permissão e perguntas e rodar comandos.',
  hosts: ['daemon'],
  requires: ['for-agents'],
  // It follows the hands, which can be turned on while the tether runs.
  live: true,
}
