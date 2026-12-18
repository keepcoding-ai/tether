// How the app names and draws Qwen Code (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const qwenUi: AgentUi = {
  name: 'qwen',
  label: 'Qwen Code',
  icon: 'code',
  keywords: ['qwen', 'qwen code', 'agente'],
  argsPlaceholder: '--yolo',
}
