// How the app names and draws the retired Claude Code by the hands (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const claudeSoulUi: AgentUi = {
  name: 'claude-soul',
  label: 'Claude Code pelo hands',
  icon: 'sparkle',
  keywords: ['claude', 'soul', 'hands', 'agente', 'code'],
  argsPlaceholder: '-H https://servidor -a agente',
}
