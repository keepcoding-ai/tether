// How the app names and draws Grok Build (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const grokUi: AgentUi = {
  name: 'grok',
  label: 'Grok Build',
  icon: 'code',
  keywords: ['grok', 'grok build', 'xai', 'agente'],
  argsPlaceholder: '--always-approve',
}
