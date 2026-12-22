// Claude Code served by a Soul agent, opened through the hands (`hands [connection] launch claude --proxy -- <claude args>`; proxy mode: the agent only serves the LLM), as a
// built-in extension. The pane is a Claude-like one from birth (src/agents/claude-like.ts): hooks, MCP, skills, transcript;
// the hands is only the door that connects and picks the agent. Its conductor rides in conductor-claude.
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'claude-soul',
  version: '1.0.0',
  displayName: 'Claude pela Soul',
  description: 'Painéis do Claude Code com o modelo servido por um agente Soul, abertos pelo hands, que retomam a própria sessão.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'claude-soul', use: 'direct', title: 'Claude pela Soul' }] },
}
