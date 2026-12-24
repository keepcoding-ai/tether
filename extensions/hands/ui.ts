// How the app names and draws the hands (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const handsUi: AgentUi = {
  name: 'hands',
  label: 'hands',
  icon: 'hand',
  keywords: ['agente', 'cliente'],
  argsPlaceholder: '-H https://servidor -a agente',
}

/** Claude Code conducted by one of the person's agents (daemon.ts); drawn as Claude, whose CLI it is. */
export const ledClaudeUi: AgentUi = {
  name: 'led-claude',
  label: 'Claude Code',
  icon: 'sparkle',
  keywords: ['claude', 'agente', 'code'],
  argsPlaceholder: '--model opus',
}
