// How the app names and draws OpenClaude (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const openclaudeUi: AgentUi = {
  name: 'openclaude',
  label: 'OpenClaude',
  icon: 'sparkle',
  keywords: ['openclaude', 'open claude', 'agente', 'code'],
  argsPlaceholder: '--dangerously-skip-permissions',
}
