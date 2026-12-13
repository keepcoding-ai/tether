// How the app names and draws oh-my-pi (AgentUi): data, registered by renderer.ts; unit tests register it directly.
import type { AgentUi } from '../../app/renderer/agent-ui.ts'

export const ompUi: AgentUi = {
  name: 'omp',
  label: 'oh-my-pi',
  icon: 'code',
  keywords: ['omp', 'pi', 'oh-my-pi', 'agente'],
  argsPlaceholder: '--auto-approve --model sonnet',
}
