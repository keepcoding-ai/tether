// Claude Code served by a Soul agent, opened through the soul-cli (`soul launch claude [profile args] -- <claude args>`), as a
// built-in extension. The pane is a Claude-like one from birth (src/agents/claude-like.ts): hooks, MCP, skills, transcript;
// the soul is only the door that serves the model. Its conductor rides in conductor-claude.
import type { ExtensionManifest } from '../types.ts'

export const manifest: ExtensionManifest = {
  id: 'claude-soul',
  version: '1.0.0',
  displayName: 'Claude pela Soul',
  description: 'Painéis do Claude Code com o modelo servido por um agente Soul, abertos pela soul, que retomam a própria sessão.',
  hosts: ['renderer', 'daemon'],
  // Its agents reach the remote app as conversations ("Direto").
  contributes: { remote: [{ id: 'claude-soul', use: 'direct', title: 'Claude pela Soul' }] },
}
