// How the app names and draws Aider (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const aiderUi: AgentUi = {
  name: 'aider',
  label: 'Aider',
  icon: 'code',
  keywords: ['aider', 'aider-chat', 'pair', 'agente'],
  argsPlaceholder: '--model sonnet --restore-chat-history',
}
