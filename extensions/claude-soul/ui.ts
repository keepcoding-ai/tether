// How the app names and draws Claude pela Soul (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const claudeSoulUi: AgentUi = {
  name: 'claude-soul',
  label: 'Claude pela Soul',
  icon: 'sparkle',
  keywords: ['claude', 'soul', 'hands', 'agente', 'code'],
  argsPlaceholder: '-H https://servidor -a agente',
}
