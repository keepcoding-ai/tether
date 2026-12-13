// How the app names and draws Hermes (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const hermesUi: AgentUi = {
  name: 'hermes',
  label: 'Hermes',
  icon: 'chats-circle',
  keywords: ['nous', 'hermes-agent', 'agente'],
  argsPlaceholder: '--yolo --model anthropic/claude-sonnet-4',
}
