// How the app names and draws Crush (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const crushUi: AgentUi = {
  name: 'crush',
  label: 'Crush',
  icon: 'code',
  keywords: ['crush', 'charm', 'agente'],
  argsPlaceholder: '--yolo',
}
