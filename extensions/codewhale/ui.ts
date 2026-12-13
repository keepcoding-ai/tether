// How the app names and draws CodeWhale (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const codewhaleUi: AgentUi = {
  name: 'codewhale',
  label: 'CodeWhale',
  icon: 'code',
  keywords: ['deepseek', 'whale', 'baleia', 'agente'],
  argsPlaceholder: '--full-access --model deepseek-chat',
}
