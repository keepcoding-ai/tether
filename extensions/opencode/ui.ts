// How the app names and draws OpenCode (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const opencodeUi: AgentUi = {
  name: 'opencode',
  label: 'OpenCode',
  icon: 'code',
  keywords: ['opencode', 'open code', 'agente'],
  argsPlaceholder: '--auto',
}
